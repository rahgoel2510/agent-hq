import { useEffect, useRef, useState } from "react";
import { Alert, Box, Button, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, InputAdornment, Stack, Switch, TextField, Tooltip, Typography } from "@mui/material";
import Cloud from "@mui/icons-material/Cloud";
import Computer from "@mui/icons-material/Computer";
import Key from "@mui/icons-material/Key";
import Visibility from "@mui/icons-material/Visibility";
import VisibilityOff from "@mui/icons-material/VisibilityOff";
import Add from "@mui/icons-material/Add";
import Delete from "@mui/icons-material/Delete";
import Edit from "@mui/icons-material/Edit";
import Cable from "@mui/icons-material/Cable";
import NetworkCheck from "@mui/icons-material/NetworkCheck";
import Upload from "@mui/icons-material/Upload";
import Download from "@mui/icons-material/Download";
import Close from "@mui/icons-material/Close";
import { C, MONO } from "../theme";
import { ago, bytes, del, download, dur, get, post, put } from "../api";
import { useData, usePoll, useToast } from "../store";
import { Dot, Empty, GlassCard, Grid, Mono, PageHeader, SectionTitle, useConfirm } from "../components/ui";

function ProviderSettings({ p, onSaved }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [base, setBase] = useState(p.base_url);
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showModels, setShowModels] = useState(false);
  useEffect(() => setBase(p.base_url), [p.base_url]);
  const save = async body => {
    setBusy(true);
    try { const r = await put(`/api/providers/${p.id}`, body); setKey(""); onSaved(r); toast(r.up ? `${r.label}: connected, ${r.models.length} models` : `${r.label}: saved, but not reachable: ${r.error || "down"}`, r.up ? "success" : "warning") }
    catch (e) { toast(e.message, "error") } finally { setBusy(false) }
  };
  const clear = async () => { if (await confirm({ title: "Remove the OpenRouter API key?", body: "Agents on OpenRouter stop working until a new key is saved.", ok: "Remove key", danger: true })) save({ clear_key: true }) };
  return (
    <GlassCard accent={p.up ? C.green : C.red}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1.2, mb: 2 }}>
        {p.private ? <Computer sx={{ color: C.green }} /> : <Cloud sx={{ color: C.blue }} />}
        <Typography variant="h6" sx={{ flex: 1 }}>{p.label}</Typography>
        <Chip size="small" variant="outlined" icon={<Box sx={{ ml: "8px !important", display: "flex" }}><Dot color={p.up ? C.green : C.red} pulse={p.up} /></Box>} label={p.up ? `${p.models.length} models` : "unreachable"} />
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {p.private ? "Runs models on this machine (Ollama or any OpenAI-compatible server). Prompts never leave your computer. From inside Docker, use host.docker.internal for the host."
          : "Hosted models through OpenRouter. Only zero-price models may run" + (p.free_only ? " (free-only guard is on)." : ".") + " Get a key at openrouter.ai/keys."}
      </Typography>
      <Stack sx={{ gap: 2 }}>
        <TextField label="Base URL" value={base} onChange={e => setBase(e.target.value)} slotProps={{ htmlInput: { style: { fontFamily: MONO, fontSize: 12.5 } } }} />
        {p.needs_key && <Box>
          <TextField label={p.key_set ? `API key · saved (${p.key_masked})` : "API key · not set"} placeholder={p.key_set ? "Enter a new key to replace the saved one" : "sk-or-v1-…"} value={key} onChange={e => setKey(e.target.value)} type={show ? "text" : "password"} autoComplete="off"
            slotProps={{ input: { startAdornment: <InputAdornment position="start"><Key fontSize="small" /></InputAdornment>, endAdornment: <InputAdornment position="end"><IconButton size="small" aria-label={show ? "Hide key" : "Show key"} onClick={() => setShow(s => !s)}>{show ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}</IconButton></InputAdornment> }, htmlInput: { style: { fontFamily: MONO, fontSize: 12.5 } } }} />
          <Typography variant="caption">Write-only: the saved key is never sent back to the browser, only its last characters.</Typography>
        </Box>}
        {!p.up && p.error && <Alert severity="warning" variant="outlined">{p.error}</Alert>}
        <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
          <Button variant="contained" disabled={busy} onClick={() => save({ base_url: base, ...(key.trim() && { api_key: key.trim() }) })}>{busy ? "Saving…" : "Save & test"}</Button>
          <Button variant="outlined" startIcon={<NetworkCheck />} disabled={busy} onClick={() => save({})}>Test connection</Button>
          {p.needs_key && p.key_set && <Button color="error" disabled={busy} onClick={clear}>Remove key</Button>}
          <Box sx={{ flex: 1 }} />
          {p.models.length > 0 && <Button size="small" onClick={() => setShowModels(s => !s)}>{showModels ? "Hide" : "Show"} models</Button>}
        </Stack>
        <Collapse in={showModels}>
          <Stack direction="row" sx={{ gap: .8, flexWrap: "wrap", maxHeight: 200, overflow: "auto" }}>{p.models.map(m => <Chip key={m} size="small" label={m} variant="outlined" />)}</Stack>
        </Collapse>
      </Stack>
    </GlassCard>
  );
}

