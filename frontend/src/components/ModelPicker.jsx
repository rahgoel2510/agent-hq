import { useEffect, useMemo, useState } from "react";
import { Autocomplete, Box, Button, Chip, CircularProgress, Collapse, IconButton, InputAdornment, LinearProgress, MenuItem, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import Refresh from "@mui/icons-material/Refresh";
import Speed from "@mui/icons-material/Speed";
import Build from "@mui/icons-material/Build";
import Visibility from "@mui/icons-material/Visibility";
import Psychology from "@mui/icons-material/Psychology";
import DataObject from "@mui/icons-material/DataObject";
import LockOpen from "@mui/icons-material/LockOpen";
import AltRoute from "@mui/icons-material/AltRoute";
import CheckCircle from "@mui/icons-material/CheckCircle";
import Cancel from "@mui/icons-material/Cancel";
import Memory from "@mui/icons-material/Memory";
import { C, MONO } from "../theme";
import { ago, get, post } from "../api";

const ctx = n => !n ? null : n >= 1e6 ? `${+(n / 1048576).toFixed(1)}M` : `${Math.round(n / 1000)}K`;
const secs = ms => ms == null ? "—" : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
const vision = m => (m.inputs || []).some(x => x !== "text");
const FILTERS = [
  { k: "tools", label: "Tools", Icon: Build, test: m => m.tools },
  { k: "vision", label: "Images / files", Icon: Visibility, test: vision },
  { k: "reasoning", label: "Reasoning", Icon: Psychology, test: m => !!m.reasoning },
  { k: "long", label: "≥ 500K context", Icon: Memory, test: m => (m.context || 0) >= 5e5 },
  { k: "bench", label: "Benchmarked", Icon: Speed, test: m => !!m.bench },
];
const SORTS = {
  smart: { label: "Recommended", fn: (a, b) => rank(b) - rank(a) },
  fast: { label: "Fastest measured", fn: (a, b) => (speed(a) ?? 1e9) - (speed(b) ?? 1e9) },
  context: { label: "Largest context", fn: (a, b) => (b.context || 0) - (a.context || 0) },
  new: { label: "Newest", fn: (a, b) => (b.created || 0) - (a.created || 0) },
};
const speed = m => m.bench?.latency_ms ?? m.usage?.avg_ms ?? null;
// benchmark score first, then reliability here, then tool support; routers sit high since they rarely rate-limit
function rank(m) {
  let r = 0;
  if (m.bench) r += m.bench.score / m.bench.max_score * 50;
  if (m.usage?.success_rate != null && m.usage.calls >= 2) r += m.usage.success_rate / 100 * 25;
  if (m.tools) r += 10;
  if (m.router) r += 8;
  if ((m.outputs || ["text"]).join() !== "text") r -= 40;
  return r;
}

function Badge({ Icon, label, color = C.dim, title }) {
  return (
    <Tooltip title={title || ""} disableInteractive>
      <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: .4, px: .7, height: 20, borderRadius: 1, fontSize: 10.5, fontFamily: MONO, color, bgcolor: alpha(color, .1), border: `1px solid ${alpha(color, .28)}`, whiteSpace: "nowrap" }}>
        {Icon && <Icon sx={{ fontSize: 12 }} />}{label}
      </Box>
    </Tooltip>
  );
}

function Caps({ m }) {
  return (
    <Stack direction="row" sx={{ gap: .6, flexWrap: "wrap" }}>
      {m.router && <Badge Icon={AltRoute} label="router" color={C.cyan} title="Picks a model per request" />}
      {ctx(m.context) && <Badge Icon={Memory} label={`${ctx(m.context)} ctx`} color={C.blue} title={`${(m.context || 0).toLocaleString()} token context window`} />}
      {m.tools && <Badge Icon={Build} label="tools" color={C.green} title="Supports tool / function calling (needed by agent steps)" />}
      {m.tools === false && <Badge label="no tools" color={C.red} title="Cannot call tools: use it in llm steps only" />}
      {vision(m) && <Badge Icon={Visibility} label={(m.inputs || []).filter(x => x !== "text").join("+")} color={C.violet} title="Accepts non-text input" />}
      {m.reasoning && <Badge Icon={Psychology} label={m.reasoning === "always" ? "reasoning" : "reasoning opt."} color={C.magenta} title={m.reasoning === "always" ? "Always reasons before answering: slower, uses more tokens" : "Can reason when asked"} />}
      {m.structured && <Badge Icon={DataObject} label="JSON" color={C.amber} title="Structured / JSON output" />}
      {m.open_weight && <Badge Icon={LockOpen} label="open weights" color={C.green} />}
      {m.params && <Badge label={m.params} color={C.blue} title="Parameters" />}
      {m.quant && <Badge label={m.quant} color={C.dim} title="Quantization" />}
    </Stack>
  );
}

