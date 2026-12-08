import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Box, IconButton, Stack, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { motion } from "motion/react";
import Add from "@mui/icons-material/Add";
import Remove from "@mui/icons-material/Remove";
import Fullscreen from "@mui/icons-material/Fullscreen";
import FullscreenExit from "@mui/icons-material/FullscreenExit";
import FitScreen from "@mui/icons-material/FitScreen";
import Psychology from "@mui/icons-material/Psychology";
import Autorenew from "@mui/icons-material/Autorenew";
import { C, MONO } from "../theme";
import { fmtDur } from "../api";
import { StateIcon } from "./LogViewer";

/* GitHub Actions style job graph. Steps are placed in columns by what they read
   (${{ steps.X.* }}); steps with the same inputs and condition share one box, and
   failure()/always() handlers come last under a tab naming their condition. */

const NW = 252, NH = 42, GP = 10, GAP_X = 84, GAP_Y = 18, PAD = 28, TOP = 70, R = 8;
const REF = /steps\.([\w-]+)\.(?:output|status|attempts|json)/g;
export const STATUS_COND = /(failure|always|cancelled)\(\)/;
export const condLabel = c => String(c || "").replace(/steps\.([\w-]+)\.json\./g, "$1.").replace(/steps\.([\w-]+)\./g, "$1.").replace(/\s+/g, " ");

const refs = w => {
  const out = new Set();
  const walk = v => v && typeof v === "object" ? Object.values(v).forEach(walk) : [...String(v ?? "").matchAll(REF)].forEach(m => out.add(m[1]));
  walk(w);
  return out;
};

function layout(steps) {
  const idx = Object.fromEntries(steps.map((s, i) => [s.id, i]));
  const col = {}, deps = {};
  steps.forEach((s, i) => {
    const cond = s.if && s.if !== "success()";
    // status handlers (failure()/always()) follow everything before them; data conditions follow what they test
    const d = cond && STATUS_COND.test(s.if) ? steps.slice(0, i).map(p => p.id)
      : [...new Set([...refs(s.with), ...refs(cond ? s.if : ""), ...refs(s.until || "")])].filter(x => x !== s.id && idx[x] < i);
    deps[s.id] = d;
    col[s.id] = d.length ? 1 + Math.max(...d.map(x => col[x])) : 0;
  });
  // one box per (column, inputs, condition); a box with several steps reads as a group
  const boxes = [];
  steps.forEach(s => {
    const cond = s.if && s.if !== "success()" ? s.if : "";
    const key = `${col[s.id]}|${cond}|${cond ? "" : deps[s.id].slice().sort().join(",")}`;
    let b = boxes.find(x => x.key === key);
    if (!b) boxes.push(b = { key, col: col[s.id], cond, steps: [], deps: new Set() });
    b.steps.push(s);
  });
  const boxOf = {};
  boxes.forEach((b, bi) => b.steps.forEach(s => { boxOf[s.id] = bi }));
  boxes.forEach((b, bi) => {
    b.steps.forEach(s => {
      let ds = deps[s.id];
      if (b.cond && STATUS_COND.test(b.cond)) { const maxc = Math.max(...ds.map(x => col[x])); ds = ds.filter(x => col[x] === maxc) } // only the column just before
      ds.forEach(x => boxOf[x] !== bi && b.deps.add(boxOf[x]));
    });
    b.group = b.steps.length > 1;
    b.w = b.group ? NW + GP * 2 : NW;
    b.h = b.group ? b.steps.length * NH + GP * 2 : NH;
  });
  const cols = [];
  boxes.forEach(b => (cols[b.col] ||= []).push(b));
  let x = PAD;
  cols.forEach((cb = []) => {
    let y = TOP;
    cb.forEach(b => { b.x = x; b.y = y + (b.cond ? 18 : 0); y = b.y + b.h + GAP_Y + (b.cond ? 0 : 0) + 10 });
    x += Math.max(...cb.map(b => b.w)) + GAP_X;
  });
  const edges = [];
  boxes.forEach((b, bi) => b.deps.forEach(si => {
    const a = boxes[si];
    edges.push({ id: `${si}-${bi}`, from: si, to: bi, x1: a.x + a.w, y1: a.y + Math.min(a.h, NH * 1.5) / 2 + (a.group ? 0 : 0), x2: b.x, y2: b.y + (b.group ? GP + NH / 2 : NH / 2) });
  }));
  edges.forEach(e => { e.y1 = boxes[e.from].group ? boxes[e.from].y + boxes[e.from].h / 2 : boxes[e.from].y + NH / 2 });
  const w = x - GAP_X + PAD;
  const h = Math.max(...boxes.map(b => b.y + b.h)) + PAD;
  return { boxes, edges, w, h };
}

