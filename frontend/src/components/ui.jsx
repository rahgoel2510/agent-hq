import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { Box, Button, Card, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { animate, motion, useMotionValue, useTransform } from "motion/react";
import { C, MONO, STATUS_COLOR } from "../theme";
import { RS } from "../api";

export const MotionBox = motion.create(Box);

/* glass card with a soft entrance and an optional accent glow */
export function GlassCard({ children, accent, sx, delay = 0, hover = false, onClick, ...rest }) {
  return (
    <MotionBox
      initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .42, delay, ease: [.2, .8, .2, 1] }}
      whileHover={hover ? { y: -3 } : undefined} sx={{ minWidth: 0 }}
    >
      <Card onClick={onClick} {...rest} sx={{
        p: 2.2, height: "100%", position: "relative", overflow: "hidden", cursor: onClick ? "pointer" : undefined,
        transition: "border-color .2s, box-shadow .2s",
        ...(accent && { "&::before": { content: '""', position: "absolute", inset: "0 0 auto 0", height: 2, background: `linear-gradient(90deg, transparent, ${accent}, transparent)`, opacity: .8 } }),
        ...(hover && { "&:hover": { borderColor: alpha(accent || C.cyan, .45), boxShadow: `0 0 0 1px ${alpha(accent || C.cyan, .15)}, 0 24px 60px -30px ${alpha(accent || C.cyan, .6)}` } }),
        ...sx,
      }}>{children}</Card>
    </MotionBox>
  );
}

export function SectionTitle({ children, right, sx }) {
  return (
    <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between", mb: 1.5, gap: 1, ...sx }}>
      <Typography variant="overline" color="text.secondary" component="h2">{children}</Typography>
      {right}
    </Stack>
  );
}

export function PageHeader({ title, sub, actions }) {
  return (
    <Stack direction={{ xs: "column", md: "row" }} sx={{ alignItems: { md: "flex-end" }, justifyContent: "space-between", gap: 2, mb: 3 }}>
      <Box>
        <Typography variant="h4" component="h1" sx={{ background: `linear-gradient(90deg, ${C.text}, ${C.cyan})`, WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent" }}>{title}</Typography>
        {sub && <Typography color="text.secondary" sx={{ mt: .5 }}>{sub}</Typography>}
      </Box>
      {actions && <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>{actions}</Stack>}
    </Stack>
  );
}

/* responsive CSS grid; min is the minimum card width */
export function Grid({ min = 260, gap = 2, children, sx }) {
  return <Box sx={{ display: "grid", gap, gridTemplateColumns: `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))`, ...sx }}>{children}</Box>;
}

export function StatusChip({ status, size = "small" }) {
  const s = RS(status);
  const col = STATUS_COLOR[s] || C.dim;
  const live = s === "in_progress";
  return (
    <Chip size={size} label={(s || "unknown").replace("_", " ")} variant="outlined"
      icon={<Box component="span" sx={{ width: 7, height: 7, borderRadius: 9, bgcolor: col, ml: "8px !important", boxShadow: `0 0 8px ${col}`, animation: live ? "hqpulse 1.1s ease-in-out infinite" : "none" }} />}
      sx={{ color: col, borderColor: alpha(col, .45), bgcolor: alpha(col, .08), height: size === "small" ? 22 : 28 }} />
  );
}

export function Dot({ color, pulse }) {
  return <Box component="span" sx={{ display: "inline-block", width: 8, height: 8, borderRadius: 9, bgcolor: color, boxShadow: `0 0 10px ${color}`, animation: pulse ? "hqpulse 1.4s ease-in-out infinite" : "none", flex: "none" }} />;
}

export function CountUp({ value, format = v => Math.round(v).toLocaleString() }) {
  const mv = useMotionValue(0);
  const out = useTransform(mv, v => format(v));
  const [txt, setTxt] = useState(format(0));
  useEffect(() => out.on("change", setTxt), [out]);
  useEffect(() => { const c = animate(mv, Number(value) || 0, { duration: .9, ease: [.2, .8, .2, 1] }); return c.stop }, [value, mv]);
  return <span>{txt}</span>;
}

export function Spark({ data, color = C.cyan, height = 38, fill = true }) {
  const id = useId().replace(/:/g, "");
  const w = 160, h = height;
  const vals = data?.length ? data : [0, 0];
  const max = Math.max(...vals, 1);
  const pts = vals.map((v, i) => [i / (vals.length - 1 || 1) * w, h - 3 - (v / max) * (h - 8)]);
  const line = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" width="100%" height={h} aria-hidden="true" style={{ display: "block" }}>
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".35" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      {fill && <path d={`${line} L ${w} ${h} L 0 ${h} Z`} fill={`url(#${id})`} />}
      <motion.path d={line} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.1 }} />
    </svg>
  );
}

export function Kpi({ label, value, format, sub, color = C.cyan, spark, icon, delay }) {
  return (
    <GlassCard accent={color} delay={delay}>
      <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <Typography variant="overline" color="text.secondary">{label}</Typography>
        {icon && <Box sx={{ color, opacity: .85, display: "flex" }}>{icon}</Box>}
      </Stack>
      <Typography sx={{ fontFamily: MONO, fontSize: 30, fontWeight: 700, lineHeight: 1.15, color: C.text, textShadow: `0 0 24px ${alpha(color, .45)}` }}>
        {typeof value === "number" ? <CountUp value={value} format={format} /> : value}
      </Typography>
      {sub && <Typography variant="caption" component="div" sx={{ mt: .3 }}>{sub}</Typography>}
      {spark && <Box sx={{ mt: 1, mx: -.5 }}><Spark data={spark} color={color} /></Box>}
    </GlassCard>
  );
}

export function Empty({ icon, title, children, action }) {
  return (
    <Stack sx={{ alignItems: "center", justifyContent: "center", py: 5, px: 2, textAlign: "center", color: "text.secondary", gap: 1 }}>
      {icon && <Box sx={{ color: alpha(C.cyan, .6), "& svg": { fontSize: 40 } }}>{icon}</Box>}
      <Typography color="text.primary" sx={{ fontWeight: 700 }}>{title}</Typography>
      {children && <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 420 }}>{children}</Typography>}
      {action && <Box sx={{ mt: 1 }}>{action}</Box>}
    </Stack>
  );
}

export function Mono({ children, sx, ...rest }) {
  return <Box component="span" sx={{ fontFamily: MONO, fontSize: 12, ...sx }} {...rest}>{children}</Box>;
}

export function Tip({ title, children }) {
  return <Tooltip title={title} arrow disableInteractive><span style={{ display: "inline-flex" }}>{children}</span></Tooltip>;
}

/* promise-based confirm dialog */
const ConfirmCtx = createContext(null);
export function ConfirmProvider({ children }) {
  const [st, setSt] = useState(null);
  const res = useRef(null);
  const confirm = useCallback((opts) => new Promise(r => { res.current = r; setSt(opts) }), []);
  const close = v => { setSt(null); res.current?.(v) };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Dialog open={!!st} onClose={() => close(false)} maxWidth="xs" fullWidth>
        <DialogTitle>{st?.title}</DialogTitle>
        <DialogContent><Typography color="text.secondary">{st?.body}</Typography></DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => close(false)}>Cancel</Button>
          <Button variant="contained" color={st?.danger ? "error" : "primary"} onClick={() => close(true)} autoFocus>{st?.ok || "Confirm"}</Button>
        </DialogActions>
      </Dialog>
    </ConfirmCtx.Provider>
  );
}
export const useConfirm = () => useContext(ConfirmCtx);