function Score({ m, size = "sm" }) {
  const b = m.bench, u = m.usage;
  const sc = b ? b.score / b.max_score : null;
  const col = sc == null ? C.dim : sc === 1 ? C.green : sc >= .6 ? C.amber : C.red;
  return (
    <Stack sx={{ alignItems: "flex-end", gap: .3, minWidth: size === "sm" ? 92 : 0 }}>
      {b ? <Box sx={{ fontFamily: MONO, fontSize: 12, fontWeight: 700, color: col }}>{b.score}/{b.max_score} <Box component="span" sx={{ fontWeight: 400, color: C.dim }}>bench</Box></Box>
        : <Box sx={{ fontFamily: MONO, fontSize: 10.5, color: alpha(C.dim, .7) }}>not benchmarked</Box>}
      <Box sx={{ fontFamily: MONO, fontSize: 10.5, color: C.dim }}>
        {speed(m) != null ? `${secs(speed(m))}` : ""}{(b?.tps ?? u?.tps) ? ` · ${b?.tps ?? u?.tps} tok/s` : ""}
        {u?.calls ? ` · ${u.success_rate}% of ${u.calls}` : ""}
      </Box>
    </Stack>
  );
}

function Stat({ k, v, color }) {
  return <Box><Typography variant="overline" sx={{ color: "text.secondary", fontSize: 9.5, lineHeight: 1.6 }} component="div">{k}</Typography><Typography sx={{ fontFamily: MONO, fontSize: 15, fontWeight: 700, color }}>{v}</Typography></Box>;
}