function edgePath({ x1, y1, x2, y2 }) {
  if (Math.abs(y1 - y2) < 1) return `M ${x1} ${y1} H ${x2}`;
  const xm = x1 + GAP_X / 2, dir = y2 > y1 ? 1 : -1, r = Math.min(R, Math.abs(y2 - y1) / 2);
  return `M ${x1} ${y1} H ${xm - r} Q ${xm} ${y1} ${xm} ${y1 + dir * r} V ${y2 - dir * r} Q ${xm} ${y2} ${xm + r} ${y2} H ${x2}`;
}

function Job({ s, selected, onSelect, hot, setHot, bi, inGroup }) {
  const st = s.status || "idle";
  const took = s.started_at && s.ended_at ? fmtDur(s.ended_at - s.started_at) : st === "in_progress" ? fmtDur(Math.max(0, Date.now() / 1000 - (s.started_at || Date.now() / 1000))) : "";
  const tip = <Box sx={{ fontFamily: MONO, fontSize: 11 }}><b>{s.id}</b> · {s.uses}{s.if && s.if !== "success()" ? <><br />if: {s.if}</> : null}{s.until ? <><br />until: {s.until} (max {s.max_attempts})</> : null}{s.reasoning && s.reasoning !== "none" ? <><br />reasoning: {s.reasoning}</> : null}{s.format === "json" ? <><br />format: json</> : null}{s.continue_on_error ? <><br />continue-on-error</> : null}{s.error ? <><br /><span style={{ color: C.red }}>{s.error}</span></> : null}</Box>;
  return (
    <Tooltip title={tip} placement="top" disableInteractive enterDelay={350}>
      <Stack direction="row" data-node="1" role={onSelect ? "button" : undefined} tabIndex={onSelect ? 0 : undefined} aria-pressed={onSelect ? selected : undefined}
        aria-label={`${s.name}, ${st.replace("_", " ")}${took ? `, ${took}` : ""}`}
        onClick={onSelect ? () => onSelect(s.id) : undefined} onKeyDown={onSelect ? e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onSelect(s.id)) : undefined}
        onMouseEnter={() => setHot(bi)} onMouseLeave={() => setHot(null)}
        sx={{
          height: NH, alignItems: "center", gap: 1.1, px: 1.5, cursor: onSelect ? "pointer" : "default", borderRadius: 1.5, outline: "none",
          opacity: st === "skipped" || st === "cancelled" ? .5 : 1, transition: "background .15s",
          bgcolor: selected ? alpha(C.cyan, .1) : hot === bi ? alpha(C.blue, .07) : "transparent",
          boxShadow: selected && inGroup ? `inset 0 0 0 1px ${alpha(C.cyan, .6)}` : "none",
          "&:focus-visible": { boxShadow: `inset 0 0 0 2px ${alpha(C.cyan, .7)}` },
        }}>
        <StateIcon status={st} size={17} />
        <Typography noWrap sx={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600 }}>{s.name}</Typography>
        {s.reasoning && s.reasoning !== "none" && <Psychology titleAccess={`reasoning: ${s.reasoning}`} sx={{ fontSize: 15, color: C.violet }} />}
        {s.format === "json" && <Box component="span" title="JSON answer" sx={{ fontFamily: MONO, fontSize: 10.5, color: C.cyan, fontWeight: 700 }}>{"{}"}</Box>}
        {s.until && <Stack direction="row" title={`until: ${s.until}`} sx={{ alignItems: "center", color: C.amber }}><Autorenew sx={{ fontSize: 14 }} /><Box component="span" sx={{ fontFamily: MONO, fontSize: 10.5 }}>{s.attempts > 1 ? `${s.attempts}/` : "×"}{s.max_attempts}</Box></Stack>}
        <Typography sx={{ fontFamily: MONO, fontSize: 11, color: "text.secondary" }}>{took}</Typography>
      </Stack>
    </Tooltip>
  );
}