function McpDialog({ conn, onClose, onSaved }) {
  const [name, setName] = useState(conn?.name || "");
  const [url, setUrl] = useState(conn?.url || "");
  const [enabled, setEnabled] = useState(conn ? !!conn.enabled : true);
  const [replace, setReplace] = useState(!conn);
  const [hdrs, setHdrs] = useState([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setErr(""); setBusy(true);
    const headers = replace ? Object.fromEntries(hdrs.filter(h => h.k.trim()).map(h => [h.k.trim(), h.v])) : null;
    try { await put(`/api/mcp/${encodeURIComponent(name.trim())}`, { url: url.trim(), headers, enabled }); onSaved(name.trim()); onClose() }
    catch (e) { setErr(e.message) } finally { setBusy(false) }
  };
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{conn ? `Edit ${conn.name}` : "New MCP connection"}</DialogTitle>
      <DialogContent>
        {err && <Alert severity="error" sx={{ mb: 2 }}>{err}</Alert>}
        <Stack sx={{ gap: 2, pt: 1 }}>
          <TextField label="Name" value={name} disabled={!!conn} onChange={e => setName(e.target.value.toLowerCase())} helperText="Used in workflows as mcp/<name>/<tool>. a-z, 0-9, _ or -" autoFocus={!conn} />
          <TextField label="Server URL" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://mcp.deepwiki.com/mcp" helperText="Streamable HTTP endpoint" slotProps={{ htmlInput: { style: { fontFamily: MONO, fontSize: 12.5 } } }} />
          <FormControlLabel control={<Switch checked={enabled} onChange={e => setEnabled(e.target.checked)} />} label="Enabled" />
          {conn && <FormControlLabel control={<Switch checked={replace} onChange={e => setReplace(e.target.checked)} />}
            label={<Typography variant="body2">Replace headers {conn.header_names?.length ? <Typography component="span" variant="caption">(saved: {conn.header_names.join(", ")})</Typography> : <Typography component="span" variant="caption">(none saved)</Typography>}</Typography>} />}
          {replace && <Box>
            <Typography variant="overline" color="text.secondary">Headers (e.g. Authorization)</Typography>
            {hdrs.map((h, i) => (
              <Stack key={i} direction="row" sx={{ gap: 1, mb: 1 }}>
                <TextField placeholder="Header" value={h.k} onChange={e => setHdrs(x => x.map((y, j) => j === i ? { ...y, k: e.target.value } : y))} sx={{ flex: 1 }} />
                <TextField placeholder="Value" type="password" autoComplete="off" value={h.v} onChange={e => setHdrs(x => x.map((y, j) => j === i ? { ...y, v: e.target.value } : y))} sx={{ flex: 2 }} />
                <IconButton aria-label="Remove header" onClick={() => setHdrs(x => x.filter((_, j) => j !== i))}><Close fontSize="small" /></IconButton>
              </Stack>
            ))}
            <Button size="small" startIcon={<Add />} onClick={() => setHdrs(x => [...x, { k: "", v: "" }])}>Add header</Button>
            <Typography variant="caption" component="div">Header values are stored on the server and never shown again.</Typography>
          </Box>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={busy || !name.trim() || !url.trim()}>{busy ? "Saving…" : "Save"}</Button>
      </DialogActions>
    </Dialog>
  );
}

function McpCard({ m, onChanged, onEdit }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [test, setTest] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { const r = await post(`/api/mcp/${encodeURIComponent(m.name)}/test`); setTest(r); toast(r.ok ? `${m.name}: ${r.tools.length} tools in ${r.ms}ms` : `${m.name}: ${r.error}`, r.ok ? "success" : "error"); onChanged() }
    catch (e) { toast(e.message, "error") } finally { setBusy(false) }
  };
  const toggle = async () => { try { await put(`/api/mcp/${encodeURIComponent(m.name)}`, { url: m.url, headers: null, enabled: !m.enabled }); onChanged() } catch (e) { toast(e.message, "error") } };
  const remove = async () => {
    if (!await confirm({ title: `Delete ${m.name}?`, body: "Agents and workflow steps that use this connection will fail validation until it is added again.", ok: "Delete", danger: true })) return;
    try { await del(`/api/mcp/${encodeURIComponent(m.name)}`); onChanged(); toast(`${m.name} deleted`, "success") } catch (e) { toast(e.message, "error") }
  };
  const tools = test?.tools || null;
  const col = m.ok === true ? C.green : m.ok === false ? C.red : C.dim;
  return (
    <GlassCard accent={m.enabled ? col : C.dim}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
        <Cable sx={{ color: C.violet }} />
        <Mono sx={{ fontWeight: 700, fontSize: 14, flex: 1 }}>{m.name}</Mono>
        <Switch size="small" checked={!!m.enabled} onChange={toggle} slotProps={{ input: { "aria-label": `Enable ${m.name}` } }} />
        <Tooltip title="Edit"><IconButton size="small" aria-label={`Edit ${m.name}`} onClick={onEdit}><Edit fontSize="small" /></IconButton></Tooltip>
        <Tooltip title="Delete"><IconButton size="small" aria-label={`Delete ${m.name}`} onClick={remove}><Delete fontSize="small" /></IconButton></Tooltip>
      </Stack>
      <Mono sx={{ display: "block", mt: 1, color: "text.secondary", fontSize: 11, wordBreak: "break-all" }}>{m.url}</Mono>
      <Stack direction="row" sx={{ gap: .8, alignItems: "center", mt: 1.2, flexWrap: "wrap" }}>
        <Chip size="small" variant="outlined" icon={<Box sx={{ ml: "8px !important", display: "flex" }}><Dot color={col} /></Box>} label={m.ok === true ? `${m.tools ?? 0} tools` : m.ok === false ? "error" : "not checked"} />
        {m.header_names?.length > 0 && <Chip size="small" variant="outlined" label={`headers: ${m.header_names.join(", ")}`} />}
        {m.server?.name && <Chip size="small" variant="outlined" label={`${m.server.name}${m.server.version ? " " + m.server.version : ""}`} />}
        <Box sx={{ flex: 1 }} />
        <Typography variant="caption">{m.checked_at ? `checked ${ago(m.checked_at)}` : ""}</Typography>
      </Stack>
      {m.ok === false && m.error && <Typography variant="caption" component="div" sx={{ mt: 1, color: C.red }}>{m.error}</Typography>}
      <Stack direction="row" sx={{ gap: 1, mt: 1.5 }}>
        <Button size="small" variant="outlined" startIcon={<NetworkCheck />} onClick={run} disabled={busy}>{busy ? "Testing…" : "Test & list tools"}</Button>
      </Stack>
      <Collapse in={!!tools}>
        <Box sx={{ mt: 1.5, maxHeight: 220, overflow: "auto" }}>
          {(tools || []).map(t => (
            <Box key={t.name} sx={{ py: .6, borderTop: `1px solid ${C.line}` }}>
              <Mono sx={{ color: C.cyan }}>mcp/{m.name}/{t.name}</Mono>
              {t.params?.length > 0 && <Mono sx={{ color: "text.secondary", fontSize: 11 }}> ({t.params.join(", ")})</Mono>}
              <Typography variant="caption" component="div">{t.description}</Typography>
            </Box>
          ))}
        </Box>
      </Collapse>
    </GlassCard>
  );
}

