import { useState } from "react";
import { Box, Button, ButtonBase, LinearProgress, Stack, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { motion } from "motion/react";
import Add from "@mui/icons-material/Add";
import SmartToy from "@mui/icons-material/SmartToy";
import Cloud from "@mui/icons-material/Cloud";
import Computer from "@mui/icons-material/Computer";
import CheckCircle from "@mui/icons-material/CheckCircle";
import ErrorIcon from "@mui/icons-material/Error";
import WarningAmber from "@mui/icons-material/WarningAmber";
import Shield from "@mui/icons-material/Shield";
import GppMaybe from "@mui/icons-material/GppMaybe";
import Schedule from "@mui/icons-material/Schedule";
import ArrowForward from "@mui/icons-material/ArrowForward";
import TrendingUp from "@mui/icons-material/TrendingUp";
import TrendingDown from "@mui/icons-material/TrendingDown";
import { C, MONO } from "../theme";
import { ago, clip, dur, fmtDur, num } from "../api";
import { usePoll, useRoute } from "../store";
import { Dot, Empty, GlassCard, SectionTitle } from "../components/ui";
import { StateIcon } from "../components/LogViewer";
import { useAgentEditor } from "../components/Layout";

const RUN_STATE = { ok: "success", error: "failure", running: "in_progress", cancelled: "cancelled" };
const WORD = { ok: "succeeded", error: "failed", running: "running", cancelled: "cancelled" };
const pct = v => v == null ? "—" : `${Math.round(v)}%`;
const until = t => { const s = Math.max(0, t - Date.now() / 1000); return s < 60 ? `${Math.round(s)}s` : dur(Math.round(s)) };

/* what needs the user, most urgent first; a calm one-liner when nothing does */
function Attention({ items, agents, providers }) {
  const { navigate } = useRoute();
  if (!items.length) {
    const up = providers.filter(p => p.up).length;
    return (
      <GlassCard accent={C.green} sx={{ p: 2.2 }}>
        <Stack direction="row" sx={{ alignItems: "center", gap: 1.5 }}>
          <CheckCircle sx={{ color: C.green, fontSize: 30 }} />
          <Box>
            <Typography sx={{ fontWeight: 700, fontSize: 17 }}>Everything is running normally</Typography>
            <Typography variant="body2" color="text.secondary">
              {agents.filter(a => a.enabled).length} active agent{agents.length === 1 ? "" : "s"} · {up}/{providers.length} providers up · no failing agents · no alerts firing
            </Typography>
          </Box>
        </Stack>
      </GlassCard>
    );
  }
  const errs = items.filter(i => i.level === "error").length;
  return (
    <GlassCard accent={errs ? C.red : C.amber} sx={{ p: 0 }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1.2, px: 2.2, pt: 1.8, pb: 1.2 }}>
        {errs ? <ErrorIcon sx={{ color: C.red }} /> : <WarningAmber sx={{ color: C.amber }} />}
        <Typography sx={{ fontWeight: 700, fontSize: 16 }}>{items.length} thing{items.length > 1 ? "s" : ""} need{items.length > 1 ? "" : "s"} your attention</Typography>
      </Stack>
      {items.map((it, i) => (
        <Stack key={i} component={motion.div} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * .04 }}
          direction="row" sx={{ alignItems: "center", gap: 1.5, px: 2.2, py: 1.3, borderTop: `1px solid ${C.line}` }}>
          <Box sx={{ width: 4, alignSelf: "stretch", borderRadius: 4, bgcolor: it.level === "error" ? C.red : C.amber, flex: "none" }} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography sx={{ fontWeight: 650, fontSize: 14 }}>{it.title}</Typography>
            {it.detail && <Typography variant="caption" component="div" sx={{ fontFamily: MONO, mt: .3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={it.detail}>{it.detail}</Typography>}
          </Box>
          <Button size="small" variant="outlined" endIcon={<ArrowForward sx={{ fontSize: 15 }} />} onClick={() => navigate(it.href)} sx={{ flex: "none" }}>{it.action}</Button>
        </Stack>
      ))}
    </GlassCard>
  );
}