function Details({ m, provider, onBench }) {
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const u = m.usage, b = m.bench;
  const bench = async () => {
    setBusy(true); setErr("");
    try { onBench(m.id, await post("/api/models/benchmark", { provider, model: m.id })) } catch (e) { setErr(e.message) } finally { setBusy(false) }
  };
  const long = (m.description || "").length > 220;
  return (
    <Box sx={{ mt: 1.5, p: 2, borderRadius: 3, border: `1px solid ${C.line2}`, bgcolor: "rgba(6,9,22,.8)" }}>
      <Stack direction="row" sx={{ alignItems: "flex-start", gap: 1.5 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontWeight: 700, fontSize: 15 }}>{m.name}</Typography>
          <Typography sx={{ fontFamily: MONO, fontSize: 11.5, color: "text.secondary", wordBreak: "break-all" }}>{m.id}{m.created ? ` · added ${ago(m.created)}` : ""}{m.max_output ? ` · max output ${ctx(m.max_output)}` : ""}</Typography>
        </Box>
        <Score m={m} size="lg" />
      </Stack>
      <Box sx={{ mt: 1 }}><Caps m={m} /></Box>
      {m.description && <Box sx={{ mt: 1.2 }}>
        <Typography variant="body2" sx={{ color: alpha(C.text, .85), lineHeight: 1.55 }}>{more || !long ? m.description : m.description.slice(0, 220).replace(/\s+\S*$/, "") + "…"}</Typography>
        {long && <Button size="small" onClick={() => setMore(v => !v)} sx={{ px: 0, minWidth: 0 }}>{more ? "Less" : "More"}</Button>}
      </Box>}

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5, mt: 1.5 }}>
        <Box sx={{ p: 1.5, borderRadius: 2.5, border: `1px solid ${C.line}` }}>
          <Typography sx={{ fontWeight: 650, fontSize: 13, mb: 1 }}>Measured in your runs</Typography>
          {u?.calls ? <>
            <Stack direction="row" sx={{ gap: 2.5, flexWrap: "wrap" }}>
              <Stat k="calls" v={u.calls} />
              <Stat k="success" v={`${u.success_rate}%`} color={u.success_rate >= 95 ? C.green : u.success_rate >= 75 ? C.amber : C.red} />
              <Stat k="avg latency" v={secs(u.avg_ms)} />
              <Stat k="tok/s" v={u.tps ?? "—"} />
            </Stack>
            {u.last_error && <Typography variant="caption" component="div" sx={{ mt: 1, color: C.amber, fontFamily: MONO, wordBreak: "break-word" }}>last error: {u.last_error}</Typography>}
            <Typography variant="caption" component="div" sx={{ mt: .5 }}>last call {ago(u.last_at)}</Typography>
          </> : <Typography variant="caption">No calls yet. Stats fill in as agents use this model.</Typography>}
        </Box>
        <Box sx={{ p: 1.5, borderRadius: 2.5, border: `1px solid ${C.line}` }}>
          <Stack direction="row" sx={{ alignItems: "center", mb: 1 }}>
            <Typography sx={{ fontWeight: 650, fontSize: 13, flex: 1 }}>Benchmark</Typography>
            <Button size="small" variant="outlined" onClick={bench} disabled={busy} startIcon={busy ? <CircularProgress size={13} /> : <Speed />}>{b ? "Re-run" : "Run"}</Button>
          </Stack>
          {busy && <LinearProgress sx={{ mb: 1, borderRadius: 9 }} />}
          {err && <Typography variant="caption" component="div" sx={{ color: C.red, mb: .5 }}>{err}</Typography>}
          {b ? <>
            {b.tests.map(t => (
              <Stack key={t.name} direction="row" sx={{ alignItems: "center", gap: .8, py: .3 }}>
                {t.ok ? <CheckCircle sx={{ fontSize: 15, color: C.green }} /> : <Cancel sx={{ fontSize: 15, color: C.red }} />}
                <Typography sx={{ fontSize: 12.5, flex: 1 }} title={t.note}>{t.name}</Typography>
                <Typography sx={{ fontFamily: MONO, fontSize: 11, color: "text.secondary" }}>{secs(t.ms)}</Typography>
              </Stack>
            ))}
            <Typography variant="caption" component="div" sx={{ mt: .6, fontFamily: MONO }}>median {secs(b.latency_ms)}{b.tps ? ` · ${b.tps} tok/s` : ""} · {ago(b.at)}{b.served_by && b.served_by !== m.id ? ` · served by ${b.served_by}` : ""}</Typography>
          </> : !busy && <Typography variant="caption" component="div">Checks exact instruction following, tool calling and JSON output, and times each. {provider === "local" ? "Runs on this machine." : "Uses 3 free requests."}</Typography>}
        </Box>
      </Box>
    </Box>
  );
}