export default function Settings() {
  const { sys, refresh } = useData();
  const toast = useToast();
  const provs = usePoll("/api/providers", 0);
  const mcp = usePoll("/api/mcp", 15000);
  const st = usePoll("/api/settings", 0);
  const [hook, setHook] = useState("");
  const [ret, setRet] = useState("");
  const [mcpEdit, setMcpEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const file = useRef(null);
  useEffect(() => { if (st.data) setRet(String(st.data.retention_days)) }, [st.data]);

  const saveSettings = async body => {
    setBusy(true);
    try { const r = await put("/api/settings", body); st.setData(r); setHook(""); toast("Settings saved", "success") } catch (e) { toast(e.message, "error") } finally { setBusy(false) }
  };
  const testHook = async () => {
    try { const r = await post("/api/alerts/test"); toast(r?.ok === false || r?.sent === false ? `Webhook test failed: ${r.error || "not sent"}` : "Test notification sent", r?.ok === false || r?.sent === false ? "error" : "success") } catch (e) { toast(e.message, "error") }
  };
  const importCfg = async e => {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    try {
      const body = JSON.parse(await f.text());
      const r = await post("/api/import/config", { agents: body.agents || {}, rules: body.rules || [] });
      toast(`Imported ${r.agents} agents and ${r.rules} rules`, "success"); refresh();
    } catch (err) { toast(`Import failed: ${err.message}`, "error") }
  };

  return (
    <>
      <PageHeader title="Settings" sub="Model providers and keys, MCP connections, notifications and backups." />

      <SectionTitle>Model providers</SectionTitle>
      <Grid min={420} sx={{ mb: 3 }}>
        {(provs.data || []).map(p => <ProviderSettings key={p.id} p={p} onSaved={r => { provs.setData((provs.data || []).map(x => x.id === r.id ? r : x)); refresh() }} />)}
      </Grid>

      <SectionTitle right={<Button size="small" variant="contained" startIcon={<Add />} onClick={() => setMcpEdit({})}>Add connection</Button>}>MCP connections</SectionTitle>
      {(mcp.data || []).length
        ? <Grid min={340} sx={{ mb: 3 }}>{mcp.data.map(m => <McpCard key={m.name} m={m} onChanged={() => { mcp.reload(); refresh() }} onEdit={() => setMcpEdit(m)} />)}</Grid>
        : <GlassCard sx={{ mb: 3 }}><Empty icon={<Cable />} title="No MCP connections" action={<Button variant="contained" onClick={() => setMcpEdit({})}>Add connection</Button>}>Connect a Model Context Protocol server over Streamable HTTP, e.g. https://mcp.deepwiki.com/mcp, then use its tools in agents and workflow steps.</Empty></GlassCard>}

      <Grid min={380} sx={{ mb: 3 }}>
        <GlassCard>
          <SectionTitle>Alert notifications</SectionTitle>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>Firing and resolved alerts are POSTed as JSON to this URL (Slack-compatible).</Typography>
          <TextField label={st.data?.webhook_set ? `Webhook · saved (${st.data.webhook_masked})` : "Webhook URL · not set"} value={hook} onChange={e => setHook(e.target.value)} placeholder="https://hooks.slack.com/services/…" type="password" autoComplete="off" />
          <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap", mt: 1.5 }}>
            <Button variant="contained" disabled={busy || !hook.trim()} onClick={() => saveSettings({ webhook_url: hook.trim() })}>Save webhook</Button>
            <Button variant="outlined" disabled={!st.data?.webhook_set} onClick={testHook}>Send test</Button>
            {st.data?.webhook_set && <Button color="error" disabled={busy} onClick={() => saveSettings({ webhook_url: "" })}>Remove</Button>}
          </Stack>
        </GlassCard>
        <GlassCard>
          <SectionTitle>Data retention</SectionTitle>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>Runs, alerts and events older than this are deleted.</Typography>
          <Stack direction="row" sx={{ gap: 1 }}>
            <TextField type="number" label="Days" value={ret} onChange={e => setRet(e.target.value)} slotProps={{ htmlInput: { min: 1, max: 365 } }} sx={{ maxWidth: 140 }} />
            <Button variant="contained" disabled={busy || !(+ret >= 1 && +ret <= 365) || String(st.data?.retention_days) === ret} onClick={() => saveSettings({ retention_days: +ret })}>Save</Button>
          </Stack>
        </GlassCard>
        <GlassCard>
          <SectionTitle>Backup</SectionTitle>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>Agents (with workflows and guardrails) and alert rules as JSON. Keys and MCP headers are not included.</Typography>
          <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
            <Button variant="outlined" startIcon={<Download />} onClick={() => download("/api/export/config", "agent-hq-config.json").catch(e => toast(e.message, "error"))}>Export</Button>
            <Button variant="outlined" startIcon={<Upload />} onClick={() => file.current?.click()}>Import</Button>
            <input ref={file} type="file" accept="application/json,.json" hidden onChange={importCfg} />
          </Stack>
        </GlassCard>
      </Grid>

      <SectionTitle>System</SectionTitle>
      <GlassCard>
        <Grid min={220} gap={1}>
          {[["Version", sys.version], ["Uptime", dur(sys.uptime_s || 0)], ["Default provider", sys.default_provider], ["Free-only guard", sys.free_only ? "on" : "off"], ["Auth token", sys.auth_enabled ? "required" : "off (bound to localhost)"],
            ["Memory", sys.cgroup_mem_bytes ? `${bytes(sys.cgroup_mem_bytes)} / ${bytes(sys.cgroup_mem_limit)}` : bytes(sys.rss_bytes)], ["Load avg", (sys.load_avg || []).map(x => x.toFixed(2)).join(" ") || "n/a"],
            ["Database", bytes(sys.db_bytes)], ["Runs stored", sys.runs_total], ["Live runs", sys.live_runs], ["Threads", sys.threads], ["Scheduled agents", sys.scheduled_agents], ["MCP connections", sys.mcp_connections], ["Alert check every", `${sys.alert_interval_s}s`]].map(([k, v]) => (
            <Box key={k} sx={{ p: 1.2, borderRadius: 2, border: `1px solid ${C.line}` }}>
              <Typography variant="caption">{k}</Typography>
              <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 650 }}>{v ?? "–"}</Typography>
            </Box>
          ))}
        </Grid>
        <Typography variant="caption" component="div" sx={{ mt: 1.5 }}>Prometheus metrics at <Mono>/metrics</Mono>.</Typography>
      </GlassCard>
      {mcpEdit && <McpDialog conn={mcpEdit.name ? mcpEdit : null} onClose={() => setMcpEdit(null)} onSaved={n => { mcp.reload(); refresh(); toast(`${n} saved. Press Test to connect.`, "success") }} />}
    </>
  );
}
