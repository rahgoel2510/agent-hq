import { useState } from "react";
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, MenuItem, Stack, Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Tooltip, Typography } from "@mui/material";
import Add from "@mui/icons-material/Add";
import Edit from "@mui/icons-material/Edit";
import Delete from "@mui/icons-material/Delete";
import NotificationsActive from "@mui/icons-material/NotificationsActive";
import { C } from "../theme";
import { ago, del, dur, post, put } from "../api";
import { useData, usePoll, useToast } from "../store";
import { Dot, Empty, GlassCard, Grid, Mono, PageHeader, SectionTitle, useConfirm } from "../components/ui";

const SEV = { critical: C.red, warning: C.amber, info: C.blue };
const METRICS = [["error_rate", "Error rate (%)"], ["p95_ms", "p95 latency (ms)"], ["avg_ms", "Average latency (ms)"], ["runs", "Run count"], ["tokens", "Tokens"], ["llm_up", "Model provider up (1/0)"]];
const BLANK = { name: "", agent: "*", metric: "error_rate", op: ">", threshold: 25, window_s: 300, severity: "warning", enabled: true, cooldown_s: 600 };

function RuleDialog({ rule, onClose, onSaved }) {
  const { agents } = useData();
  const [r, setR] = useState(rule ? { ...BLANK, ...rule, enabled: !!rule.enabled } : BLANK);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setR(x => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true); setErr("");
    const body = { name: r.name.trim(), agent: r.agent, metric: r.metric, op: r.op, threshold: Number(r.threshold), window_s: Number(r.window_s), severity: r.severity, enabled: r.enabled, cooldown_s: Number(r.cooldown_s) };
    try { rule?.id ? await put(`/api/rules/${rule.id}`, body) : await post("/api/rules", body); onSaved(); onClose() }
    catch (e) { setErr(e.message) } finally { setBusy(false) }
  };
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{rule?.id ? "Edit alert rule" : "New alert rule"}</DialogTitle>
      <DialogContent>
        {err && <Alert severity="error" sx={{ mb: 2 }}>{err}</Alert>}
        <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: "1fr 1fr", pt: 1 }}>
          <TextField label="Name" value={r.name} onChange={e => set("name", e.target.value)} sx={{ gridColumn: "1 / -1" }} autoFocus />
          <TextField select label="Agent" value={r.agent} onChange={e => set("agent", e.target.value)}>
            <MenuItem value="*">All agents (*)</MenuItem>{agents.map(a => <MenuItem key={a.name} value={a.name}>{a.name}</MenuItem>)}
          </TextField>
          <TextField select label="Metric" value={r.metric} onChange={e => set("metric", e.target.value)}>
            {METRICS.map(([v, l]) => <MenuItem key={v} value={v}>{l}</MenuItem>)}
          </TextField>
          <TextField select label="Operator" value={r.op} onChange={e => set("op", e.target.value)}>
            {[">", ">=", "<", "<=", "=="].map(o => <MenuItem key={o} value={o}>{o}</MenuItem>)}
          </TextField>
          <TextField type="number" label="Threshold" value={r.threshold} onChange={e => set("threshold", e.target.value)} />
          <TextField type="number" label="Window (seconds)" value={r.window_s} onChange={e => set("window_s", e.target.value)} helperText="30 to 86400" />
          <TextField type="number" label="Cooldown (seconds)" value={r.cooldown_s} onChange={e => set("cooldown_s", e.target.value)} helperText="Time between repeat notifications" />
          <TextField select label="Severity" value={r.severity} onChange={e => set("severity", e.target.value)}>
            {["info", "warning", "critical"].map(o => <MenuItem key={o} value={o}>{o}</MenuItem>)}
          </TextField>
          <FormControlLabel control={<Switch checked={r.enabled} onChange={e => set("enabled", e.target.checked)} />} label="Enabled" />
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={busy || !r.name.trim()}>{busy ? "Saving…" : "Save rule"}</Button>
      </DialogActions>
    </Dialog>
  );
}

