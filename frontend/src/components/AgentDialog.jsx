import { useEffect, useState } from "react";
import { Alert, Autocomplete, Box, Button, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, MenuItem, Slider, Stack, Switch, Tab, Tabs, TextField, Typography } from "@mui/material";
import Close from "@mui/icons-material/Close";
import Computer from "@mui/icons-material/Computer";
import Shield from "@mui/icons-material/Shield";
import { C, MONO } from "../theme";
import { get, put } from "../api";
import { useData, useRoute, useToast } from "../store";
import PiiPanel from "./PiiPanel";
import ModelPicker from "./ModelPicker";
import AgentWizard from "./AgentWizard";
import { Field, GUARDS, ProviderPicker, toConfig } from "./agentForm";

export { DEFAULTS, toConfig } from "./agentForm";

export default function AgentDialog({ agent, onClose }) {
  return agent ? <AgentEditor agent={agent} onClose={onClose} /> : <AgentWizard onClose={onClose} />;
}

function AgentEditor({ agent, onClose }) {
  const isNew = !agent;
  const { refresh, agents } = useData();
  const { navigate } = useRoute();
  const toast = useToast();
  const [tab, setTab] = useState(0);
  const [name, setName] = useState(agent?.name || "");
  const [cfg, setCfg] = useState(() => toConfig(agent || {}));
  const [provs, setProvs] = useState([]);
  const [tools, setTools] = useState([]);
  const [mcp, setMcp] = useState([]);
  const [prompt, setPrompt] = useState("");
  const [showPrompt, setShowPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const set = (k, v) => setCfg(c => ({ ...c, [k]: v }));
  const setG = (k, v) => setCfg(c => ({ ...c, guardrails: { ...c.guardrails, [k]: v } }));

  useEffect(() => {
    get("/api/providers").then(p => {
      setProvs(p);
      if (isNew) setCfg(c => {
        if (c.model) return c;
        const pr = p.find(x => x.id === c.provider);
        return { ...c, model: pr?.id === "openrouter" ? "openrouter/free" : pr?.models?.[0] || "" };
      });
    }).catch(e => setErr(e.message));
    get("/api/tools").then(setTools).catch(() => {});
    get("/api/mcp").then(setMcp).catch(() => {});
    get("/api/privacy/prompt").then(r => setPrompt(r.prompt)).catch(() => {});
  }, [isNew]);

  const pickProvider = pid => {
    const p = provs.find(x => x.id === pid);
    setCfg(c => ({ ...c, provider: pid, model: pid === "openrouter" ? "openrouter/free" : p?.models?.[0] || "" }));
  };

  const nameErr = isNew && name && !/^[a-z0-9_-]{1,40}$/.test(name) ? "Use a-z, 0-9, _ or -, up to 40 characters" : isNew && agents.some(a => a.name === name) ? "An agent with this name exists" : "";
  const save = async () => {
    setErr("");
    if (!name || nameErr) { setTab(0); setErr(nameErr || "Name is required"); return }
    if (!cfg.model) { setTab(1); setErr("Pick a model"); return }
    if (cfg.schedule_seconds > 0 && cfg.schedule_seconds < 30) { setTab(5); setErr("A schedule must be at least 30 seconds"); return }
    setBusy(true);
    try {
      await put(`/api/agents/${encodeURIComponent(name)}`, cfg);
      toast(`Agent ${name} saved`, "success");
      await refresh();
      onClose();
      if (isNew) navigate(`/agents/${name}`);
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  };

  const cloud = cfg.provider === "openrouter";
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="md" fullWidth slotProps={{ paper: { sx: { minHeight: { md: 620 } } } }}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1.5, pb: 1 }}>
        <Box sx={{ flex: 1 }}>{isNew ? "New agent" : <>Configure <Box component="span" sx={{ fontFamily: MONO, color: C.cyan }}>{agent.name}</Box></>}</Box>
        <IconButton aria-label="Close" onClick={onClose} disabled={busy}><Close /></IconButton>
      </DialogTitle>
      <Tabs value={tab} onChange={(_, v) => setTab(v)} variant="scrollable" sx={{ px: 2, borderBottom: `1px solid ${C.line}` }}>
        {["General", "Model", "Guardrails", "Instructions & tools", "Limits", "Schedule"].map(l => <Tab key={l} label={l} />)}
      </Tabs>
      <DialogContent sx={{ pt: "20px !important" }}>
        {err && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setErr("")}>{err}</Alert>}

        {tab === 0 && <Stack sx={{ gap: 2.5 }}>
          <Field label="Name" help={isNew ? "Lowercase id used in URLs, the CLI and metrics. It can't be changed later." : "The name can't be changed. Export and import the config to copy an agent."}>
            <TextField value={name} disabled={!isNew} autoFocus={isNew} onChange={e => setName(e.target.value.toLowerCase())} error={!!nameErr} helperText={nameErr} placeholder="research-bot" slotProps={{ htmlInput: { "aria-label": "Agent name" } }} />
          </Field>
          <Field label="Tags" help="Up to 8 labels for grouping and filtering.">
            <Autocomplete multiple freeSolo options={[]} value={cfg.tags} onChange={(_, v) => set("tags", v.map(t => t.trim()).filter(Boolean).slice(0, 8))}
              renderInput={p => <TextField {...p} placeholder="type and press Enter" />} />
          </Field>
          <FormControlLabel control={<Switch checked={cfg.enabled} onChange={e => set("enabled", e.target.checked)} />} label="Enabled (disabled agents refuse runs and skip their schedule)" />
        </Stack>}

        {tab === 1 && <Stack sx={{ gap: 2.5 }}>
          <Field label="Model provider" help="Each agent picks where its prompts are processed.">
            <ProviderPicker provs={provs} value={cfg.provider} onPick={pickProvider} />
          </Field>
          <Field label="Model">
            <ModelPicker provider={cfg.provider} value={cfg.model} onChange={v => set("model", v)} />
          </Field>
          <Field label={`Temperature · ${cfg.temperature}`} help="Lower is more focused and repeatable, higher is more varied.">
            <Slider value={cfg.temperature} min={0} max={2} step={0.05} onChange={(_, v) => set("temperature", v)} aria-label="Temperature" sx={{ maxWidth: 420 }} />
          </Field>
          <Alert severity="info" variant="outlined" icon={<Computer />}>
            Agents use hosted models; they are not fine-tuned per agent. For an agent whose data must stay private, choose the Local provider: the model runs on this machine and nothing is sent out.
          </Alert>
        </Stack>}

        {tab === 2 && <Stack sx={{ gap: 1.5 }}>
          <Alert severity={cfg.guardrails.privacy_mode && cfg.guardrails.redact ? "success" : "warning"} variant="outlined" icon={<Shield />}>
            {cfg.guardrails.privacy_mode && cfg.guardrails.redact ? "Data privacy is on for this agent." : "Some privacy protections are off for this agent."}
            {cloud ? " Free cloud providers may still log prompts; use Local for confidential data." : " Local provider: prompts stay on this machine."}
          </Alert>
          {GUARDS.map(gd => {
            const off = (gd.cloud && !cloud) || (gd.needs && !cfg.guardrails[gd.needs]);
            return (
              <Box key={gd.k} sx={{ p: 1.6, borderRadius: 3, border: `1px solid ${C.line}`, opacity: off ? .5 : 1 }}>
                <FormControlLabel sx={{ m: 0, width: "100%", justifyContent: "space-between" }} labelPlacement="start" disabled={off}
                  control={<Switch checked={!!cfg.guardrails[gd.k]} onChange={e => setG(gd.k, e.target.checked)} />}
                  label={<Box sx={{ pr: 2 }}><Typography sx={{ fontWeight: 650 }}>{gd.label}{gd.cloud && !cloud ? " (cloud only)" : ""}</Typography><Typography variant="caption">{gd.help}</Typography></Box>} />
              </Box>
            );
          })}
          <PiiPanel g={cfg.guardrails} setG={setG} />
          <Box>
            <Button size="small" onClick={() => setShowPrompt(s => !s)}>{showPrompt ? "Hide" : "View"} the privacy rule set</Button>
            <Collapse in={showPrompt}>
              <Box component="pre" sx={{ mt: 1, p: 2, maxHeight: 280, overflow: "auto", borderRadius: 3, bgcolor: "rgba(2,4,12,.7)", border: `1px solid ${C.line}`, fontFamily: MONO, fontSize: 11.5, whiteSpace: "pre-wrap", color: C.dim }}>{prompt || "Loading…"}</Box>
            </Collapse>
          </Box>
        </Stack>}

        {tab === 3 && <Stack sx={{ gap: 2.5 }}>
          <Field label="System prompt" help="Used by agent and llm steps. The privacy rule set is added in front of it when privacy mode is on.">
            <TextField multiline minRows={6} maxRows={14} value={cfg.system_prompt} onChange={e => set("system_prompt", e.target.value)} slotProps={{ htmlInput: { maxLength: 8000, "aria-label": "System prompt", style: { fontFamily: MONO, fontSize: 12.5 } } }} />
          </Field>
          <Field label="Built-in tools" help="Tools the agent step may call.">
            <Stack direction="row" sx={{ flexWrap: "wrap", gap: 1 }}>
              {tools.map(t => {
                const on = cfg.tools.includes(t.name);
                return <Chip key={t.name} label={t.name} title={t.description} clickable color={on ? "primary" : "default"} variant={on ? "filled" : "outlined"}
                  onClick={() => set("tools", on ? cfg.tools.filter(x => x !== t.name) : [...cfg.tools, t.name])} aria-pressed={on} />;
              })}
            </Stack>
          </Field>
          <Field label="MCP connections" help={mcp.length ? "The agent step may call every tool on the selected servers. Add servers in Settings." : "No MCP connections yet. Add one in Settings."}>
            <Stack direction="row" sx={{ flexWrap: "wrap", gap: 1 }}>
              {mcp.map(m => {
                const on = cfg.mcp_servers.includes(m.name);
                return <Chip key={m.name} label={m.name} clickable color={on ? "secondary" : "default"} variant={on ? "filled" : "outlined"} disabled={!m.enabled && !on}
                  onClick={() => set("mcp_servers", on ? cfg.mcp_servers.filter(x => x !== m.name) : [...cfg.mcp_servers, m.name])} aria-pressed={on} />;
              })}
              {cfg.mcp_servers.filter(n => !mcp.some(m => m.name === n)).map(n => <Chip key={n} label={`${n} (missing)`} color="error" onDelete={() => set("mcp_servers", cfg.mcp_servers.filter(x => x !== n))} />)}
            </Stack>
          </Field>
        </Stack>}

        {tab === 4 && <Box sx={{ display: "grid", gridTemplateColumns: { sm: "1fr 1fr" }, gap: 2.5 }}>
          {[
            ["max_steps", "Max tool-loop turns", 1, 20, "LLM turns an agent step may take."],
            ["max_tokens", "Max completion tokens", 0, 64000, "0 lets the model decide."],
            ["timeout_s", "Timeout (seconds)", 5, 900, "Per model request."],
            ["retries", "Retries", 0, 5, "On timeouts, 429 and 5xx."],
            ["rpm_limit", "Runs per minute", 0, 100000, "0 is unlimited."],
            ["daily_token_budget", "Daily token budget", 0, 1e9, "0 is unlimited. Runs stop when it is used up."],
          ].map(([k, l, min, max, h]) => (
            <Field key={k} label={l} help={h}>
              <TextField type="number" value={cfg[k]} onChange={e => set(k, Math.max(min, Math.min(max, parseInt(e.target.value || "0", 10) || 0)))} slotProps={{ htmlInput: { min, max, "aria-label": l } }} />
            </Field>
          ))}
        </Box>}

        {tab === 5 && <Stack sx={{ gap: 2.5 }}>
          <Field label="Run every (seconds)" help="0 turns the schedule off. At least 30 seconds. Each scheduled run uses free-tier quota.">
            <TextField type="number" value={cfg.schedule_seconds} onChange={e => set("schedule_seconds", Math.max(0, Math.min(86400, parseInt(e.target.value || "0", 10) || 0)))} slotProps={{ htmlInput: { min: 0, max: 86400, "aria-label": "Schedule seconds" } }} sx={{ maxWidth: 240 }} />
          </Field>
          <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
            {[[0, "Off"], [300, "5 min"], [900, "15 min"], [3600, "1 hour"], [86400, "1 day"]].map(([v, l]) => <Chip key={v} label={l} clickable variant={cfg.schedule_seconds === v ? "filled" : "outlined"} color={cfg.schedule_seconds === v ? "primary" : "default"} onClick={() => set("schedule_seconds", v)} />)}
          </Stack>
          <Field label="Scheduled input" help="The input given to scheduled runs.">
            <TextField multiline minRows={3} value={cfg.schedule_input} onChange={e => set("schedule_input", e.target.value)} disabled={!cfg.schedule_seconds} slotProps={{ htmlInput: { maxLength: 8000, "aria-label": "Scheduled input" } }} />
          </Field>
        </Stack>}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Typography variant="caption" sx={{ flex: 1 }}>{isNew ? "The workflow starts as one agent step; edit it on the agent's page." : "The workflow is edited on the agent's page."}</Typography>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={busy}>{busy ? "Saving…" : isNew ? "Create agent" : "Save"}</Button>
      </DialogActions>
    </Dialog>
  );
}