export default function ModelPicker({ provider, value, onChange }) {
  const [cat, setCat] = useState({ models: [] });
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState([]);
  const [sort, setSort] = useState("smart");

  const load = (refresh = false) => {
    if (!provider) return;
    setLoading(true);
    get(`/api/providers/${provider}/catalog${refresh ? "?refresh=true" : ""}`).then(setCat).catch(e => setCat({ models: [], error: e.message })).finally(() => setLoading(false));
  };
  useEffect(() => { load() }, [provider]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => {
    const fs = FILTERS.filter(f => filters.includes(f.k));
    return cat.models.filter(m => fs.every(f => f.test(m))).sort(SORTS[sort].fn);
  }, [cat, filters, sort]);
  const cur = cat.models.find(m => m.id === value);
  const onBench = (id, res) => setCat(c => ({ ...c, models: c.models.map(m => m.id === id ? { ...m, bench: { ...res, at: Date.now() / 1000 } } : m) }));

  return (
    <Box>
      <Stack direction="row" sx={{ gap: .8, flexWrap: "wrap", alignItems: "center", mb: 1 }}>
        {FILTERS.map(f => {
          const on = filters.includes(f.k);
          const n = cat.models.filter(f.test).length;
          return <Chip key={f.k} size="small" icon={<f.Icon sx={{ fontSize: 14 }} />} label={`${f.label} · ${n}`} clickable aria-pressed={on} variant={on ? "filled" : "outlined"} color={on ? "primary" : "default"}
            onClick={() => setFilters(x => on ? x.filter(k => k !== f.k) : [...x, f.k])} />;
        })}
        <Box sx={{ flex: 1 }} />
        <TextField select size="small" fullWidth={false} value={sort} onChange={e => setSort(e.target.value)} sx={{ width: 180 }} slotProps={{ htmlInput: { "aria-label": "Sort models" } }}>
          {Object.entries(SORTS).map(([k, s]) => <MenuItem key={k} value={k}>{s.label}</MenuItem>)}
        </TextField>
        <Tooltip title="Reload model list"><IconButton size="small" aria-label="Reload model list" onClick={() => load(true)}>{loading ? <CircularProgress size={16} /> : <Refresh fontSize="small" />}</IconButton></Tooltip>
      </Stack>
      <Autocomplete freeSolo forcePopupIcon openOnFocus options={options} value={value || ""} loading={loading}
        getOptionLabel={o => typeof o === "string" ? o : o.id}
        isOptionEqualToValue={(o, v) => o.id === (typeof v === "string" ? v : v.id)}
        filterOptions={(opts, s) => { const q = s.inputValue.trim().toLowerCase(); return !q || q === (value || "").toLowerCase() ? opts : opts.filter(m => `${m.id} ${m.name} ${m.description}`.toLowerCase().includes(q)) }}
        onChange={(_, v) => onChange(typeof v === "string" ? v : v?.id || "")}
        onInputChange={(_, v, reason) => reason === "input" && onChange(v)}
        slotProps={{ popper: { placement: "bottom-start", sx: { minWidth: { sm: 620 } } }, listbox: { sx: { maxHeight: 440, p: .5 } }, paper: { sx: { border: `1px solid ${C.line2}`, bgcolor: "rgba(8,11,26,.98)", backdropFilter: "blur(14px)" } } }}
        renderInput={p => <TextField {...p} placeholder={provider === "local" ? "llama3.1:latest" : "openrouter/free"}
          slotProps={{ ...p.slotProps, input: { ...p.slotProps?.input, startAdornment: <InputAdornment position="start"><Memory sx={{ color: C.cyan, fontSize: 18 }} /></InputAdornment> }, htmlInput: { ...p.slotProps?.htmlInput, "aria-label": "Model", style: { fontFamily: MONO } } }} />}
        renderOption={(props, m) => {
          const { key, ...rest } = props;
          const sel = m.id === value;
          return (
            <Box component="li" key={key} {...rest} sx={{ display: "block !important", p: "10px 12px !important", borderRadius: 2, mb: .4, border: `1px solid ${sel ? alpha(C.cyan, .5) : "transparent"}`, bgcolor: sel ? alpha(C.cyan, .06) : "transparent" }}>
              <Stack direction="row" sx={{ gap: 1.5, alignItems: "flex-start" }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 650, fontSize: 13.5 }} noWrap>{m.name}</Typography>
                  <Typography sx={{ fontFamily: MONO, fontSize: 11, color: "text.secondary" }} noWrap>{m.id}</Typography>
                </Box>
                <Score m={m} />
              </Stack>
              {m.description && <Typography variant="caption" component="div" sx={{ mt: .5, color: alpha(C.text, .7), overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{m.description}</Typography>}
              <Box sx={{ mt: .8 }}><Caps m={m} /></Box>
            </Box>
          );
        }}
        noOptionsText={cat.models.length ? "No model matches the filters" : cat.error || "No models available"} />
      <Typography variant="caption" component="div" sx={{ mt: .6 }}>
        {provider === "local" ? "Models installed on the local server. Install more with: ollama pull <model>." : "Free models only. openrouter/free picks any available free model per request; a named :free model is more predictable but may be rate limited."}
        {" "}{options.length} of {cat.models.length} shown.
      </Typography>
      <Collapse in={!!cur}>{cur && <Details key={cur.id} m={cur} provider={provider} onBench={onBench} />}</Collapse>
    </Box>
  );
}
