import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, IconButton, Stack, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { motion } from "motion/react";
import Add from "@mui/icons-material/Add";
import Remove from "@mui/icons-material/Remove";
import FitScreen from "@mui/icons-material/FitScreen";
import Fullscreen from "@mui/icons-material/Fullscreen";
import FullscreenExit from "@mui/icons-material/FullscreenExit";
import Bolt from "@mui/icons-material/Bolt";
import CheckCircle from "@mui/icons-material/CheckCircle";
import Cancel from "@mui/icons-material/Cancel";
import Block from "@mui/icons-material/Block";
import DoNotDisturbOn from "@mui/icons-material/DoNotDisturbOn";
import HourglassTop from "@mui/icons-material/HourglassTop";
import { C, MONO, STATUS_COLOR } from "../theme";
import { fmtDur } from "../api";
import { stepVisual } from "./Pipeline";

/* Node-canvas view of a workflow: one card per step listing its settings as rows,
   with curved edges from each ${{ input }} / ${{ steps.X.output }} reference back
   to the card it reads from. Drag to pan, Ctrl+scroll or the buttons to zoom. */

const W = 284, TW = 236, HEAD = 40, ROW = 30, GAP_X = 120, GAP_Y = 30, PAD = 40;
const KIND = { agent: C.violet, llm: C.magenta, tool: C.cyan, mcp: C.amber };
const EXPR = /\$\{\{\s*([^}]+?)\s*\}\}/g;
const DONE = ["success", "failure", "skipped", "cancelled"];
const STATE_ICON = { success: CheckCircle, failure: Cancel, skipped: DoNotDisturbOn, cancelled: Block };

const flat = (v, k = "") => v && typeof v === "object" && !Array.isArray(v)
  ? Object.entries(v).flatMap(([kk, vv]) => flat(vv, k ? `${k}.${kk}` : kk))
  : [[k, Array.isArray(v) ? JSON.stringify(v) : String(v ?? "")]];
const refsOf = text => [...String(text).matchAll(EXPR)].map(m => m[1].trim());