export default function Alerts() {
  const { firing, refresh } = useData();
  const toast = useToast();
  const confirm = useConfirm();
  const rules = usePoll("/api/rules", 10000);
  const hist = usePoll("/api/alerts?state=all&limit=100", 5000);
  const [edit, setEdit] = useState(null);
  const metricLabel = m => (METRICS.find(x => x[0] === m) || [m, m])[1];

  const toggle = async r => {
    try { await put(`/api/rules/${r.id}`, { ...r, enabled: !r.enabled }); rules.reload(); toast(`Rule ${r.enabled ? "disabled" : "enabled"}`, "success") } catch (e) { toast(e.message, "error") }
  };
  const remove = async r => {
    if (!await confirm({ title: `Delete rule "${r.name}"?`, body: "The rule stops being evaluated. Its past alerts stay in the history.", ok: "Delete", danger: true })) return;
    try { await del(`/api/rules/${r.id}`); rules.reload(); toast("Rule deleted", "success") } catch (e) { toast(e.message, "error") }
  };

  return (
    <>
      <PageHeader title="Alerts" sub="Rules are checked on a timer. Firing alerts are sent to the webhook in Settings."
        actions={<Button variant="contained" startIcon={<Add />} onClick={() => setEdit({})}>New rule</Button>} />

      <SectionTitle>Firing now</SectionTitle>
      {firing.length
        ? <Grid min={300} sx={{ mb: 3 }}>{firing.map(a => (
          <GlassCard key={a.id} accent={SEV[a.severity]}>
            <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}><Dot color={SEV[a.severity]} pulse /><Typography sx={{ fontWeight: 700, flex: 1 }}>{a.rule_name}</Typography><Chip size="small" label={a.severity} variant="outlined" sx={{ color: SEV[a.severity] }} /></Stack>
            <Typography variant="body2" sx={{ mt: 1 }}>{a.message}</Typography>
            <Typography variant="caption">agent {a.agent} · value {Number(a.value).toFixed(3)} · since {ago(a.started_at)}</Typography>
          </GlassCard>))}</Grid>
        : <GlassCard accent={C.green} sx={{ mb: 3 }}><Stack direction="row" sx={{ gap: 1.2, alignItems: "center" }}><Dot color={C.green} /><Typography>Nothing is firing.</Typography></Stack></GlassCard>}

      <SectionTitle>Rules</SectionTitle>
      {(rules.data || []).length
        ? <Grid min={300} sx={{ mb: 3 }}>{rules.data.map((r, i) => (
          <GlassCard key={r.id} accent={r.enabled ? SEV[r.severity] : C.dim} delay={i * .03}>
            <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
              <Typography sx={{ fontWeight: 700, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{r.name}</Typography>
              <Switch size="small" checked={!!r.enabled} onChange={() => toggle(r)} slotProps={{ input: { "aria-label": `Enable rule ${r.name}` } }} />
              <Tooltip title="Edit"><IconButton size="small" aria-label={`Edit rule ${r.name}`} onClick={() => setEdit(r)}><Edit fontSize="small" /></IconButton></Tooltip>
              <Tooltip title="Delete"><IconButton size="small" aria-label={`Delete rule ${r.name}`} onClick={() => remove(r)}><Delete fontSize="small" /></IconButton></Tooltip>
            </Stack>
            <Mono sx={{ display: "block", mt: 1, color: C.cyan }}>{r.metric} {r.op} {r.threshold}</Mono>
            <Typography variant="caption" component="div">{metricLabel(r.metric)} · agent {r.agent} · over {dur(r.window_s)} · cooldown {dur(r.cooldown_s)}</Typography>
            <Chip size="small" label={r.severity} variant="outlined" sx={{ mt: 1, color: SEV[r.severity] }} />
          </GlassCard>))}</Grid>
        : <GlassCard sx={{ mb: 3 }}><Empty icon={<NotificationsActive />} title="No rules" action={<Button variant="contained" onClick={() => setEdit({})}>Add a rule</Button>}>For example: error rate above 25% over 5 minutes.</Empty></GlassCard>}

      <SectionTitle>History</SectionTitle>
      <GlassCard sx={{ p: 0 }}>
        {(hist.data || []).length === 0 ? <Empty title="No alerts yet" /> :
          <TableContainer><Table size="small">
            <TableHead><TableRow><TableCell>State</TableCell><TableCell>Rule</TableCell><TableCell>Agent</TableCell><TableCell>Severity</TableCell><TableCell>Message</TableCell><TableCell align="right">Started</TableCell><TableCell align="right">Resolved</TableCell></TableRow></TableHead>
            <TableBody>{hist.data.map(a => (
              <TableRow key={a.id}>
                <TableCell><Stack direction="row" sx={{ gap: 1, alignItems: "center" }}><Dot color={a.state === "firing" ? C.red : C.green} pulse={a.state === "firing"} />{a.state}</Stack></TableCell>
                <TableCell>{a.rule_name}</TableCell><TableCell><Mono>{a.agent}</Mono></TableCell>
                <TableCell sx={{ color: SEV[a.severity] }}>{a.severity}</TableCell>
                <TableCell><Typography variant="body2">{a.message}</Typography></TableCell>
                <TableCell align="right"><Typography variant="caption">{ago(a.started_at)}</Typography></TableCell>
                <TableCell align="right"><Typography variant="caption">{a.resolved_at ? ago(a.resolved_at) : "–"}</Typography></TableCell>
              </TableRow>))}</TableBody>
          </Table></TableContainer>}
      </GlassCard>
      {edit && <RuleDialog rule={edit.id ? edit : null} onClose={() => setEdit(null)} onSaved={() => { rules.reload(); refresh(); toast("Rule saved", "success") }} />}
    </>
  );
}
