import { useState } from "react";
import { Box, ButtonBase, Stack, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { motion } from "motion/react";
import TravelExplore from "@mui/icons-material/TravelExplore";
import Keyboard from "@mui/icons-material/Keyboard";
import Settings from "@mui/icons-material/Settings";
import Schedule from "@mui/icons-material/Schedule";
import Send from "@mui/icons-material/Send";
import Description from "@mui/icons-material/Description";
import Hub from "@mui/icons-material/Hub";
import GraphicEq from "@mui/icons-material/GraphicEq";
import Power from "@mui/icons-material/Power";
import Bolt from "@mui/icons-material/Bolt";
import CheckCircle from "@mui/icons-material/CheckCircle";
import Cancel from "@mui/icons-material/Cancel";
import RemoveCircleOutline from "@mui/icons-material/RemoveCircleOutlineOutlined";
import Block from "@mui/icons-material/Block";
import { C, MONO, STATUS_COLOR } from "../theme";
import { fmtDur } from "../api";
import FlowGraph from "./FlowGraph";
import JobGraph from "./JobGraph";

/* pick an icon and a motion that match what the step says it does */
const KINDS = [
  { k: "radar", re: /search|find|look ?up|research|query|scan|explore|wiki|fetch|browse/i, Icon: TravelExplore, anim: { rotate: [0, 360] }, t: { duration: 2.4, repeat: Infinity, ease: "linear" } },
  { k: "clock", re: /time|clock|date|schedule|wait|delay|cron/i, Icon: Schedule, anim: { rotate: [0, 360] }, t: { duration: 3, repeat: Infinity, ease: "linear" } },
  { k: "gear", re: /calc|math|compute|transform|process|build|convert|run|exec/i, Icon: Settings, anim: { rotate: [0, 360] }, t: { duration: 1.6, repeat: Infinity, ease: "linear" } },
  { k: "plane", re: /send|notify|post|webhook|email|publish|deliver|reply|respond/i, Icon: Send, anim: { x: [0, 4, 0], y: [0, -3, 0] }, t: { duration: .9, repeat: Infinity } },
  { k: "doc", re: /read|file|doc|summar|report|parse|extract|log/i, Icon: Description, anim: { y: [0, -3, 0] }, t: { duration: 1.1, repeat: Infinity } },
  { k: "type", re: /write|type|draft|compose|greet|say|echo|format|text/i, Icon: Keyboard, anim: { opacity: [1, .4, 1] }, t: { duration: .7, repeat: Infinity } },
];
export function stepVisual(step) {
  const text = `${step.name || ""} ${step.uses || ""}`;
  if ((step.kind || "").startsWith("mcp") || /^mcp\//.test(step.uses || "")) {
    if (!/search|ask|query|wiki/i.test(step.name || "")) return { k: "plug", Icon: Power, anim: { scale: [1, 1.18, 1] }, t: { duration: .9, repeat: Infinity } };
  }
  for (const v of KINDS) if (v.re.test(step.name || "")) return v;
  if (step.kind === "agent" || step.uses === "agent") return { k: "orbit", Icon: Hub, anim: { rotate: [0, 360] }, t: { duration: 4, repeat: Infinity, ease: "linear" } };
  if (step.kind === "llm" || step.uses === "llm") return { k: "wave", Icon: GraphicEq, anim: { scaleY: [1, .55, 1.2, 1] }, t: { duration: .9, repeat: Infinity } };
  for (const v of KINDS) if (v.re.test(text)) return v;
  return { k: "bolt", Icon: Bolt, anim: { scale: [1, 1.15, 1] }, t: { duration: .8, repeat: Infinity } };
}

const STATE_ICON = { success: CheckCircle, failure: Cancel, skipped: RemoveCircleOutline, cancelled: Block };

function Node({ step, selected, onSelect, compact, index }) {
  const st = step.status || "idle";
  const col = STATUS_COLOR[st] || alpha(C.blue, .9);
  const running = st === "in_progress";
  const v = stepVisual(step);
  const SI = STATE_ICON[st];
  const took = step.started_at && step.ended_at ? fmtDur(step.ended_at - step.started_at) : null;
  const size = compact ? 30 : 46;
  const body = (
    <Stack sx={{ alignItems: "center", width: compact ? 64 : 132, gap: compact ? .5 : .9, px: .5 }}>
      <Box sx={{ position: "relative", width: size, height: size }}>
        {running && <Box component={motion.div} animate={{ scale: [1, 1.7], opacity: [.55, 0] }} transition={{ duration: 1.3, repeat: Infinity }}
          sx={{ position: "absolute", inset: 0, borderRadius: "50%", border: `2px solid ${col}` }} />}
        <Box sx={{
          width: size, height: size, borderRadius: "50%", display: "grid", placeItems: "center",
          bgcolor: alpha(col, st === "idle" ? .08 : .14), border: `1.5px solid ${alpha(col, selected ? 1 : .55)}`,
          boxShadow: selected || running ? `0 0 22px -2px ${alpha(col, .8)}` : "none", color: col, transition: "all .25s",
        }}>
          <motion.div animate={running ? v.anim : {}} transition={running ? v.t : {}} style={{ display: "flex" }}>
            <v.Icon sx={{ fontSize: compact ? 16 : 22 }} />
          </motion.div>
        </Box>
        {SI && !compact && <SI sx={{ position: "absolute", right: -4, bottom: -4, fontSize: 18, color: col, bgcolor: C.bg, borderRadius: "50%" }} />}
      </Box>
      {!compact && <>
        <Typography sx={{ fontSize: 12, fontWeight: 650, textAlign: "center", lineHeight: 1.25, maxWidth: 128, overflow: "hidden", textOverflow: "ellipsis", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{step.name}</Typography>
        <Typography sx={{ fontFamily: MONO, fontSize: 10, color: "text.secondary", maxWidth: 128, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{step.uses}{took ? ` · ${took}` : ""}</Typography>
      </>}
    </Stack>
  );
  const tip = `${step.name} · ${step.uses}${st !== "idle" ? ` · ${st.replace("_", " ")}` : ""}${step.if && step.if !== "success()" ? ` · if ${step.if}` : ""}`;
  return (
    <motion.div initial={{ opacity: 0, scale: .8 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: index * .06, type: "spring", stiffness: 300, damping: 22 }}>
      <Tooltip title={tip} arrow disableInteractive>
        {onSelect
          ? <ButtonBase onClick={() => onSelect(step.id)} aria-pressed={selected} aria-label={`Step ${step.name}`} sx={{ borderRadius: 3, py: 1 }}>{body}</ButtonBase>
          : <Box sx={{ py: compact ? .3 : 1 }}>{body}</Box>}
      </Tooltip>
    </motion.div>
  );
}

function Edge({ from, to, compact }) {
  const done = ["success", "failure", "skipped", "cancelled"].includes(from.status);
  const flowing = to.status === "in_progress" || (from.status === "in_progress");
  const col = done ? (STATUS_COLOR[from.status] || C.blue) : flowing ? C.cyan : alpha(C.blue, .45);
  const w = compact ? 22 : 54, h = compact ? 30 : 46;
  const y = h / 2;
  return (
    <Box sx={{ flex: "none", alignSelf: "flex-start", mt: compact ? .3 : 1, height: h }} aria-hidden="true">
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ overflow: "visible", display: "block" }}>
        <line x1="2" y1={y} x2={w - 6} y2={y} stroke={alpha(col, .3)} strokeWidth="2" />
        <motion.line x1="2" y1={y} x2={w - 6} y2={y} stroke={col} strokeWidth="2" strokeDasharray="5 6"
          animate={{ strokeDashoffset: [22, 0] }} transition={{ duration: flowing ? .5 : 1.6, repeat: Infinity, ease: "linear" }} />
        <path d={`M ${w - 9} ${y - 4} L ${w - 2} ${y} L ${w - 9} ${y + 4}`} fill="none" stroke={col} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {flowing && <motion.circle r="3" cy={y} fill={C.cyan} animate={{ cx: [2, w - 6], opacity: [0, 1, 0] }} transition={{ duration: .9, repeat: Infinity, ease: "easeInOut" }} style={{ filter: `drop-shadow(0 0 4px ${C.cyan})` }} />}
      </svg>
    </Box>
  );
}

/* Full-size graph: Actions-style job graph, or the detailed card view with every setting */
function GraphView(props) {
  const [view, setView] = useState(() => localStorage.getItem("hq.graphView") || "jobs");
  const pick = (_, v) => { if (v) { setView(v); localStorage.setItem("hq.graphView", v) } };
  const toolbar = (
    <ToggleButtonGroup size="small" exclusive value={view} onChange={pick} aria-label="Graph view"
      sx={{ bgcolor: "#121733", "& .MuiToggleButton-root": { py: .3, px: 1.2, fontSize: 11.5, textTransform: "none" } }}>
      <ToggleButton value="jobs">Jobs</ToggleButton>
      <ToggleButton value="details">Details</ToggleButton>
    </ToggleButtonGroup>
  );
  return view === "details" ? <FlowGraph {...props} toolbar={toolbar} /> : <JobGraph {...props} toolbar={toolbar} />;
}

/* compact chain for cards: steps in order joined by animated arrows */
export default function Pipeline({ steps = [], selected, onSelect, compact = false, trigger = true, name, on, input }) {
  if (!steps.length) return <Typography variant="caption">No steps</Typography>;
  if (!compact) return <GraphView steps={steps} name={name} on={on} input={input} selected={selected} onSelect={onSelect} />;
  const start = { id: "__trigger", name: "Trigger", uses: "manual / schedule", status: steps[0]?.status && steps[0].status !== "queued" ? "success" : "idle" };
  const all = trigger && !compact ? [start, ...steps] : steps;
  return (
    <Box sx={{ overflowX: "auto", overflowY: "hidden", pb: compact ? 0 : 1 }}>
      <Stack direction="row" sx={{ alignItems: "flex-start", width: "max-content", mx: compact ? 0 : "auto", px: compact ? 0 : 1 }}>
        {all.map((s, i) => (
          <Stack key={s.id} direction="row" sx={{ alignItems: "flex-start" }}>
            {i > 0 && <Edge from={all[i - 1]} to={s} compact={compact} />}
            {s.id === "__trigger"
              ? <Stack sx={{ alignItems: "center", width: 90, gap: .9, py: 1 }}>
                <Box sx={{ width: 34, height: 34, mt: "6px", mb: "6px", borderRadius: 2, display: "grid", placeItems: "center", border: `1.5px dashed ${alpha(C.violet, .6)}`, color: C.violet }}><Bolt sx={{ fontSize: 18 }} /></Box>
                <Typography sx={{ fontSize: 11, color: "text.secondary", fontFamily: MONO }}>trigger</Typography>
              </Stack>
              : <Node step={s} index={i} selected={selected === s.id} onSelect={onSelect} compact={compact} />}
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}
