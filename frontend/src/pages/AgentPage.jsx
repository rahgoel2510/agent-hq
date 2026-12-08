import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Box, Button, Chip, Divider, FormControlLabel, LinearProgress, ListItemText, ListSubheader, Menu, MenuItem, Stack, Switch, TextField, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import PlayArrow from "@mui/icons-material/PlayArrow";
import Edit from "@mui/icons-material/Edit";
import Save from "@mui/icons-material/Save";
import Undo from "@mui/icons-material/Undo";
import Add from "@mui/icons-material/Add";
import LibraryBooks from "@mui/icons-material/LibraryBooks";
import BugReport from "@mui/icons-material/BugReport";
import ArrowBack from "@mui/icons-material/ArrowBack";
import Cloud from "@mui/icons-material/Cloud";
import Computer from "@mui/icons-material/Computer";
import Shield from "@mui/icons-material/Shield";
import { C, MONO } from "../theme";
import { EXP, ago, get, ms, num, post, put } from "../api";
import { useData, useLeaveGuard, usePoll, useRoute, useToast } from "../store";
import { Empty, GlassCard, Kpi, Mono, PageHeader, SectionTitle, StatusChip, useConfirm } from "../components/ui";
import Pipeline from "../components/Pipeline";
import YamlEditor from "../components/YamlEditor";
import { useAgentEditor } from "../components/Layout";
import { toConfig } from "../components/AgentDialog";

const DEFAULT_YAML = `name: Default agent workflow
on: manual
steps:
  - id: agent
    name: Solve the task with tools
    uses: agent
    with:
      prompt: ${EXP("input")}
`;

function uniqueId(yaml, base) {
  let i = 1, id = base;
  while (new RegExp(`id:\\s*${id}\\s*$`, "m").test(yaml)) id = base + ++i;
  return id;
}
function stepSnippet(kind, yaml, tool) {
  const ref = (yaml.match(/^\s*-\s*id:\s*([A-Za-z_][\w-]*)/gm) || []).map(l => l.split(":")[1].trim()).pop();
  const prev = ref ? EXP(`steps.${ref}.output`) : EXP("input");
  if (kind === "agent") { const id = uniqueId(yaml, "agent"); return `  - id: ${id}\n    name: Solve the task with tools\n    uses: agent\n    with:\n      prompt: ${prev}\n` }
  if (kind === "llm") { const id = uniqueId(yaml, "reply"); return `  - id: ${id}\n    name: Write the reply\n    uses: llm\n    with:\n      prompt: |\n        Summarize this for the user:\n        ${prev}\n` }
  if (kind === "fallback") { const id = uniqueId(yaml, "fallback"); return `  - id: ${id}\n    name: Report the failure\n    if: failure()\n    uses: llm\n    with:\n      prompt: Explain in one sentence that the task failed.\n` }
  const id = uniqueId(yaml, tool.name.replace(/[^\w-]/g, "_").replace(/^[^A-Za-z_]/, "_").slice(0, 30));
  const params = tool.params || [];
  const w = params.length ? `    with:\n${params.map((p, i) => `      ${p}: ${i === 0 ? EXP("input") : '""'}`).join("\n")}\n` : "";
  return `  - id: ${id}\n    name: ${tool.description ? tool.description.split(/[.\n]/)[0].slice(0, 60) : tool.name}\n    uses: ${tool.uses}\n${w}`;
}

