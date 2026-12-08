import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Box, Button, ButtonBase, CircularProgress, Collapse, Divider, IconButton, InputAdornment, ListItemIcon, ListItemText, Menu, MenuItem, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { motion } from "motion/react";
import ChevronRight from "@mui/icons-material/ChevronRight";
import Search from "@mui/icons-material/Search";
import Download from "@mui/icons-material/Download";
import UnfoldMore from "@mui/icons-material/UnfoldMore";
import UnfoldLess from "@mui/icons-material/UnfoldLess";
import ContentCopy from "@mui/icons-material/ContentCopy";
import Refresh from "@mui/icons-material/Refresh";
import SettingsIcon from "@mui/icons-material/Settings";
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import Check from "@mui/icons-material/Check";
import Close from "@mui/icons-material/Close";
import CheckCircle from "@mui/icons-material/CheckCircle";
import Cancel from "@mui/icons-material/Cancel";
import DoNotDisturbOn from "@mui/icons-material/DoNotDisturbOn";
import Block from "@mui/icons-material/Block";
import RadioButtonUnchecked from "@mui/icons-material/RadioButtonUnchecked";
import Construction from "@mui/icons-material/Construction";
import Flag from "@mui/icons-material/Flag";
import { C, MONO, STATUS_COLOR } from "../theme";
import { ago, download, fmtDur, num, post } from "../api";
import { stepVisual } from "./Pipeline";
import { useToast } from "../store";

const LEVEL = { debug: C.violet, warn: C.amber, error: C.red, group: C.text, info: alpha(C.text, .88), reason: "#c4b5fd" };
const stamp = t => { const d = new Date(t * 1000); return d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0") };
const VERB = { ok: "succeeded", error: "failed", cancelled: "was cancelled", running: "is running" };

function hl(text, q) {
  if (!q) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark style={{ background: alpha(C.amber, .4), color: "inherit", borderRadius: 3 }}>{text.slice(i, i + q.length)}</mark>{hl(text.slice(i + q.length), q)}</>;
}

export function StateIcon({ status, size = 18 }) {
  const s = { fontSize: size };
  if (status === "in_progress" || status === "running")
    return <Box component={motion.div} animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: "linear" }}
      sx={{ width: size - 4, height: size - 4, m: "2px", borderRadius: "50%", border: `2px solid ${alpha(C.amber, .3)}`, borderTopColor: C.amber, flex: "none" }} />;
  if (status === "success" || status === "ok") return <CheckCircle sx={{ ...s, color: alpha(C.green, .85) }} />;
  if (status === "failure" || status === "error") return <Cancel sx={{ ...s, color: C.red }} />;
  if (status === "skipped") return <DoNotDisturbOn sx={{ ...s, color: C.dim }} />;
  if (status === "cancelled") return <Block sx={{ ...s, color: C.amber }} />;
  return <RadioButtonUnchecked sx={{ ...s, color: alpha(C.dim, .6) }} />;
}

