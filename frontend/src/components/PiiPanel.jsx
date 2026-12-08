import { useEffect, useState } from "react";
import { Alert, Box, Button, Chip, CircularProgress, Collapse, Slider, Stack, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import Biotech from "@mui/icons-material/Biotech";
import ManageSearch from "@mui/icons-material/ManageSearch";
import { C, MONO } from "../theme";
import { get, post } from "../api";

const SAMPLE = "Hi, I'm Priya Sharma from Pune. Email priya.sharma@example.com or call +91 98765 43210. " +
  "My card is 4111 1111 1111 1111 and my PAN is ABCPS1234D. Server 10.0.4.17 uses api_key=abcd1234efgh.";

// Colour per entity family, so the highlighted test text is easy to scan.
const hue = t => /PERSON|NRP/.test(t) ? C.violet : /LOCATION/.test(t) ? C.blue : /EMAIL|PHONE|IP|URL/.test(t) ? C.cyan
  : /CARD|IBAN|BANK|CRYPTO/.test(t) ? C.amber : C.magenta;

function Highlighted({ text, spans }) {
  const parts = [];
  let at = 0;
  spans.forEach((s, i) => {
    if (s.start > at) parts.push(<span key={`t${i}`}>{text.slice(at, s.start)}</span>);
    const col = hue(s.type);
    parts.push(
      <Tooltip key={`s${i}`} title={`${s.type} · confidence ${s.score.toFixed(2)}`}>
        <Box component="mark" sx={{ bgcolor: alpha(col, .18), color: "inherit", borderBottom: `2px solid ${col}`, borderRadius: .5, px: .3 }}>
          {text.slice(s.start, s.end)}
          <Box component="sup" sx={{ ml: .3, fontSize: 9, color: col, fontWeight: 700 }}>{s.type}</Box>
        </Box>
      </Tooltip>
    );
    at = s.end;
  });
  if (at < text.length) parts.push(<span key="end">{text.slice(at)}</span>);
  return parts;
}

const pre = { p: 1.5, borderRadius: 2, bgcolor: "rgba(2,4,12,.7)", border: `1px solid ${C.line}`, fontFamily: MONO, fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.9 };

export default function PiiPanel({ g, setG }) {
  const [st, setSt] = useState(null);
  const [showTest, setShowTest] = useState(false);
  const [text, setText] = useState(SAMPLE);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let stop = false, timer;
    const load = () => get("/api/privacy/pii").then(s => {
      if (stop) return;
      setSt(s);
      if (s.loading || (!s.available && !s.error)) timer = setTimeout(load, 2000); // engine still warming up
    }).catch(e => !stop && setErr(e.message));
    load();
    return () => { stop = true; clearTimeout(timer) };
  }, []);

  const presidio = g.pii_engine !== "regex";
  const ready = st?.available;
  const selected = g.pii_entities?.length ? g.pii_entities : st?.default_entities || [];
  const custom = !!g.pii_entities?.length;
  const toggle = e => {
    const next = selected.includes(e) ? selected.filter(x => x !== e) : [...selected, e];
    setG("pii_entities", next.length ? next.sort() : []);
    setRes(null);
  };

  const analyze = async () => {
    setBusy(true); setErr("");
    try {
      setRes(await post("/api/privacy/analyze", { text, pii_engine: g.pii_engine || "presidio", pii_threshold: g.pii_threshold ?? .5, pii_entities: g.pii_entities || [] }));
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  };

  return (
    <Box sx={{ p: 1.6, borderRadius: 3, border: `1px solid ${presidio && ready ? alpha(C.violet, .45) : C.line}`, bgcolor: presidio && ready ? alpha(C.violet, .04) : "transparent" }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Biotech sx={{ color: C.violet }} />
        <Box sx={{ flex: 1, minWidth: 200 }}>
          <Typography sx={{ fontWeight: 650 }}>Personal-data detection</Typography>
          <Typography variant="caption" component="div">
            Scans every run input and masks what it finds wherever redaction applies. Secrets (keys, tokens, passwords) always use pattern rules.
          </Typography>
        </Box>
        <ToggleButtonGroup size="small" exclusive value={presidio ? "presidio" : "regex"} onChange={(_, v) => { if (v) { setG("pii_engine", v); setRes(null) } }} aria-label="PII engine">
          <ToggleButton value="presidio">Microsoft Presidio</ToggleButton>
          <ToggleButton value="regex">Regex</ToggleButton>
        </ToggleButtonGroup>
      </Stack>

      {presidio && <Typography variant="caption" component="div" sx={{ mt: 1, fontFamily: MONO, color: ready ? C.green : st?.error ? C.amber : C.dim }}>
        {!st ? "Checking engine…" : ready ? `● ready · spaCy ${st.model} · ${st.entities.length} entity types · runs on this machine`
          : st.error ? `● unavailable, runs fall back to regex: ${st.error}` : "● loading the language model…"}
      </Typography>}

      {presidio && <Stack sx={{ gap: 1.5, mt: 1.5 }}>
        <Box>
          <Typography variant="overline" color="text.secondary">Minimum confidence · {(g.pii_threshold ?? .5).toFixed(2)}</Typography>
          <Slider value={g.pii_threshold ?? .5} min={.1} max={1} step={.05} onChange={(_, v) => { setG("pii_threshold", v); setRes(null) }} aria-label="Minimum confidence" sx={{ maxWidth: 420, display: "block" }}
            marks={[{ value: .3, label: "mask more" }, { value: .85, label: "mask less" }]} />
          <Typography variant="caption" component="div">Lower catches more (and more false positives, e.g. ordinary words read as names). 0.5 is a good default.</Typography>
        </Box>
        <Box>
          <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
            <Typography variant="overline" color="text.secondary" sx={{ flex: 1 }}>Entity types to mask · {custom ? `${selected.length} chosen` : "defaults"}</Typography>
            {custom && <Button size="small" onClick={() => { setG("pii_entities", []); setRes(null) }}>Reset to defaults</Button>}
          </Stack>
          <Stack direction="row" sx={{ flexWrap: "wrap", gap: .8 }}>
            {(st?.entities?.length ? st.entities : st?.default_entities || []).map(e => {
              const on = selected.includes(e);
              return <Chip key={e} size="small" label={e} title={st?.descriptions?.[e] || e} clickable aria-pressed={on}
                variant={on ? "filled" : "outlined"} onClick={() => toggle(e)}
                sx={{ fontFamily: MONO, fontSize: 11, ...(on && { bgcolor: alpha(hue(e), .22), color: C.text, border: `1px solid ${alpha(hue(e), .6)}` }) }} />;
            })}
          </Stack>
        </Box>
      </Stack>}

      <Box sx={{ mt: 1.5 }}>
        <Button size="small" startIcon={<ManageSearch />} onClick={() => setShowTest(s => !s)}>{showTest ? "Hide" : "Test"} on sample text</Button>
        <Collapse in={showTest}>
          <Stack sx={{ gap: 1.2, mt: 1 }}>
            <TextField multiline minRows={3} maxRows={8} value={text} onChange={e => { setText(e.target.value); setRes(null) }}
              slotProps={{ htmlInput: { maxLength: 20000, "aria-label": "Sample text", style: { fontFamily: MONO, fontSize: 12.5 } } }}
              helperText="Checked with this agent's unsaved settings. Nothing is stored or logged." />
            <Box><Button variant="contained" size="small" onClick={analyze} disabled={busy || !text.trim()} startIcon={busy ? <CircularProgress size={14} /> : <ManageSearch />}>Analyze</Button></Box>
            {err && <Alert severity="error" onClose={() => setErr("")}>{err}</Alert>}
            {res && <>
              <Stack direction="row" sx={{ gap: .8, flexWrap: "wrap", alignItems: "center" }}>
                <Typography variant="caption">Engine: <b>{res.engine === "presidio" ? "Presidio" : "Regex"}</b>{res.engine !== (g.pii_engine || "presidio") ? " (fallback)" : ""} · found:</Typography>
                {res.scan.findings.length ? res.scan.findings.map(f => <Chip key={f.type} size="small" label={`${f.count} × ${f.type}${!f.secret && f.score < 1 ? ` · ${f.score.toFixed(2)}` : ""}`}
                  sx={{ fontFamily: MONO, fontSize: 11, bgcolor: alpha(f.secret ? C.red : hue(f.type), .18) }} />) : <Typography variant="caption" sx={{ color: C.green }}>nothing sensitive</Typography>}
              </Stack>
              {res.engine === "presidio" && <Box><Typography variant="overline" color="text.secondary">Detected</Typography><Box sx={pre}><Highlighted text={text} spans={res.spans} /></Box></Box>}
              <Box><Typography variant="overline" color="text.secondary">What the model, MCP servers and logs receive</Typography><Box sx={{ ...pre, color: C.dim }}>{res.redacted}</Box></Box>
            </>}
          </Stack>
        </Collapse>
      </Box>
    </Box>
  );
}