function Delta({ cur, prev, prevRuns, better = "up", fmt = v => v }) {
  if (!prevRuns) return <Typography variant="caption">no runs in the 24h before to compare</Typography>;
  if (cur == null || prev == null) return <Typography variant="caption">—</Typography>;
  const d = cur - prev;
  if (Math.abs(d) < 1e-9) return <Typography variant="caption">same as previous 24h</Typography>;
  const good = better === "neutral" ? null : better === "up" ? d > 0 : d < 0;
  const Icon = d > 0 ? TrendingUp : TrendingDown;
  return (
    <Stack direction="row" sx={{ alignItems: "center", gap: .4 }}>
      <Icon sx={{ fontSize: 15, color: good == null ? C.dim : good ? C.green : C.red }} />
      <Typography variant="caption" sx={{ color: good == null ? C.text : good ? C.green : C.red }}>{d > 0 ? "+" : "−"}{fmt(Math.abs(d))}</Typography>
      <Typography variant="caption">vs previous 24h</Typography>
    </Stack>
  );
}

function Activity({ day, prev, hours }) {
  const max = Math.max(1, ...hours.map(h => h.ok + h.error + h.other));
  const [hover, setHover] = useState(null);
  const h = hover != null ? hours[hover] : null;
  const figs = [
    { k: "Runs", v: day.runs, d: <Delta cur={day.runs} prev={prev.runs} prevRuns={prev.runs} better="neutral" fmt={num} /> },
    { k: "Success rate", v: pct(day.success_rate), color: day.success_rate == null ? undefined : day.success_rate >= 95 ? C.green : day.success_rate >= 75 ? C.amber : C.red,
      d: <Delta cur={day.success_rate} prev={prev.success_rate} prevRuns={prev.runs} fmt={v => `${Math.round(v)} pts`} />, sub: `${day.ok} ok · ${day.errors} failed` },
    { k: "Median duration", v: day.median_ms == null ? "—" : fmtDur(day.median_ms / 1000), d: <Delta cur={day.median_ms} prev={prev.median_ms} prevRuns={prev.runs} better="down" fmt={v => fmtDur(v / 1000)} /> },
    { k: "Tokens", v: num(day.tokens), d: <Delta cur={day.tokens} prev={prev.tokens} prevRuns={prev.runs} better="neutral" fmt={num} />, sub: `${day.tool_calls} tool calls` },
  ];
  return (
    <GlassCard sx={{ p: 2.2 }}>
      <SectionTitle sx={{ mb: 1.5 }}>Last 24 hours</SectionTitle>
      <Box sx={{ display: "grid", gap: 3, gridTemplateColumns: { xs: "1fr", lg: "minmax(0,1fr) minmax(0,1.15fr)" }, alignItems: "end" }}>
        <Box sx={{ display: "grid", gap: 2.5, gridTemplateColumns: "1fr 1fr" }}>
          {figs.map(f => (
            <Box key={f.k}>
              <Typography variant="caption" component="div">{f.k}</Typography>
              <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 26, lineHeight: 1.25, color: f.color }}>{f.v}</Typography>
              {f.sub && <Typography variant="caption" component="div" sx={{ fontFamily: MONO }}>{f.sub}</Typography>}
              {f.d}
            </Box>
          ))}
        </Box>
        <Box>
          <Stack direction="row" sx={{ alignItems: "baseline", mb: 1, gap: 1 }}>
            <Typography variant="caption" sx={{ flex: 1 }}>Runs per hour</Typography>
            <Typography variant="caption" sx={{ fontFamily: MONO, minHeight: 18 }}>
              {h ? `${new Date(h.t * 1000).toTimeString().slice(0, 5)}–${new Date((h.t + 3600) * 1000).toTimeString().slice(0, 5)} · ${h.ok} ok · ${h.error} failed` : ""}
            </Typography>
          </Stack>
          <Stack direction="row" sx={{ alignItems: "flex-end", gap: "3px", height: 120 }} onMouseLeave={() => setHover(null)} role="img"
            aria-label={`Runs per hour over the last 24 hours, ${day.runs} total`}>
            {hours.map((b, i) => {
              const tot = b.ok + b.error + b.other;
              return (
                <Box key={i} onMouseEnter={() => setHover(i)} sx={{ flex: 1, height: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-end", cursor: "default",
                  bgcolor: hover === i ? alpha(C.blue, .08) : "transparent", borderRadius: .5 }}>
                  {tot === 0 && <Box sx={{ height: 2, bgcolor: alpha(C.dim, .25), borderRadius: 1 }} />}
                  {b.error > 0 && <Box component={motion.div} initial={{ height: 0 }} animate={{ height: `${b.error / max * 100}%` }} sx={{ bgcolor: C.red, borderRadius: "3px 3px 0 0" }} />}
                  {b.other > 0 && <Box component={motion.div} initial={{ height: 0 }} animate={{ height: `${b.other / max * 100}%` }} sx={{ bgcolor: C.amber }} />}
                  {b.ok > 0 && <Box component={motion.div} initial={{ height: 0 }} animate={{ height: `${b.ok / max * 100}%` }} sx={{ bgcolor: C.green, borderRadius: b.error || b.other ? 0 : "3px 3px 0 0" }} />}
                </Box>
              );
            })}
          </Stack>
          <Stack direction="row" sx={{ justifyContent: "space-between", mt: .6 }}>
            {["24h ago", "18h", "12h", "6h", "now"].map(l => <Typography key={l} variant="caption" sx={{ fontFamily: MONO, fontSize: 10.5 }}>{l}</Typography>)}
          </Stack>
        </Box>
      </Box>
    </GlassCard>
  );
}