function build(steps, on, input) {
  const trigger = {
    id: "__trigger", trigger: true, w: TW,
    rows: [{ k: "on", v: (on?.length ? on : ["manual"]).join(", ") }, { k: "input", v: input ? input.split("\n")[0] : "from Run panel, API or schedule", out: "input", dim: !input }],
  };
  const idx = Object.fromEntries(steps.map((s, i) => [s.id, i]));
  const cards = steps.map((s, i) => {
    const rows = [{ k: "uses", v: s.uses }];
    const w = { ...(s.with || {}) };
    if ((s.kind === "agent" || s.kind === "llm") && !w.prompt) w.prompt = "${{ input }}";
    for (const [k, v] of flat(w)) if (k) rows.push({ k: `with.${k}`, v: v.split("\n").find(l => l.trim()) || v, refs: refsOf(v), multi: v.includes("\n") });
    if (s.if && s.if !== "success()") rows.push({ k: "if", v: s.if, cond: true });
    if (s.continue_on_error) rows.push({ k: "continue-on-error", v: "true", bool: true });
    const out = s.error ? `✕ ${s.error}` : s.output ? String(s.output).split("\n").find(l => l.trim()) || "" : s.status === "in_progress" ? "running…" : "—";
    rows.push({ k: "output", v: out, out: s.id, dim: !s.output && !s.error, err: !!s.error });
    const deps = new Set();
    rows.forEach(r => (r.refs || []).forEach(x => { const m = /^steps\.([\w-]+)\./.exec(x); if (m && idx[m[1]] < i) deps.add(m[1]) }));
    return { ...s, i, rows, deps: [...deps], cond: s.if && s.if !== "success()", w: W };
  });
  // column = 1 + deepest dependency; failure/always handlers go after everything before them
  const col = { __trigger: 0 };
  cards.forEach(c => {
    const from = c.cond ? cards.slice(0, c.i).map(p => p.id) : c.deps;
    col[c.id] = 1 + Math.max(0, ...from.map(d => col[d] ?? 0));
  });
  const all = [trigger, ...cards];
  const cols = [];
  all.forEach(c => { c.h = HEAD + c.rows.length * ROW; c.col = col[c.id]; (cols[c.col] ||= []).push(c) });
  const colH = cols.map(cs => (cs || []).reduce((a, c) => a + c.h, 0) + GAP_Y * ((cs || []).length - 1));
  const H = Math.max(...colH);
  let x = PAD;
  cols.forEach((cs = [], ci) => {
    const cw = Math.max(...cs.map(c => c.w), 0);
    let y = PAD + (H - colH[ci]) / 2;
    cs.forEach(c => { c.x = x; c.y = y; y += c.h + GAP_Y });
    x += cw + GAP_X;
  });
  const byId = Object.fromEntries(all.map(c => [c.id, c]));
  const portOut = (c, key) => { const r = c.rows.findIndex(r => r.out === key); return { x: c.x + c.w, y: c.y + HEAD + (r < 0 ? -HEAD / 2 : r * ROW + ROW / 2) } };
  const rowIn = (c, r) => ({ x: c.x, y: c.y + HEAD + r * ROW + ROW / 2 });
  const edges = [];
  cards.forEach(c => {
    let linked = false;
    c.rows.forEach((r, ri) => (r.refs || []).forEach(ref => {
      const m = /^steps\.([\w-]+)\.(output|status)$/.exec(ref);
      const src = ref === "input" ? byId.__trigger : m && byId[m[1]] && byId[m[1]].i < c.i ? byId[m[1]] : null;
      if (!src) return;
      linked = true;
      edges.push({ id: `${src.id}>${c.id}.${ri}.${ref}`, from: src, to: c, a: portOut(src, src.trigger ? "input" : src.id), b: rowIn(c, ri), kind: m?.[2] === "status" ? "status" : "data" });
    }));
    if (c.cond) {
      const prev = cards[c.i - 1];
      if (prev && !c.deps.includes(prev.id)) edges.push({ id: `${prev.id}>${c.id}.if`, from: prev, to: c, a: { x: prev.x + prev.w, y: prev.y + HEAD / 2 }, b: { x: c.x, y: c.y + HEAD / 2 }, kind: "cond", label: `if ${c.if}` });
    } else if (!linked) {
      edges.push({ id: `trigger>${c.id}`, from: byId.__trigger, to: c, a: { x: TW + PAD, y: byId.__trigger.y + HEAD / 2 }, b: { x: c.x, y: c.y + HEAD / 2 }, kind: "flow" });
    }
  });
  return { cards: all, edges, w: x - GAP_X + PAD, h: H + PAD * 2 };
}

function Value({ row }) {
  if (row.bool) return <Box component="span" sx={{ color: C.amber }}>{row.v}</Box>;
  if (row.cond) return <Box component="span" sx={{ color: row.v === "failure()" ? C.red : C.amber }}>{row.v}</Box>;
  if (row.err) return <Box component="span" sx={{ color: C.red }}>{row.v}</Box>;
  const parts = [];
  let last = 0;
  for (const m of row.v.matchAll(EXPR)) {
    if (m.index > last) parts.push(row.v.slice(last, m.index));
    parts.push(<Box key={m.index} component="span" sx={{ color: m[1].trim() === "input" ? C.green : C.violet, bgcolor: alpha(m[1].trim() === "input" ? C.green : C.violet, .12), borderRadius: .75, px: .4 }}>{m[1].trim()}</Box>);
    last = m.index + m[0].length;
  }
  if (last < row.v.length) parts.push(row.v.slice(last));
  return <Box component="span" sx={{ color: row.dim ? alpha(C.dim, .75) : C.text }}>{parts}{row.multi ? <Box component="span" sx={{ color: C.dim }}> …</Box> : null}</Box>;
}