/* tiny Markdown: **bold**, `code`, "- " bullets and paragraphs, enough for the explanation */
function Md({ text }) {
  const inline = s => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((p, i) => p.startsWith("**") ? <b key={i}>{p.slice(2, -2)}</b>
    : p.startsWith("`") ? <Box key={i} component="code" sx={{ fontFamily: MONO, fontSize: 12, bgcolor: alpha(C.blue, .14), px: .5, borderRadius: .75 }}>{p.slice(1, -1)}</Box> : p);
  return text.split("\n").filter(l => l.trim()).map((l, i) => /^\s*[-*] /.test(l)
    ? <Stack key={i} direction="row" sx={{ gap: 1, pl: 1, my: .3 }}><Box sx={{ color: C.cyan }}>•</Box><Box>{inline(l.replace(/^\s*[-*] /, ""))}</Box></Stack>
    : <Box key={i} sx={{ my: .6 }}>{inline(l.replace(/^#+\s*/, ""))}</Box>);
}

/* GitHub Actions style job log: Set up job, one collapsible group per step, Complete job */
export default function LogViewer({ steps = [], run, runId, live, focus, onRefresh, height = 640 }) {
  const toast = useToast();
  const [open, setOpen] = useState({});
  const [q, setQ] = useState("");
  const [ts, setTs] = useState(false);
  const [follow, setFollow] = useState(true);
  const [debug, setDebug] = useState(true);
  const [menu, setMenu] = useState(null);
  const [line, setLine] = useState(null);
  const [ex, setEx] = useState(null); // {loading} | {result} | {error}
  const box = useRef(null);
  const refs = useRef({});

  const groups = useMemo(() => {
    const g = steps.map(s => ({ ...s, logs: s.logs || [] }));
    if (!run) return g;
    const t0 = run.started_at;
    const setup = {
      id: "__setup", name: "Set up job", Icon: Construction, status: "success", started_at: t0, ended_at: steps[0]?.started_at || t0,
      logs: [
        { ts: t0, level: "info", msg: `Run #${run.id} · agent ${run.agent}` },
        { ts: t0, level: "info", msg: `Workflow: ${run.workflow_name} · on: ${(run.workflow_on || ["manual"]).join(", ")} · triggered via ${run.source}` },
        { ts: t0, level: "info", msg: `Steps: ${steps.map(s => s.id).join(" → ") || "none"}` },
        { ts: t0, level: run.debug ? "warn" : "info", msg: `Debug logging ${run.debug ? "on" : "off"}` },
        { ts: t0, level: "info", msg: `Started ${new Date(t0 * 1000).toLocaleString()}` },
      ],
    };
    const end = t0 + (run.latency_ms || 0) / 1000;
    const finished = !live;
    const complete = {
      id: "__complete", name: "Complete job", Icon: Flag, status: finished ? (run.status === "ok" ? "success" : run.status === "cancelled" ? "cancelled" : "failure") : "queued",
      started_at: finished ? end : null, ended_at: finished ? end : null,
      logs: finished ? [
        { ts: end, level: "info", msg: `Status: ${run.status} · ${fmtDur((run.latency_ms || 0) / 1000)}` },
        { ts: end, level: "info", msg: `Tokens: ${num((run.prompt_tokens || 0) + (run.completion_tokens || 0))} (${run.prompt_tokens || 0} prompt + ${run.completion_tokens || 0} completion) · tool calls ${run.tool_calls ?? 0} · LLM turns ${run.steps ?? 0}` },
        ...(run.error ? [{ ts: end, level: "error", msg: run.error }] : []),
        { ts: end, level: "info", msg: `Process completed with ${run.status === "ok" ? "success" : "exit code 1"}.` },
      ] : [],
    };
    return [setup, ...g, complete];
  }, [steps, run, live]);

  // open running/failed steps automatically, and the one picked in the graph
  useEffect(() => {
    setOpen(o => {
      const n = { ...o };
      for (const s of steps) if (n[s.id] === undefined && (s.status === "in_progress" || s.status === "failure")) n[s.id] = true;
      if (steps.length && !Object.values(n).some(Boolean) && n.__init === undefined) { n[steps[steps.length - 1].id] = true; n.__init = true }
      return n;
    });
  }, [steps]);
  useEffect(() => {
    if (!focus) return;
    setOpen(o => ({ ...o, [focus]: true }));
    setTimeout(() => refs.current[focus]?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 60);
  }, [focus]);
  const total = steps.reduce((a, s) => a + (s.logs?.length || 0), 0);
  useEffect(() => { if (live && follow && box.current) box.current.scrollTop = box.current.scrollHeight }, [total, live, follow]);
  useEffect(() => { setEx(null) }, [runId]);

  const filtered = useMemo(() => groups.map(s => ({
    ...s, shown: s.logs.map((l, i) => ({ ...l, n: i + 1 })).filter(l => (debug || l.level !== "debug") && (!q || String(l.msg).toLowerCase().includes(q.toLowerCase()))),
  })), [groups, q, debug]);
  const matches = q ? filtered.reduce((a, s) => a + s.shown.length, 0) : null;

  const copy = async s => {
    const text = s.logs.map(l => `${stamp(l.ts)} [${l.level}] ${l.msg}`).join("\n");
    try { await navigator.clipboard.writeText(text); toast(`Copied ${s.logs.length} log lines`, "success") } catch { toast("Clipboard is not available here", "warning") }
  };
  const explain = async () => {
    setEx({ loading: true });
    try { setEx({ result: await post(`/api/runs/${runId}/explain`) }) } catch (e) { setEx({ error: e.message }) }
  };
  const failed = run && !live && (run.status === "error" || steps.some(s => s.status === "failure"));
  const toggle = (k, v, set) => <MenuItem onClick={() => set(!v)}><ListItemIcon>{v ? <Check fontSize="small" /> : null}</ListItemIcon><ListItemText>{k}</ListItemText></MenuItem>;

  return (
    <Box sx={{ borderRadius: 3, border: `1px solid ${C.line}`, overflow: "hidden", bgcolor: "rgba(4,6,16,.78)" }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1.2, flexWrap: "wrap", px: 2, py: 1.5, borderBottom: `1px solid ${C.line}` }}>
        <Box sx={{ flex: 1, minWidth: 180 }}>
          <Typography sx={{ fontWeight: 700, color: C.cyan, fontSize: 15 }}>{run ? `${run.agent} · ${run.workflow_name}` : "Logs"}</Typography>
          {run && <Typography variant="caption" component="div">
            {live ? `running for ${fmtDur((run.latency_ms || 0) / 1000)}` : `${VERB[run.status] || run.status} ${ago(run.started_at)} in ${fmtDur((run.latency_ms || 0) / 1000)}`}
          </Typography>}
        </Box>
        <TextField placeholder="Search logs" value={q} onChange={e => setQ(e.target.value)} sx={{ width: { xs: "100%", sm: 240 } }}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }, htmlInput: { "aria-label": "Search logs" } }} />
        {matches !== null && <Typography variant="caption">{matches} lines</Typography>}
        {failed && <Button variant="outlined" size="small" startIcon={ex?.loading ? <CircularProgress size={14} /> : <AutoAwesome />} onClick={explain} disabled={ex?.loading}>Explain error</Button>}
        {onRefresh && <Tooltip title="Refresh"><IconButton aria-label="Refresh logs" onClick={onRefresh}><Refresh fontSize="small" /></IconButton></Tooltip>}
        <Tooltip title="Log settings"><IconButton aria-label="Log settings" onClick={e => setMenu(e.currentTarget)}><SettingsIcon fontSize="small" /></IconButton></Tooltip>
        <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
          {toggle("Show timestamps", ts, setTs)}
          {toggle("Show debug lines", debug, setDebug)}
          {live && toggle("Follow new lines", follow, setFollow)}
          <Divider />
          <MenuItem onClick={() => { setOpen(Object.fromEntries(groups.map(s => [s.id, true]))); setMenu(null) }}><ListItemIcon><UnfoldMore fontSize="small" /></ListItemIcon><ListItemText>Expand all steps</ListItemText></MenuItem>
          <MenuItem onClick={() => { setOpen({ __init: true }); setMenu(null) }}><ListItemIcon><UnfoldLess fontSize="small" /></ListItemIcon><ListItemText>Collapse all steps</ListItemText></MenuItem>
          {runId && <MenuItem onClick={() => { setMenu(null); download(`/api/runs/${runId}/logs`, `run-${runId}.log`).catch(e => toast(e.message, "error")) }}><ListItemIcon><Download fontSize="small" /></ListItemIcon><ListItemText>Download raw log</ListItemText></MenuItem>}
        </Menu>
      </Stack>

      <Collapse in={!!ex} unmountOnExit>
        <Box sx={{ m: 1.5, p: 2, borderRadius: 2.5, border: `1px solid ${alpha(C.violet, .45)}`, bgcolor: alpha(C.violet, .06), position: "relative" }}>
          <Stack direction="row" sx={{ alignItems: "center", gap: 1, mb: .5 }}>
            <AutoAwesome sx={{ fontSize: 18, color: C.violet }} />
            <Typography sx={{ fontWeight: 700, flex: 1 }}>Error explanation</Typography>
            <IconButton size="small" aria-label="Close explanation" onClick={() => setEx(null)}><Close fontSize="small" /></IconButton>
          </Stack>
          {ex?.loading && <Typography variant="caption">Asking the agent's model… it gets the failed steps' redacted logs and the workflow YAML. Free models can take a minute or two.</Typography>}
          {ex?.error && <Alert severity="error" variant="outlined">{ex.error}</Alert>}
          {ex?.result && <>
            <Box sx={{ fontSize: 13.5, lineHeight: 1.6 }}><Md text={ex.result.explanation} /></Box>
            <Typography variant="caption" component="div" sx={{ mt: 1, fontFamily: MONO }}>
              {ex.result.model} · {ex.result.provider}{ex.result.private ? " (private)" : " (cloud)"} · {fmtDur(ex.result.ms / 1000)} · {ex.result.tokens} tokens · AI-generated, check before applying
            </Typography>
          </>}
        </Box>
      </Collapse>

      <Box ref={box} sx={{ maxHeight: height, overflow: "auto", py: .5 }}>
        {filtered.map(s => {
          const isOpen = !!open[s.id] || (!!q && s.shown.length > 0);
          const Icon = s.Icon || stepVisual(s).Icon;
          const took = s.started_at && s.ended_at ? fmtDur(s.ended_at - s.started_at) : s.status === "in_progress" ? "…" : "";
          const bad = s.status === "failure";
          return (
            <Box key={s.id} ref={el => { refs.current[s.id] = el }}>
              <Stack direction="row" sx={{ alignItems: "center", mx: 1, borderRadius: 1.5, bgcolor: isOpen ? alpha(C.blue, .07) : focus === s.id ? alpha(C.cyan, .05) : "transparent",
                position: isOpen ? "sticky" : "static", top: 0, zIndex: 1, backdropFilter: isOpen ? "blur(8px)" : "none", "&:hover .copy": { opacity: 1 } }}>
                <ButtonBase onClick={() => setOpen(o => ({ ...o, [s.id]: !isOpen }))} aria-expanded={isOpen} disabled={s.status === "queued" && !s.logs.length}
                  sx={{ flex: 1, justifyContent: "flex-start", gap: 1.3, px: 1, py: 1, textAlign: "left", borderRadius: 1.5, "&:hover": { bgcolor: alpha(C.blue, .06) } }}>
                  <ChevronRight sx={{ fontSize: 18, color: "text.secondary", transform: isOpen ? "rotate(90deg)" : "none", transition: "transform .2s", visibility: s.logs.length ? "visible" : "hidden" }} />
                  <StateIcon status={s.status} />
                  <Icon sx={{ fontSize: 16, color: bad ? C.red : alpha(C.text, .7) }} />
                  <Typography sx={{ fontSize: 13.5, fontWeight: isOpen ? 650 : 500, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: s.status === "skipped" || s.status === "queued" ? "text.secondary" : "text.primary" }}>
                    {s.name}{s.uses && <Box component="span" sx={{ ml: 1, fontFamily: MONO, fontSize: 11, color: "text.secondary", display: { xs: "none", sm: "inline" } }}>{s.uses}</Box>}
                  </Typography>
                  <Typography sx={{ fontFamily: MONO, fontSize: 11.5, color: "text.secondary", minWidth: 48, textAlign: "right" }}>{took}</Typography>
                </ButtonBase>
                <Tooltip title="Copy this step's log"><span><IconButton className="copy" size="small" aria-label={`Copy log of ${s.name}`} onClick={() => copy(s)} disabled={!s.logs.length} sx={{ opacity: { xs: 1, md: 0 }, transition: "opacity .15s" }}><ContentCopy sx={{ fontSize: 15 }} /></IconButton></span></Tooltip>
              </Stack>
              <Collapse in={isOpen} unmountOnExit>
                <Box sx={{ py: .75, fontFamily: MONO, fontSize: 12, lineHeight: "20px" }}>
                  {!s.shown.length && <Box sx={{ color: "text.secondary", pl: 7, py: .3 }}>{s.status === "queued" ? "Waiting to start" : q ? "No matching lines" : "No log lines"}</Box>}
                  {s.shown.map(l => {
                    const key = `${s.id}:${l.n}`;
                    const err = l.level === "error", warn = l.level === "warn";
                    return (
                      <Box key={l.n} sx={{ display: "grid", gridTemplateColumns: ts ? "64px 104px 1fr" : "64px 1fr", pr: 2,
                        bgcolor: line === key ? alpha(C.amber, .12) : err ? alpha(C.red, .12) : "transparent", "&:hover": { bgcolor: line === key ? alpha(C.amber, .14) : err ? alpha(C.red, .16) : alpha(C.blue, .06) } }}>
                        <Box component="button" onClick={() => setLine(line === key ? null : key)} aria-label={`Line ${l.n}`}
                          sx={{ all: "unset", cursor: "pointer", color: alpha(C.dim, .6), textAlign: "right", pr: 2, userSelect: "none", "&:hover": { color: C.text } }}>{l.n}</Box>
                        {ts && <Box sx={{ color: alpha(C.dim, .75), userSelect: "none" }}>{stamp(l.ts)}</Box>}
                        <Box sx={{ color: LEVEL[l.level] || C.text, whiteSpace: "pre-wrap", wordBreak: "break-word", fontWeight: l.level === "group" ? 650 : 400, fontStyle: l.level === "reason" ? "italic" : "normal" }}>
                          {l.level === "group" && <span style={{ color: C.dim }}>▶ </span>}
                          {err && <b>Error: </b>}
                          {warn && <b>Warning: </b>}
                          {l.level === "debug" && <span style={{ opacity: .7 }}>##[debug] </span>}
                          {hl(String(l.msg).replace(/^Error: /, ""), q)}
                        </Box>
                      </Box>
                    );
                  })}
                </Box>
              </Collapse>
            </Box>
          );
        })}
        {!steps.length && <Typography sx={{ p: 2, color: "text.secondary", fontFamily: MONO, fontSize: 12 }}>No steps yet</Typography>}
      </Box>
    </Box>
  );
}