function AgentRow({ a, i }) {
  const { navigate } = useRoute();
  const l = a.last;
  const health = !a.enabled ? C.dim : a.model_problem || a.fail_streak ? C.red : !l ? C.dim : C.green;
  const cell = { display: { xs: "none", md: "block" } };
  return (
    <Box component={motion.div} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * .03 }}
      role="link" tabIndex={0} onClick={() => navigate(`/agents/${a.name}`)} onKeyDown={e => e.key === "Enter" && navigate(`/agents/${a.name}`)}
      sx={{ display: "grid", gridTemplateColumns: { xs: "1fr auto", md: "minmax(170px,1.3fr) minmax(150px,1.2fr) minmax(170px,1.3fr) 120px 140px 36px" }, gap: 2, alignItems: "center",
        px: 2.2, py: 1.4, borderTop: `1px solid ${C.line}`, cursor: "pointer", opacity: a.enabled ? 1 : .55, "&:hover": { bgcolor: alpha(C.cyan, .035) } }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1.2, minWidth: 0 }}>
        <Dot color={health} pulse={health === C.red} />
        <Box sx={{ minWidth: 0 }}>
          <Typography noWrap sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 13.5 }}>{a.name}</Typography>
          <Typography noWrap variant="caption" component="div">{a.enabled ? `${a.workflow} · ${a.steps} step${a.steps > 1 ? "s" : ""}` : "disabled"}</Typography>
        </Box>
      </Stack>
      <Stack direction="row" sx={{ ...cell, alignItems: "center", gap: .8, minWidth: 0 }}>
        <Stack direction="row" sx={{ alignItems: "center", gap: .8 }}>
          {a.private ? <Computer sx={{ fontSize: 16, color: C.green }} /> : <Cloud sx={{ fontSize: 16, color: C.blue }} />}
          <Typography noWrap sx={{ fontFamily: MONO, fontSize: 12, minWidth: 0 }} title={a.model}>{a.model}</Typography>
        </Stack>
        {a.model_problem && <Typography variant="caption" component="div" sx={{ color: C.red }}>model not allowed</Typography>}
      </Stack>
      <Box sx={{ minWidth: 0, textAlign: { xs: "right", md: "left" } }}>
        {l ? <ButtonBase onClick={e => { e.stopPropagation(); navigate(`/runs/${l.id}`) }} sx={{ gap: .8, borderRadius: 1, maxWidth: "100%", justifyContent: "flex-start" }}>
          <StateIcon status={RUN_STATE[l.status] || l.status} size={16} />
          <Typography noWrap sx={{ fontSize: 12.5 }}>#{l.id} {WORD[l.status] || l.status} {ago(l.started_at)}</Typography>
        </ButtonBase> : <Typography variant="caption">never run</Typography>}
        {a.fail_streak > 1 && <Typography variant="caption" component="div" sx={{ color: C.red }}>{a.fail_streak} failures in a row</Typography>}
      </Box>
      <Box sx={cell}>
        <Typography sx={{ fontFamily: MONO, fontSize: 12.5 }}>{a.d_runs} run{a.d_runs === 1 ? "" : "s"}{a.d_success_rate != null ? ` · ${pct(a.d_success_rate)}` : ""}</Typography>
        <Box sx={{ mt: .5, height: 4, borderRadius: 4, bgcolor: a.d_runs ? alpha(C.red, .5) : alpha(C.dim, .2), overflow: "hidden" }}>
          {a.d_runs > 0 && <Box sx={{ height: "100%", width: `${a.d_success_rate ?? 0}%`, bgcolor: C.green }} />}
        </Box>
      </Box>
      <Box sx={cell}>
        {a.schedule_seconds ? <Stack direction="row" sx={{ alignItems: "center", gap: .6 }}>
          <Schedule sx={{ fontSize: 15, color: C.violet }} />
          <Typography sx={{ fontSize: 12.5 }}>every {dur(a.schedule_seconds)}{a.enabled && a.next_run_at ? <Box component="span" sx={{ color: "text.secondary" }}> · in {until(a.next_run_at)}</Box> : ""}</Typography>
        </Stack> : <Typography variant="caption">manual / API</Typography>}
      </Box>
      <Box sx={cell}>
        <Tooltip title={a.protected ? "Privacy mode and redaction on" : a.private ? "Private provider: data stays on this machine" : "Privacy mode or redaction is off"}>
          {a.protected || a.private ? <Shield sx={{ fontSize: 18, color: C.green }} /> : <GppMaybe sx={{ fontSize: 18, color: C.amber }} />}
        </Tooltip>
      </Box>
    </Box>
  );
}