function Card({ c, selected, onSelect }) {
  const st = c.status || "idle";
  const kc = c.trigger ? C.green : KIND[c.kind] || C.blue;
  const sc = STATUS_COLOR[st];
  const running = st === "in_progress";
  const v = c.trigger ? { Icon: Bolt } : stepVisual(c);
  const SI = STATE_ICON[st] || (st === "queued" ? HourglassTop : null);
  const took = c.started_at && c.ended_at ? fmtDur(c.ended_at - c.started_at) : running ? "…" : "";
  const border = selected ? C.cyan : st === "failure" ? alpha(C.red, .7) : running ? C.cyan : alpha(kc, .35);
  const clickable = onSelect && !c.trigger;
  return (
    <Box component={motion.div} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .04 * (c.i ?? 0) }}
      role={clickable ? "button" : undefined} tabIndex={clickable ? 0 : undefined} aria-pressed={clickable ? selected : undefined}
      aria-label={c.trigger ? "Trigger" : `Step ${c.name}, ${st.replace("_", " ")}`}
      data-card="1" onClick={clickable ? () => onSelect(c.id) : undefined}
      onKeyDown={clickable ? e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onSelect(c.id)) : undefined}
      sx={{
        position: "absolute", left: c.x, top: c.y, width: c.w, borderRadius: 2, overflow: "hidden", cursor: clickable ? "pointer" : "default",
        bgcolor: "rgba(10,13,28,.96)", border: `1.5px solid ${border}`, outline: "none",
        boxShadow: selected || running ? `0 0 0 3px ${alpha(selected ? C.cyan : sc, .18)}, 0 10px 30px -10px ${alpha(selected ? C.cyan : sc, .7)}` : `0 8px 24px -14px #000`,
        transition: "border-color .2s, box-shadow .2s", "&:hover": clickable ? { borderColor: alpha(C.cyan, .8) } : {}, "&:focus-visible": { boxShadow: `0 0 0 3px ${alpha(C.cyan, .5)}` },
      }}>
      {running && <Box component={motion.div} animate={{ opacity: [.25, .7, .25] }} transition={{ duration: 1.4, repeat: Infinity }}
        sx={{ position: "absolute", inset: 0, pointerEvents: "none", borderRadius: 2, boxShadow: `inset 0 0 18px ${alpha(C.cyan, .35)}` }} />}
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, height: HEAD, px: 1.25, bgcolor: alpha(kc, .14), borderBottom: `1px solid ${alpha(kc, .25)}` }}>
        {c.trigger ? null : <Box sx={{ fontFamily: MONO, fontSize: 10, color: kc, border: `1px solid ${alpha(kc, .5)}`, borderRadius: 1, px: .5, lineHeight: "16px" }}>{c.i + 1}</Box>}
        <motion.div animate={running ? v.anim : {}} transition={running ? v.t : {}} style={{ display: "flex", color: kc }}><v.Icon sx={{ fontSize: 17 }} /></motion.div>
        <Typography noWrap sx={{ flex: 1, minWidth: 0, fontWeight: 700, fontSize: 13, color: kc }} title={c.trigger ? "Trigger" : c.name}>{c.trigger ? "Trigger" : c.name}</Typography>
        {took && <Typography sx={{ fontFamily: MONO, fontSize: 10.5, color: "text.secondary" }}>{took}</Typography>}
        {SI && <SI sx={{ fontSize: 17, color: sc }} />}
        {running && <Box component={motion.div} animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
          sx={{ width: 14, height: 14, borderRadius: "50%", border: `2px solid ${alpha(C.cyan, .25)}`, borderTopColor: C.cyan }} />}
      </Stack>
      {c.rows.map((r, i) => (
        <Stack key={i} direction="row" sx={{ alignItems: "center", height: ROW, px: 1.25, gap: 1, fontFamily: MONO, fontSize: 11.5, position: "relative",
          bgcolor: i % 2 ? "rgba(255,255,255,.018)" : "transparent", borderTop: i ? `1px solid ${alpha(C.blue, .08)}` : "none" }}>
          <Box component="span" sx={{ color: alpha(C.dim, .9), flex: "none", maxWidth: "48%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.k}:</Box>
          <Box sx={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.v}><Value row={r} /></Box>
          {r.out && <Box sx={{ position: "absolute", right: -5, width: 9, height: 9, borderRadius: "50%", bgcolor: C.bg, border: `1.5px solid ${alpha(kc, .9)}` }} />}
          {r.refs?.length > 0 && <Box sx={{ position: "absolute", left: -5, width: 9, height: 9, borderRadius: "50%", bgcolor: C.bg, border: `1.5px solid ${alpha(C.violet, .9)}` }} />}
        </Stack>
      ))}
    </Box>
  );
}

