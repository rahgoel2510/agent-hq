import { useEffect, useRef, useState } from "react";
import { Box, Button, ButtonBase, Chip, Collapse, IconButton, LinearProgress, ListItemIcon, ListItemText, Menu, MenuItem, Stack, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import ArrowBack from "@mui/icons-material/ArrowBack";
import Replay from "@mui/icons-material/Replay";
import BugReport from "@mui/icons-material/BugReport";
import StopCircle from "@mui/icons-material/StopCircle";
import Download from "@mui/icons-material/Download";
import ContentCopy from "@mui/icons-material/ContentCopy";
import ArrowDropDown from "@mui/icons-material/ArrowDropDown";
import MoreHoriz from "@mui/icons-material/MoreHoriz";
import Description from "@mui/icons-material/Description";
import SmartToy from "@mui/icons-material/SmartToy";
import HomeOutlined from "@mui/icons-material/HomeOutlined";
import Terminal from "@mui/icons-material/Terminal";
import Cancel from "@mui/icons-material/Cancel";
import WarningAmber from "@mui/icons-material/WarningAmber";
import DoNotDisturbOn from "@mui/icons-material/DoNotDisturbOn";
import { C, MONO } from "../theme";
import { ago, clip, download, fmtDur, get, num, post } from "../api";
import { useRoute, useToast } from "../store";
import { Empty, GlassCard, SectionTitle } from "../components/ui";
import Pipeline from "../components/Pipeline";
import LogViewer, { StateIcon } from "../components/LogViewer";

const STATUS_WORD = { ok: "Success", error: "Failure", cancelled: "Cancelled", running: "In progress" };

function TextBlock({ title, text, color, empty }) {
  const toast = useToast();
  const copy = async () => { try { await navigator.clipboard.writeText(text || ""); toast("Copied", "success") } catch { toast("Clipboard is not available here", "warning") } };
  return (
    <GlassCard accent={color}>
      <SectionTitle right={text ? <Button size="small" startIcon={<ContentCopy sx={{ fontSize: 15 }} />} onClick={copy}>Copy</Button> : null}>{title}</SectionTitle>
      <Box sx={{ fontFamily: MONO, fontSize: 12.5, whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: 300, overflow: "auto", color: text ? C.text : "text.secondary" }}>{text || empty}</Box>
    </GlassCard>
  );
}

export default function RunDetail({ id }) {
  const { navigate } = useRoute();
  const toast = useToast();
  const [run, setRun] = useState(null);
  const [error, setError] = useState(null);
  const [sel, setSel] = useState(null);
  const [showWf, setShowWf] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rerunMenu, setRerunMenu] = useState(null);
  const [more, setMore] = useState(null);
  const live = useRef(true);
  const logsRef = useRef(null);

  useEffect(() => {
    let stop = false, timer;
    const load = async () => {
      try {
        const r = await get(`/api/runs/${id}`);
        if (stop) return;
        setRun(r); setError(null);
        live.current = r.live || r.status === "running";
      } catch (e) { if (!stop) setError(e.message) }
      if (!stop) timer = setTimeout(load, live.current ? 700 : 5000);
    };
    load();
    return () => { stop = true; clearTimeout(timer) };
  }, [id]);

  const reload = async () => { try { setRun(await get(`/api/runs/${id}`)) } catch (e) { toast(e.message, "error") } };
  const cancel = async () => { setBusy(true); try { await post(`/api/runs/${id}/cancel`); toast("Cancel requested", "info") } catch (e) { toast(e.message, "error") } finally { setBusy(false) } };
  const rerun = async dbg => {
    setBusy(true);
    try { const r = await post(`/api/runs/${id}/rerun`, { debug: dbg }); toast(`Run #${r.id} started${dbg ? " with debug logging" : ""}`, "success"); navigate(`/runs/${r.id}`) }
    catch (e) { toast(e.message, "error") } finally { setBusy(false) }
  };

  if (error && !run) return <GlassCard><Empty title={`Run #${id} not found`} action={<Button onClick={() => navigate("/runs")}>All runs</Button>}>{error}</Empty></GlassCard>;
  if (!run) return <LinearProgress sx={{ mt: 4 }} />;
  const isLive = run.live || run.status === "running";
  const steps = run.wf_steps || [];
  const done = steps.filter(s => ["success", "failure", "skipped", "cancelled"].includes(s.status)).length;
  const col = { ok: C.green, error: C.red, cancelled: C.amber, running: C.cyan }[run.status] || C.dim;

  const failedSteps = steps.filter(s => s.status === "failure" && s.error);
  const notes = [
    ...failedSteps.map(s => ({ level: s.continue_on_error ? "warn" : "error", msg: s.error, step: s })),
    ...(run.error && !failedSteps.length ? [{ level: run.status === "cancelled" ? "warn" : "error", msg: run.error }] : []),
    ...steps.filter(s => s.status === "skipped").map(s => ({ level: "skip", msg: `Skipped: if: ${s.if} was not met`, step: s })),
  ];
  const pick = sid => setSel(sid === sel ? null : sid);
  const side = (active, onClick, icon, label, key) => (
    <ButtonBase key={key} onClick={onClick} sx={{ width: "100%", justifyContent: "flex-start", gap: 1.2, px: 1.5, py: .9, borderRadius: 2, textAlign: "left",
      bgcolor: active ? alpha(C.blue, .1) : "transparent", borderLeft: `2px solid ${active ? C.cyan : "transparent"}`, "&:hover": { bgcolor: alpha(C.blue, .07) } }}>
      {icon}<Typography noWrap sx={{ fontSize: 13, fontWeight: active ? 650 : 500, flex: 1, minWidth: 0 }}>{label}</Typography>
    </ButtonBase>
  );

  return (
    <>
      <Button size="small" startIcon={<ArrowBack />} onClick={() => navigate(`/agents/${run.agent}`)} sx={{ mb: 1, color: "text.secondary" }}>{run.agent}</Button>
      <Stack direction="row" sx={{ alignItems: "flex-start", gap: 1.5, mb: 2.5, flexWrap: "wrap" }}>
        <Box sx={{ mt: .6 }}><StateIcon status={run.status} size={28} /></Box>
        <Box sx={{ flex: 1, minWidth: 220 }}>
          <Typography variant="h5" sx={{ fontWeight: 750, lineHeight: 1.25 }}>{clip((run.input || "").split("\n")[0], 90) || run.workflow_name}</Typography>
          <Typography sx={{ color: "text.secondary", fontSize: 15 }}>{run.workflow_name} <Box component="span" sx={{ fontFamily: MONO }}>#{run.id}</Box></Typography>
        </Box>
        <Stack direction="row" sx={{ gap: 1, alignItems: "center" }}>
          {isLive && <Button color="warning" variant="outlined" startIcon={<StopCircle />} onClick={cancel} disabled={busy}>Cancel run</Button>}
          {!isLive && <Button variant="outlined" startIcon={<Replay />} endIcon={<ArrowDropDown />} onClick={e => setRerunMenu(e.currentTarget)} disabled={busy}>Re-run jobs</Button>}
          <IconButton aria-label="More run actions" onClick={e => setMore(e.currentTarget)} sx={{ border: `1px solid ${C.line2}`, borderRadius: 2 }}><MoreHoriz /></IconButton>
        </Stack>
        <Menu anchorEl={rerunMenu} open={!!rerunMenu} onClose={() => setRerunMenu(null)}>
          <MenuItem onClick={() => { setRerunMenu(null); rerun(false) }}><ListItemIcon><Replay fontSize="small" /></ListItemIcon><ListItemText primary="Re-run all jobs" secondary="Same input, same agent settings" /></MenuItem>
          <MenuItem onClick={() => { setRerunMenu(null); rerun(true) }}><ListItemIcon><BugReport fontSize="small" /></ListItemIcon><ListItemText primary="Re-run with debug logging" secondary="Adds request/response and tracebacks to the logs" /></MenuItem>
        </Menu>
        <Menu anchorEl={more} open={!!more} onClose={() => setMore(null)}>
          <MenuItem onClick={() => { setMore(null); setShowWf(s => !s) }}><ListItemIcon><Description fontSize="small" /></ListItemIcon><ListItemText>{showWf ? "Hide" : "View"} workflow file</ListItemText></MenuItem>
          <MenuItem onClick={() => { setMore(null); download(`/api/runs/${id}/logs`, `run-${id}.log`).catch(e => toast(e.message, "error")) }}><ListItemIcon><Download fontSize="small" /></ListItemIcon><ListItemText>Download log archive</ListItemText></MenuItem>
          <MenuItem onClick={() => { setMore(null); navigate(`/agents/${run.agent}`) }}><ListItemIcon><SmartToy fontSize="small" /></ListItemIcon><ListItemText>Open agent {run.agent}</ListItemText></MenuItem>
        </Menu>
      </Stack>

      {isLive && <LinearProgress variant={steps.length ? "determinate" : "indeterminate"} value={steps.length ? done / steps.length * 100 : 0} sx={{ mb: 2, borderRadius: 9, height: 4 }} aria-label="Run progress" />}

      <Box sx={{ display: "grid", gap: 2.5, gridTemplateColumns: { xs: "1fr", md: "220px minmax(0,1fr)" }, alignItems: "start" }}>
        <Box component="nav" aria-label="Run sections" sx={{ display: { xs: "none", md: "block" }, position: "sticky", top: 80 }}>
          {side(!sel, () => { setSel(null); window.scrollTo({ top: 0, behavior: "smooth" }) }, <HomeOutlined sx={{ fontSize: 18, color: C.dim }} />, "Summary", "summary")}
          <Typography variant="overline" sx={{ display: "block", color: "text.secondary", px: 1.5, mt: 2, mb: .5 }}>Jobs</Typography>
          {steps.map(s => side(sel === s.id, () => pick(s.id), <StateIcon status={s.status} size={16} />, s.name, s.id))}
          <Typography variant="overline" sx={{ display: "block", color: "text.secondary", px: 1.5, mt: 2, mb: .5 }}>Run details</Typography>
          {side(showWf, () => setShowWf(s => !s), <Description sx={{ fontSize: 17, color: C.dim }} />, "Workflow file", "wf")}
          {side(false, () => logsRef.current?.scrollIntoView({ behavior: "smooth" }), <Terminal sx={{ fontSize: 17, color: C.dim }} />, "Logs", "logs")}
        </Box>

        <Stack sx={{ gap: 2, minWidth: 0 }}>
          <GlassCard sx={{ p: 2.2 }}>
            <Box sx={{ display: "grid", gap: 2.5, gridTemplateColumns: { xs: "1fr 1fr", lg: "1.6fr repeat(4, 1fr)" } }}>
              <Box sx={{ gridColumn: { xs: "1 / -1", lg: "auto" } }}>
                <Typography variant="caption" component="div">Triggered via {run.source} {ago(run.started_at)}</Typography>
                <Stack direction="row" sx={{ gap: 1, alignItems: "center", mt: .7, flexWrap: "wrap" }}>
                  <SmartToy sx={{ fontSize: 18, color: C.cyan }} />
                  <Typography sx={{ fontWeight: 650, fontSize: 14 }}>{run.agent}</Typography>
                  <Chip size="small" variant="outlined" label={run.workflow_name} sx={{ fontFamily: MONO, fontSize: 11, color: C.blue }} />
                  {run.debug && <Chip size="small" icon={<BugReport sx={{ fontSize: 14 }} />} label="debug" variant="outlined" sx={{ color: C.violet }} />}
                </Stack>
              </Box>
              {[["Status", <Box component="span" sx={{ color: col }}>{STATUS_WORD[run.status] || run.status}</Box>], ["Total duration", fmtDur((run.latency_ms || 0) / 1000)],
                ["Jobs", `${done}/${steps.length}`], ["Tokens · tools", `${num((run.prompt_tokens || 0) + (run.completion_tokens || 0))} · ${run.tool_calls ?? 0}`]].map(([k, v]) => (
                <Box key={k}><Typography variant="caption" component="div">{k}</Typography><Typography sx={{ fontWeight: 700, fontSize: 18, mt: .4, fontFamily: k === "Status" ? undefined : MONO }}>{v}</Typography></Box>
              ))}
            </Box>
          </GlassCard>

          <Box>
            <Pipeline steps={steps} name={run.workflow_name} on={run.workflow_on} input={run.input} selected={sel} onSelect={pick} />
            <Collapse in={showWf} unmountOnExit>
              <Box component="pre" sx={{ mt: 1.5, p: 2, borderRadius: 3, bgcolor: "rgba(2,4,12,.7)", border: `1px solid ${C.line}`, fontFamily: MONO, fontSize: 12, overflow: "auto", maxHeight: 320, m: 0 }}>{run.workflow}</Box>
            </Collapse>
          </Box>

          {notes.length > 0 && <GlassCard sx={{ p: 0 }}>
            <Box sx={{ px: 2.2, pt: 1.8, pb: 1 }}>
              <Typography sx={{ fontWeight: 700 }}>Annotations</Typography>
              <Typography variant="caption">{[["error", "error"], ["warn", "warning"], ["skip", "skipped step"]].map(([k, w]) => { const n = notes.filter(x => x.level === k).length; return n ? `${n} ${w}${n > 1 ? "s" : ""}` : null }).filter(Boolean).join(" and ")}</Typography>
            </Box>
            {notes.map((a, i) => (
              <Stack key={i} direction="row" sx={{ gap: 1.5, alignItems: "flex-start", px: 2.2, py: 1.4, borderTop: `1px solid ${C.line}` }}>
                {a.level === "error" ? <Cancel sx={{ fontSize: 18, color: C.red, mt: .2 }} /> : a.level === "warn" ? <WarningAmber sx={{ fontSize: 18, color: C.amber, mt: .2 }} /> : <DoNotDisturbOn sx={{ fontSize: 18, color: C.dim, mt: .2 }} />}
                <Typography sx={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 12.5, whiteSpace: "pre-wrap", wordBreak: "break-word", color: a.level === "skip" ? "text.secondary" : C.text }}>{a.msg}</Typography>
                {a.step && <ButtonBase onClick={() => pick(a.step.id)} sx={{ borderRadius: 1, px: .5, fontSize: 12.5, fontWeight: 650, color: C.cyan, whiteSpace: "nowrap" }}>{a.step.name}: <Box component="span" sx={{ fontFamily: MONO, fontWeight: 400, ml: .5 }}>{a.step.uses}</Box></ButtonBase>}
              </Stack>
            ))}
          </GlassCard>}

          <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" } }}>
            <TextBlock title="Input" text={run.input} color={C.blue} empty="(empty)" />
            <TextBlock title="Output" text={run.output} color={col} empty={isLive ? "Waiting for the workflow to finish…" : "(no output)"} />
          </Box>

          <Box ref={logsRef} sx={{ scrollMarginTop: 80 }}>
            <LogViewer steps={steps} run={run} runId={run.id} live={isLive} focus={sel} onRefresh={reload} />
          </Box>
        </Stack>
      </Box>
    </>
  );
}