function RecentRuns({ runs }) {
  const { navigate } = useRoute();
  return (
    <GlassCard sx={{ p: 0 }}>
      <Box sx={{ px: 2.2, pt: 1.8, pb: 1 }}><SectionTitle sx={{ mb: 0 }} right={<Button size="small" onClick={() => navigate("/runs")}>All runs</Button>}>Recent runs</SectionTitle></Box>
      {!runs.length && <Empty title="No runs yet">Open an agent and run its workflow.</Empty>}
      {runs.map(r => (
        <Stack key={r.id} direction="row" role="link" tabIndex={0} onClick={() => navigate(`/runs/${r.id}`)} onKeyDown={e => e.key === "Enter" && navigate(`/runs/${r.id}`)}
          sx={{ alignItems: "center", gap: 1.3, px: 2.2, py: 1.1, borderTop: `1px solid ${C.line}`, cursor: "pointer", "&:hover": { bgcolor: alpha(C.cyan, .035) } }}>
          <StateIcon status={RUN_STATE[r.status] || r.status} size={17} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography noWrap sx={{ fontSize: 13 }}><Box component="span" sx={{ fontFamily: MONO, fontWeight: 700 }}>{r.agent}</Box> <Box component="span" sx={{ color: "text.secondary" }}>#{r.id} · {r.source}</Box></Typography>
            <Typography noWrap variant="caption" component="div" sx={{ color: r.status === "error" ? alpha(C.red, .85) : "text.secondary" }}>{clip(r.error || r.output || r.input || "", 140)}</Typography>
          </Box>
          <Box sx={{ textAlign: "right", flex: "none" }}>
            <Typography variant="caption" component="div">{ago(r.started_at)}</Typography>
            <Typography variant="caption" component="div" sx={{ fontFamily: MONO }}>{r.status === "running" ? "running" : fmtDur((r.latency_ms || 0) / 1000)}</Typography>
          </Box>
        </Stack>
      ))}
    </GlassCard>
  );
}