function Edge({ e }) {
  const { a, b } = e;
  const dx = Math.max(50, (b.x - a.x) / 2);
  const d = `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
  const live = e.to.status === "in_progress";
  const fs = e.from.trigger ? (e.to.status && e.to.status !== "queued" ? "success" : null) : e.from.status;
  const base = e.kind === "cond" ? (e.to.if === "failure()" ? C.red : C.amber) : e.kind === "status" ? C.amber : e.kind === "flow" ? C.blue : C.violet;
  const col = live ? C.cyan : fs === "failure" ? C.red : DONE.includes(fs) ? alpha(STATUS_COLOR[fs] || base, .8) : alpha(base, .55);
  const dashed = e.kind === "cond" || e.kind === "flow";
  return (
    <g>
      <path d={d} fill="none" stroke={alpha(col, .18)} strokeWidth="6" />
      <path d={d} fill="none" stroke={col} strokeWidth="1.6" strokeDasharray={dashed || live ? "6 6" : undefined}>
        {live && <animate attributeName="stroke-dashoffset" from="24" to="0" dur=".6s" repeatCount="indefinite" />}
      </path>
      <path d={`M ${b.x - 7} ${b.y - 4} L ${b.x - 1} ${b.y} L ${b.x - 7} ${b.y + 4}`} fill="none" stroke={col} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      {live && <circle r="3.5" fill={C.cyan} style={{ filter: `drop-shadow(0 0 4px ${C.cyan})` }}><animateMotion dur="1.1s" repeatCount="indefinite" path={d} /></circle>}
      {e.label && <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 7} textAnchor="middle" fill={col} style={{ font: `600 10.5px ${MONO}` }}>{e.label}</text>}
    </g>
  );
}

export default function FlowGraph({ steps = [], name, on, input, selected, onSelect, toolbar, maxHeight = 560 }) {
  const g = useMemo(() => build(steps, on, input), [steps, on, input]);
  const wrap = useRef(null);
  const [t, setT] = useState({ x: 0, y: 0, k: 1 });
  const [full, setFull] = useState(false);
  const [cw, setCw] = useState(0);
  const drag = useRef(null);
  const shape = steps.map(s => s.id + (s.if || "") + JSON.stringify(s.with || {})).join("|");
  // size the canvas to the graph at the scale that fits the width, so narrow screens get no empty band
  const fitK = cw ? Math.min(1, (cw - 16) / g.w) : 1;
  const height = full ? "100%" : Math.round(Math.min(maxHeight, Math.max(260, g.h * fitK + 76)));

  const fit = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    const cw = el.clientWidth, ch = el.clientHeight - 56;
    const k = Math.min(1, (cw - 16) / g.w, ch / g.h);
    setT({ k, x: Math.max(8, (cw - g.w * k) / 2), y: 56 + Math.max(0, (ch - g.h * k) / 2) });
  }, [g.w, g.h]);
  useLayoutEffect(() => { fit() }, [shape, full, height]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { setCw(el.clientWidth); fit() });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === wrap.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const zoomAt = (f, cx, cy) => setT(p => {
    const k = Math.min(2, Math.max(.3, p.k * f));
    return { k, x: cx - (cx - p.x) * (k / p.k), y: cy - (cy - p.y) * (k / p.k) };
  });
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const wheel = e => {
      if (!(e.ctrlKey || e.metaKey) && !full) return; // let the page scroll unless zooming
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [full]);
  const down = e => {
    if (e.button !== 0 || e.target.closest("[data-card],button")) return;
    drag.current = { x: e.clientX, y: e.clientY, tx: t.x, ty: t.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = e => { const d = drag.current; if (d) setT(p => ({ ...p, x: d.tx + e.clientX - d.x, y: d.ty + e.clientY - d.y })) };
  const up = () => { drag.current = null };
  const center = () => { const el = wrap.current; return [el.clientWidth / 2, el.clientHeight / 2] };
  const toggleFull = () => document.fullscreenElement ? document.exitFullscreen() : wrap.current?.requestFullscreen?.();

  if (!steps.length) return <Typography variant="caption">No steps</Typography>;
  const ctl = { width: 30, height: 30, borderRadius: 1.5, color: C.dim, "&:hover": { color: C.cyan, bgcolor: alpha(C.cyan, .08) } };
  return (
    <Box ref={wrap} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      sx={{
        position: "relative", height, overflow: "hidden", borderRadius: full ? 0 : 3, border: full ? "none" : `1px solid ${C.line}`, bgcolor: "#070915",
        backgroundImage: `radial-gradient(${alpha(C.blue, .22)} 1px, transparent 1.2px)`, backgroundSize: `${20 * t.k}px ${20 * t.k}px`,
        backgroundPosition: `${t.x}px ${t.y}px`, cursor: drag.current ? "grabbing" : "grab", touchAction: "none", userSelect: "none",
      }}>
      <Box sx={{ position: "absolute", left: 0, top: 0, transformOrigin: "0 0", transform: `translate(${t.x}px, ${t.y}px) scale(${t.k})`, width: g.w, height: g.h }}>
        <svg width={g.w} height={g.h} style={{ position: "absolute", inset: 0, overflow: "visible", pointerEvents: "none" }} aria-hidden="true">
          {g.edges.map(e => <Edge key={e.id} e={e} />)}
        </svg>
        {g.cards.map(c => <Card key={c.id} c={c} selected={selected === c.id} onSelect={onSelect} />)}
      </Box>
      <Box sx={{ position: "absolute", left: 16, top: 12, pointerEvents: "none" }}>
        <Typography sx={{ fontWeight: 700, fontSize: 14 }}>{name || "workflow"}</Typography>
        <Typography sx={{ fontFamily: MONO, fontSize: 11, color: "text.secondary" }}>on: {(on?.length ? on : ["manual"]).join(", ")} · {steps.length} step{steps.length > 1 ? "s" : ""}</Typography>
      </Box>
      {toolbar && <Box sx={{ position: "absolute", right: 12, top: 12 }}>{toolbar}</Box>}
      <Stack direction="row" sx={{ position: "absolute", left: 16, bottom: 12, gap: 1.5, pointerEvents: "none", display: { xs: "none", md: "flex" } }}>
        {[[C.green, "input"], [C.violet, "step output"], [C.amber, "status / if"], [C.blue, "starts on trigger"]].map(([c, l]) => (
          <Stack key={l} direction="row" sx={{ alignItems: "center", gap: .6 }}><Box sx={{ width: 14, height: 2, bgcolor: c, borderRadius: 1 }} /><Typography sx={{ fontSize: 10.5, color: "text.secondary" }}>{l}</Typography></Stack>
        ))}
      </Stack>
      <Stack direction="row" sx={{ position: "absolute", right: 12, bottom: 12, gap: 1 }}>
        <Box sx={{ border: `1px solid ${C.line2}`, borderRadius: 2, bgcolor: "rgba(10,13,28,.9)" }}>
          <Tooltip title="Fit to view"><IconButton aria-label="Fit to view" sx={ctl} onClick={fit}><FitScreen sx={{ fontSize: 18 }} /></IconButton></Tooltip>
          <Tooltip title={full ? "Exit full screen" : "Full screen"}><IconButton aria-label={full ? "Exit full screen" : "Full screen"} sx={ctl} onClick={toggleFull}>{full ? <FullscreenExit sx={{ fontSize: 18 }} /> : <Fullscreen sx={{ fontSize: 18 }} />}</IconButton></Tooltip>
        </Box>
        <Stack direction="row" sx={{ alignItems: "center", border: `1px solid ${C.line2}`, borderRadius: 2, bgcolor: "rgba(10,13,28,.9)" }}>
          <Tooltip title="Zoom out"><IconButton aria-label="Zoom out" sx={ctl} onClick={() => zoomAt(1 / 1.2, ...center())}><Remove sx={{ fontSize: 18 }} /></IconButton></Tooltip>
          <Typography sx={{ fontFamily: MONO, fontSize: 10.5, color: "text.secondary", width: 36, textAlign: "center" }}>{Math.round(t.k * 100)}%</Typography>
          <Tooltip title="Zoom in (or Ctrl + scroll)"><IconButton aria-label="Zoom in" sx={ctl} onClick={() => zoomAt(1.2, ...center())}><Add sx={{ fontSize: 18 }} /></IconButton></Tooltip>
        </Stack>
      </Stack>
    </Box>
  );
}