export default function JobGraph({ steps = [], name, on, selected, onSelect, toolbar, maxHeight = 520 }) {
  const g = useMemo(() => layout(steps), [steps]);
  const wrap = useRef(null);
  const drag = useRef(null);
  const [t, setT] = useState({ x: 0, y: 0, k: 1 });
  const [full, setFull] = useState(false);
  const [cw, setCw] = useState(0);
  const [hot, setHot] = useState(null);
  const shape = steps.map(s => s.id + (s.if || "") + (s.until || "") + JSON.stringify(s.with || {})).join("|");
  const fitK = cw ? Math.min(1, (cw - 16) / g.w) : 1;
  const height = full ? "100%" : Math.round(Math.min(maxHeight, Math.max(200, g.h * fitK + 54)));

  const fit = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    const k = Math.min(1, (el.clientWidth - 16) / g.w, (el.clientHeight - 44) / g.h);
    setT({ k, x: 8, y: Math.max(0, (el.clientHeight - 44 - g.h * k) / 2) });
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
    const f = () => setFull(document.fullscreenElement === wrap.current);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);
  const zoomAt = (f, cx, cy) => setT(p => { const k = Math.min(2, Math.max(.3, p.k * f)); return { k, x: cx - (cx - p.x) * (k / p.k), y: cy - (cy - p.y) * (k / p.k) } });
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const wheel = e => {
      if (!(e.ctrlKey || e.metaKey) && !full) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [full]);
  const down = e => {
    if (e.button !== 0 || e.target.closest("[data-node],button,[role=group]")) return;
    drag.current = { x: e.clientX, y: e.clientY, tx: t.x, ty: t.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = e => { const d = drag.current; if (d) setT(p => ({ ...p, x: d.tx + e.clientX - d.x, y: d.ty + e.clientY - d.y })) };
  const up = () => { drag.current = null };
  const mid = () => [wrap.current.clientWidth / 2, wrap.current.clientHeight / 2];

  if (!steps.length) return <Typography variant="caption">No steps</Typography>;
  const live = i => g.boxes[i].steps.some(s => s.status === "in_progress");
  const ctl = { width: 30, height: 30, borderRadius: 1.5, color: C.dim, "&:hover": { color: C.cyan, bgcolor: alpha(C.cyan, .08) } };
  return (
    <Box ref={wrap} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      sx={{ position: "relative", height, overflow: "hidden", borderRadius: full ? 0 : 2.5, border: full ? "none" : `1px solid ${C.line}`, bgcolor: "#0a0d1a", cursor: "grab", touchAction: "none", userSelect: "none" }}>
      <Box sx={{ position: "absolute", left: 20, top: 16, zIndex: 1, pointerEvents: "none" }}>
        <Typography sx={{ fontWeight: 700, fontSize: 15 }}>{name || "workflow"}</Typography>
        <Typography sx={{ fontSize: 12, color: "text.secondary" }}>on: {(on?.length ? on : ["manual"]).join(", ")}</Typography>
      </Box>
      {toolbar && <Box sx={{ position: "absolute", right: 12, top: 12, zIndex: 2 }}>{toolbar}</Box>}

      <Box sx={{ position: "absolute", left: 0, top: 0, transformOrigin: "0 0", transform: `translate(${t.x}px, ${t.y}px) scale(${t.k})`, width: g.w, height: g.h }}>
        <svg width={g.w} height={g.h} style={{ position: "absolute", inset: 0, overflow: "visible", pointerEvents: "none" }} aria-hidden="true">
          {g.edges.map(e => {
            const on = hot != null && (e.from === hot || e.to === hot);
            const flowing = live(e.to);
            const failed = g.boxes[e.from].steps.some(s => s.status === "failure");
            const col = on ? C.blue : flowing ? C.amber : failed && g.boxes[e.to].cond ? alpha(C.red, .55) : alpha(C.dim, .45);
            const d = edgePath(e);
            return (
              <g key={e.id} style={{ opacity: hot != null && !on ? .35 : 1, transition: "opacity .15s" }}>
                <path d={d} fill="none" stroke={col} strokeWidth={on ? 2.2 : 1.6} strokeDasharray={flowing ? "5 5" : undefined}>
                  {flowing && <animate attributeName="stroke-dashoffset" from="20" to="0" dur=".7s" repeatCount="indefinite" />}
                </path>
                {flowing && <circle r="3" fill={C.amber}><animateMotion dur="1.2s" repeatCount="indefinite" path={d} /></circle>}
              </g>
            );
          })}
        </svg>
        {g.boxes.map((b, bi) => {
          const sel = b.steps.some(s => s.id === selected);
          const conn = hot != null && (hot === bi || g.edges.some(e => (e.from === hot && e.to === bi) || (e.to === hot && e.from === bi)));
          const hasIn = g.edges.some(e => e.to === bi), hasOut = g.edges.some(e => e.from === bi);
          const port = side => <Box sx={{ position: "absolute", [side]: -5, top: (b.group ? b.h / 2 : NH / 2) - (side === "left" && b.group ? b.h / 2 - GP - NH / 2 : 0) - 5, width: 10, height: 10, borderRadius: "50%",
            bgcolor: conn ? C.blue : "#1b2140", border: `2px solid ${conn ? alpha(C.blue, .5) : C.line2}`, transition: "background .15s" }} />;
          return (
            <Box key={b.key} component={motion.div} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: b.col * .08 }}
              role={b.group ? "group" : undefined} aria-label={b.group ? `${b.steps.length} steps` : undefined}
              sx={{ position: "absolute", left: b.x, top: b.y, width: b.w, height: b.h }}>
              {b.cond && <Box title={`if: ${b.cond}`} sx={{ position: "absolute", left: 10, top: -21, px: 1, height: 21, maxWidth: b.w - 20, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", lineHeight: "21px", fontSize: 11, fontFamily: MONO,
                color: b.cond.includes("failure()") ? C.red : STATUS_COND.test(b.cond) ? C.amber : C.violet,
                bgcolor: "#121733", border: `1px solid ${C.line2}`, borderBottom: "none", borderRadius: "6px 6px 0 0" }}>if: {condLabel(b.cond)}</Box>}
              <Box sx={{ position: "absolute", inset: 0, borderRadius: 2, bgcolor: "#121733", border: `1px solid ${sel && !b.group ? C.cyan : conn ? alpha(C.blue, .6) : C.line2}`,
                boxShadow: live(bi) ? `0 0 0 3px ${alpha(C.amber, .15)}` : sel && !b.group ? `0 0 0 3px ${alpha(C.cyan, .18)}` : "0 6px 18px -12px #000", transition: "border-color .15s, box-shadow .2s",
                p: b.group ? `${GP}px` : 0 }}>
                {b.steps.map(s => <Job key={s.id} s={s} bi={bi} inGroup={b.group} selected={selected === s.id} onSelect={onSelect} hot={hot} setHot={setHot} />)}
              </Box>
              {hasIn && port("left")}
              {hasOut && port("right")}
            </Box>
          );
        })}
      </Box>

      <Stack direction="row" sx={{ position: "absolute", right: 12, bottom: 12, gap: 1, zIndex: 2 }}>
        <Box sx={{ border: `1px solid ${C.line2}`, borderRadius: 2, bgcolor: "#121733" }}>
          <Tooltip title="Fit to view"><IconButton aria-label="Fit to view" sx={ctl} onClick={fit}><FitScreen sx={{ fontSize: 18 }} /></IconButton></Tooltip>
          <Tooltip title={full ? "Exit full screen" : "Full screen"}><IconButton aria-label={full ? "Exit full screen" : "Full screen"} sx={ctl} onClick={() => document.fullscreenElement ? document.exitFullscreen() : wrap.current?.requestFullscreen?.()}>{full ? <FullscreenExit sx={{ fontSize: 18 }} /> : <Fullscreen sx={{ fontSize: 18 }} />}</IconButton></Tooltip>
        </Box>
        <Box sx={{ border: `1px solid ${C.line2}`, borderRadius: 2, bgcolor: "#121733", display: "flex" }}>
          <Tooltip title="Zoom out"><IconButton aria-label="Zoom out" sx={ctl} onClick={() => zoomAt(1 / 1.2, ...mid())}><Remove sx={{ fontSize: 18 }} /></IconButton></Tooltip>
          <Box sx={{ width: "1px", bgcolor: C.line2 }} />
          <Tooltip title="Zoom in (or Ctrl + scroll)"><IconButton aria-label="Zoom in" sx={ctl} onClick={() => zoomAt(1.2, ...mid())}><Add sx={{ fontSize: 18 }} /></IconButton></Tooltip>
        </Box>
      </Stack>
    </Box>
  );
}