function Providers({ list, next }) {
  const { navigate } = useRoute();
  return (
    <GlassCard sx={{ p: 0 }}>
      <Box sx={{ px: 2.2, pt: 1.8, pb: 1 }}><SectionTitle sx={{ mb: 0 }} right={<Button size="small" onClick={() => navigate("/settings")}>Settings</Button>}>Model providers</SectionTitle></Box>
      {list.map(p => (
        <Stack key={p.id} direction="row" sx={{ alignItems: "center", gap: 1.3, px: 2.2, py: 1.2, borderTop: `1px solid ${C.line}` }}>
          {p.private ? <Computer sx={{ color: C.green, fontSize: 20 }} /> : <Cloud sx={{ color: C.blue, fontSize: 20 }} />}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography sx={{ fontWeight: 650, fontSize: 13.5 }}>{p.label}</Typography>
            <Typography variant="caption" component="div">{p.up ? `${p.models.length} model${p.models.length === 1 ? "" : "s"}` : clip(p.error || "unreachable", 60)}{p.free_only ? " · free only" : ""}{p.private ? " · private" : ""}</Typography>
          </Box>
          <Dot color={p.up ? C.green : C.red} pulse={p.up} />
        </Stack>
      ))}
      {next.length > 0 && <>
        <Box sx={{ px: 2.2, pt: 1.5, pb: .5, borderTop: `1px solid ${C.line}` }}><Typography variant="overline" color="text.secondary">Next scheduled runs</Typography></Box>
        {next.map(n => (
          <Stack key={n.agent} direction="row" sx={{ alignItems: "center", gap: 1, px: 2.2, py: .8 }}>
            <Schedule sx={{ fontSize: 16, color: C.violet }} />
            <Typography sx={{ fontFamily: MONO, fontSize: 12.5, flex: 1 }}>{n.agent}</Typography>
            <Typography variant="caption">in {until(n.at)}</Typography>
          </Stack>
        ))}
      </>}
    </GlassCard>
  );
}

export default function Overview() {
  const { navigate } = useRoute();
  const edit = useAgentEditor();
  const ov = usePoll("/api/overview", 4000);
  const recent = usePoll("/api/runs?limit=7", 4000);
  const d = ov.data;
  if (!d) return ov.error ? <GlassCard><Empty title="Could not load the overview">{ov.error}</Empty></GlassCard> : <LinearProgress sx={{ mt: 4 }} aria-label="Loading" />;
  const live = d.live_runs;

  return (
    <>
      <Stack direction="row" sx={{ alignItems: "flex-end", gap: 2, mb: 2.5, flexWrap: "wrap" }}>
        <Box sx={{ flex: 1, minWidth: 240 }}>
          <Typography variant="h4" sx={{ fontWeight: 800, letterSpacing: "-.02em" }}>Overview</Typography>
          <Typography color="text.secondary">
            {live ? <Box component="span" sx={{ color: C.cyan }}>{live} run{live > 1 ? "s" : ""} in progress · </Box> : null}
            {d.day.runs} run{d.day.runs === 1 ? "" : "s"} in the last 24 hours across {d.agents.length} agent{d.agents.length === 1 ? "" : "s"}
          </Typography>
        </Box>
        <Button variant="outlined" onClick={() => navigate("/runs")}>All runs</Button>
        <Button variant="contained" startIcon={<Add />} onClick={() => edit(null)}>New agent</Button>
      </Stack>

      <Stack sx={{ gap: 2 }}>
        <Attention items={d.attention} agents={d.agents} providers={d.providers} />
        <Activity day={d.day} prev={d.prev_day} hours={d.hours} />

        <GlassCard sx={{ p: 0 }}>
          <Box sx={{ px: 2.2, pt: 1.8, pb: 1 }}><SectionTitle sx={{ mb: 0 }} right={<Button size="small" onClick={() => navigate("/agents")}>Manage agents</Button>}>Agents</SectionTitle></Box>
          {d.agents.length > 0 && <Box sx={{ display: { xs: "none", md: "grid" }, gridTemplateColumns: "minmax(170px,1.3fr) minmax(150px,1.2fr) minmax(170px,1.3fr) 120px 140px 36px", gap: 2, px: 2.2, pb: .8 }}>
            {["Agent", "Model", "Last run", "24 hours", "Schedule", ""].map(h => <Typography key={h} variant="overline" sx={{ color: "text.secondary", fontSize: 10 }}>{h}</Typography>)}
          </Box>}
          {d.agents.map((a, i) => <AgentRow key={a.name} a={a} i={i} />)}
          {!d.agents.length && <Empty icon={<SmartToy />} title="No agents yet" action={<Button variant="contained" onClick={() => edit(null)}>Create an agent</Button>}>An agent pairs a model with tools, MCP connections, guardrails and a workflow.</Empty>}
        </GlassCard>

        <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", lg: "minmax(0,1.6fr) minmax(0,1fr)" }, alignItems: "start" }}>
          <RecentRuns runs={recent.data || []} />
          <Providers list={d.providers} next={d.next_scheduled} />
        </Box>
      </Stack>
    </>
  );
}