export default function AgentPage({ name }) {
  const { agents, ready, refresh } = useData();
  const { navigate } = useRoute();
  const edit = useAgentEditor();
  const toast = useToast();
  const confirm = useConfirm();
  const agent = agents.find(a => a.name === name);
  const saved = agent ? (agent.workflow || DEFAULT_YAML) : "";
  const [yaml, setYaml] = useState(null);
  const [val, setVal] = useState({ ok: true, errors: [], steps: [] });
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [input, setInput] = useState("");
  const [debug, setDebug] = useState(false);
  const [running, setRunning] = useState(false);
  const [tplMenu, setTplMenu] = useState(null);
  const [addMenu, setAddMenu] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [tools, setTools] = useState([]);
  const [mcpTools, setMcpTools] = useState({});
  const [sel, setSel] = useState(null);
  const runs = usePoll(`/api/runs?agent=${encodeURIComponent(name)}&limit=12`, 3000);
  const ts = usePoll(`/api/timeseries?minutes=60&agent=${encodeURIComponent(name)}`, 15000);
  const text = yaml ?? saved;
  const dirty = yaml !== null && yaml !== saved;
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  useLeaveGuard(() => !dirtyRef.current || window.confirm("Discard unsaved workflow changes?"));

  useEffect(() => { get("/api/workflow/templates").then(setTemplates).catch(() => {}); get("/api/tools").then(setTools).catch(() => {}) }, []);
  useEffect(() => {
    if (!agent) return;
    agent.mcp_servers.forEach(m => get(`/api/mcp/${encodeURIComponent(m)}/tools`).then(t => setMcpTools(x => ({ ...x, [m]: t }))).catch(e => setMcpTools(x => ({ ...x, [m]: { error: e.message } }))));
  }, [agent?.mcp_servers.join(",")]); // eslint-disable-line

  // live validation, debounced
  useEffect(() => {
    if (!agent) return;
    setChecking(true);
    const t = setTimeout(async () => {
      try { const r = await post("/api/workflow/validate", { yaml: text, provider: agent.provider }); setVal(r.ok ? { ok: true, errors: [], steps: r.steps, name: r.name, on: r.on } : { ok: false, errors: r.errors, steps: [] }) }
      catch (e) { setVal({ ok: false, errors: [{ msg: e.message }], steps: [] }) }
      finally { setChecking(false) }
    }, 350);
    return () => clearTimeout(t);
  }, [text, agent?.provider]); // eslint-disable-line

  const saveWf = async () => {
    if (!dirty) return;
    if (!val.ok) { toast("Fix the workflow errors before saving", "error"); return }
    setSaving(true);
    try { await put(`/api/agents/${name}`, { ...toConfig(agent), workflow: text }); await refresh(); setYaml(null); toast("Workflow saved", "success") }
    catch (e) { toast(e.message, "error") } finally { setSaving(false) }
  };
  const run = async () => {
    if (dirty && !await confirm({ title: "Run the saved workflow?", body: "Your edits aren't saved, so the run uses the last saved workflow. Save first to run your changes.", ok: "Run saved version" })) return;
    if (!input.trim()) { toast("Enter an input for the run", "warning"); return }
    setRunning(true);
    try {
      const r = await post(`/api/agents/${name}/run`, { input, debug, wait: false });
      toast(`Run #${r.id} started`, "success");
      navigate(`/runs/${r.id}`);
    } catch (e) { toast(e.message, "error") } finally { setRunning(false) }
  };
  const insert = snippet => {
    const base = text.endsWith("\n") ? text : text + "\n";
    setYaml(base + snippet); setAddMenu(null);
  };
  const applyTemplate = async t => {
    setTplMenu(null);
    if (text.trim() && text !== t.yaml && !await confirm({ title: `Replace with "${t.name}"?`, body: "The editor content is replaced. Nothing is saved until you press Save.", ok: "Replace" })) return;
    setYaml(t.yaml);
  };

  const graph = useMemo(() => val.ok ? val.steps : (agent?.workflow_summary?.steps || []), [val, agent]);
  if (!ready) return <LinearProgress sx={{ mt: 4 }} />;
  if (!agent) return <GlassCard><Empty title={`Agent "${name}" not found`} action={<Button onClick={() => navigate("/agents")}>Back to agents</Button>}>It may have been deleted.</Empty></GlassCard>;

  const series = ts.data || [];
  const r60 = series.reduce((a, b) => a + b.runs, 0), e60 = series.reduce((a, b) => a + b.errors, 0), t60 = series.reduce((a, b) => a + b.tokens, 0);
  const g = agent.guardrails;
  return (
    <>
      <Button size="small" startIcon={<ArrowBack />} onClick={() => navigate("/agents")} sx={{ mb: 1, color: "text.secondary" }}>Agents</Button>
      <PageHeader title={agent.name}
        sub={<Stack direction="row" component="span" sx={{ gap: 1, alignItems: "center", flexWrap: "wrap" }}>
          {agent.provider === "local" ? <Computer sx={{ fontSize: 16, color: C.green }} /> : <Cloud sx={{ fontSize: 16, color: C.blue }} />}
          <Mono>{agent.model}</Mono>
          <Chip size="small" icon={<Shield sx={{ fontSize: 13 }} />} variant="outlined" label={[g.privacy_mode && "privacy", g.redact && "redact", g.block_secrets && "block secrets", agent.provider === "openrouter" && g.deny_data_collection && "no data collection", agent.provider === "openrouter" && g.zdr && "ZDR"].filter(Boolean).join(" · ") || "guardrails off"} sx={{ color: g.privacy_mode && g.redact ? C.green : C.amber }} />
          {!agent.enabled && <Chip size="small" label="disabled" color="warning" variant="outlined" />}
        </Stack>}
        actions={<Button variant="outlined" startIcon={<Edit />} onClick={() => edit(agent)}>Configure</Button>} />

      <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" }, mb: 2 }}>
        <Kpi label="Runs · 60 min" value={r60} spark={series.map(b => b.runs)} />
        <Kpi label="Errors · 60 min" value={e60} spark={series.map(b => b.errors)} color={e60 ? C.red : C.green} />
        <Kpi label="Tokens · 60 min" value={t60} format={v => num(v)} spark={series.map(b => b.tokens)} color={C.magenta} />
      </Box>

      <GlassCard accent={C.cyan} sx={{ mb: 2 }}>
        <SectionTitle right={<Stack direction="row" sx={{ gap: 1, alignItems: "center" }}>
          {checking ? <Typography variant="caption">checking…</Typography> : val.ok ? <Chip size="small" color="success" variant="outlined" label={`valid · ${val.steps.length} steps`} /> : <Chip size="small" color="error" variant="outlined" label={`${val.errors.length} error${val.errors.length > 1 ? "s" : ""}`} />}
        </Stack>}>Workflow graph {val.name ? `· ${val.name}` : ""}</SectionTitle>
        <Pipeline steps={graph} name={val.ok ? val.name : agent.workflow_summary?.name} on={val.ok ? val.on : agent.workflow_summary?.on}
          selected={sel} onSelect={id => setSel(id === sel ? null : id)} />
        {sel && (() => { const s = graph.find(x => x.id === sel); return s && <Box sx={{ mt: 1, p: 1.5, borderRadius: 2.5, bgcolor: alpha(C.cyan, .05), border: `1px solid ${C.line}` }}>
          <Typography sx={{ fontWeight: 700 }}>{s.name}</Typography>
          <Mono sx={{ color: "text.secondary" }}>id: {s.id} · uses: {s.uses}{s.if ? ` · if: ${s.if}` : ""}{s.continue_on_error ? " · continue-on-error" : ""}</Mono>
        </Box> })()}
      </GlassCard>

      <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", lg: "minmax(0,1.4fr) minmax(0,1fr)" }, alignItems: "start" }}>
        <GlassCard>
          <SectionTitle right={<Stack direction="row" sx={{ gap: 1 }}>
            <Button size="small" startIcon={<LibraryBooks />} onClick={e => setTplMenu(e.currentTarget)}>Templates</Button>
            <Button size="small" startIcon={<Add />} onClick={e => setAddMenu(e.currentTarget)}>Add step</Button>
          </Stack>}>Workflow YAML</SectionTitle>
          <Menu anchorEl={tplMenu} open={!!tplMenu} onClose={() => setTplMenu(null)}>
            {templates.map(t => <MenuItem key={t.id} onClick={() => applyTemplate(t)}><ListItemText primary={t.name} secondary={t.description} /></MenuItem>)}
          </Menu>
          <Menu anchorEl={addMenu} open={!!addMenu} onClose={() => setAddMenu(null)} slotProps={{ paper: { sx: { maxHeight: 460 } } }}>
            <ListSubheader>Model steps</ListSubheader>
            <MenuItem onClick={() => insert(stepSnippet("agent", text))}><ListItemText primary="agent" secondary="tool-calling loop with the agent's tools and MCP" /></MenuItem>
            <MenuItem onClick={() => insert(stepSnippet("llm", text))}><ListItemText primary="llm" secondary="one model call, no tools" /></MenuItem>
            <MenuItem onClick={() => insert(stepSnippet("fallback", text))}><ListItemText primary="failure handler" secondary="llm step with if: failure()" /></MenuItem>
            <ListSubheader>Built-in tools</ListSubheader>
            {tools.map(t => <MenuItem key={t.name} onClick={() => insert(stepSnippet("tool", text, { ...t, uses: `tool/${t.name}` }))}><ListItemText primary={`tool/${t.name}`} secondary={t.description} /></MenuItem>)}
            {agent.mcp_servers.map(m => [
              <ListSubheader key={m}>MCP · {m}</ListSubheader>,
              ...(mcpTools[m]?.error ? [<MenuItem key={m + "e"} disabled><ListItemText primary="unreachable" secondary={mcpTools[m].error.slice(0, 80)} /></MenuItem>]
                : (Array.isArray(mcpTools[m]) ? mcpTools[m] : []).map(t => <MenuItem key={m + t.name} onClick={() => insert(stepSnippet("tool", text, { ...t, uses: `mcp/${m}/${t.name}` }))}><ListItemText primary={t.name} secondary={(t.description || "").slice(0, 90)} /></MenuItem>)),
            ])}
            {!agent.mcp_servers.length && <MenuItem disabled><ListItemText primary="No MCP connections on this agent" secondary="Add them under Configure → Instructions & tools" /></MenuItem>}
          </Menu>
          <YamlEditor value={text} onChange={setYaml} errors={val.errors} onSave={saveWf} />
          {!val.ok && <Stack sx={{ gap: .8, mt: 1.5 }}>
            {val.errors.map((e, i) => <Alert key={i} severity="error" variant="outlined" sx={{ py: 0 }}>{e.line ? <b>Line {e.line}: </b> : null}{e.msg}</Alert>)}
          </Stack>}
          <Stack direction="row" sx={{ gap: 1, alignItems: "center", mt: 1.5 }}>
            <Typography variant="caption" sx={{ flex: 1 }}>
              Expressions: <Mono>{EXP("input")}</Mono> <Mono>{EXP("steps.<id>.output")}</Mono> <Mono>{EXP("steps.<id>.status")}</Mono> · if: success() | failure() | always() · Ctrl+S saves
            </Typography>
            <Button startIcon={<Undo />} disabled={!dirty || saving} onClick={() => setYaml(null)}>Revert</Button>
            <Button variant="contained" startIcon={<Save />} disabled={!dirty || saving || !val.ok} onClick={saveWf}>{saving ? "Saving…" : "Save"}</Button>
          </Stack>
        </GlassCard>

        <Stack sx={{ gap: 2, minWidth: 0 }}>
          <GlassCard accent={C.green}>
            <SectionTitle>Run workflow</SectionTitle>
            <TextField multiline minRows={3} maxRows={10} placeholder={agent.workflow_summary?.steps?.[0]?.uses?.startsWith("mcp/deepwiki") ? "owner/repo, e.g. facebook/react" : "What should the agent do?"} value={input} onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) run() }} slotProps={{ htmlInput: { maxLength: 8000, "aria-label": "Run input" } }} />
            <Stack direction="row" sx={{ alignItems: "center", gap: 1, mt: 1.5 }}>
              <FormControlLabel control={<Switch checked={debug} onChange={e => setDebug(e.target.checked)} />} label={<Stack direction="row" sx={{ alignItems: "center", gap: .5 }}><BugReport sx={{ fontSize: 16 }} /><Typography variant="body2">Debug logging</Typography></Stack>} />
              <Box sx={{ flex: 1 }} />
              <Button variant="contained" startIcon={<PlayArrow />} onClick={run} disabled={running || !agent.enabled}>{running ? "Starting…" : "Run"}</Button>
            </Stack>
            {!agent.enabled && <Typography variant="caption" color="warning.main">This agent is disabled. Enable it under Configure.</Typography>}
            <Typography variant="caption" component="div" sx={{ mt: 1 }}>Ctrl+Enter runs. Inputs pass through the agent's guardrails before any step sees them.</Typography>
          </GlassCard>

          <GlassCard sx={{ p: 0 }}>
            <Box sx={{ p: 2, pb: 1 }}><SectionTitle sx={{ mb: 0 }} right={<Button size="small" onClick={() => navigate("/runs")}>All runs</Button>}>Recent runs</SectionTitle></Box>
            <Divider />
            {(runs.data || []).length === 0 && <Empty title="No runs yet">Run the workflow to see its steps and logs here.</Empty>}
            {(runs.data || []).map(r => (
              <Stack key={r.id} direction="row" onClick={() => navigate(`/runs/${r.id}`)} role="link" tabIndex={0} onKeyDown={e => e.key === "Enter" && navigate(`/runs/${r.id}`)}
                sx={{ alignItems: "center", gap: 1.2, px: 2, py: 1.1, cursor: "pointer", borderBottom: `1px solid ${C.line}`, "&:hover": { bgcolor: alpha(C.cyan, .04) }, "&:last-child": { borderBottom: 0 } }}>
                <Mono sx={{ color: "text.secondary", minWidth: 40 }}>#{r.id}</Mono>
                <StatusChip status={r.status} />
                <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.input}</Typography>
                <Mono sx={{ color: "text.secondary" }}>{r.status === "running" ? "…" : ms(r.latency_ms)}</Mono>
                <Typography variant="caption" sx={{ minWidth: 52, textAlign: "right" }}>{ago(r.started_at)}</Typography>
              </Stack>
            ))}
          </GlassCard>
        </Stack>
      </Box>
    </>
  );
}
