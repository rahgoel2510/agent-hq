import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Button, Chip, FormControlLabel, InputAdornment, Stack, Switch, TextField, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import Search from "@mui/icons-material/Search";
import Download from "@mui/icons-material/Download";
import { C, MONO } from "../theme";
import { saveBlob } from "../api";
import { useData } from "../store";
import { GlassCard, PageHeader } from "../components/ui";

const LVL = { error: C.red, warn: C.amber, info: C.blue };
const iso = t => new Date(t * 1000).toISOString().replace("T", " ").slice(0, 23);

export default function Logs() {
  const { events } = useData();
  const [q, setQ] = useState("");
  const [levels, setLevels] = useState({ info: true, warn: true, error: true });
  const [kind, setKind] = useState("");
  const [follow, setFollow] = useState(true);
  const box = useRef(null);
  const kinds = useMemo(() => [...new Set(events.map(e => e.kind))].sort(), [events]);
  const list = events.filter(e => levels[e.level] !== false && (!kind || e.kind === kind) && (!q || e.msg.toLowerCase().includes(q.toLowerCase())));
  useEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight }, [list.length, follow]);
  const save = () => saveBlob(new Blob([list.map(e => `${iso(e.ts)} ${e.level.toUpperCase().padEnd(5)} [${e.kind}] ${e.msg}`).join("\n") + "\n"], { type: "text/plain" }), "agent-hq-events.log");

  return (
    <>
      <PageHeader title="Server logs" sub="Config changes, runs, alerts and MCP activity from the server's event log (last 1000 kept in view). Per-run step logs live on each run."
        actions={<Button variant="outlined" startIcon={<Download />} onClick={save} disabled={!list.length}>Download</Button>} />
      <Stack direction="row" sx={{ gap: 1.2, alignItems: "center", mb: 2, flexWrap: "wrap" }}>
        <TextField placeholder="Filter messages" value={q} onChange={e => setQ(e.target.value)} sx={{ maxWidth: 280 }}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }, htmlInput: { "aria-label": "Filter messages" } }} />
        {Object.keys(LVL).map(l => <Chip key={l} label={l} clickable variant={levels[l] ? "filled" : "outlined"} onClick={() => setLevels(x => ({ ...x, [l]: !x[l] }))} aria-pressed={levels[l]}
          sx={{ bgcolor: levels[l] ? alpha(LVL[l], .18) : undefined, color: LVL[l] }} />)}
        <Box sx={{ width: 8 }} />
        <Chip label="all kinds" clickable variant={!kind ? "filled" : "outlined"} onClick={() => setKind("")} />
        {kinds.map(k => <Chip key={k} label={k} clickable variant={kind === k ? "filled" : "outlined"} color={kind === k ? "primary" : "default"} onClick={() => setKind(kind === k ? "" : k)} />)}
        <Box sx={{ flex: 1 }} />
        <FormControlLabel control={<Switch size="small" checked={follow} onChange={e => setFollow(e.target.checked)} />} label={<Typography variant="caption">Follow</Typography>} />
      </Stack>
      <GlassCard sx={{ p: 0 }}>
        <Box ref={box} sx={{ height: "calc(100vh - 290px)", minHeight: 320, overflow: "auto", fontFamily: MONO, fontSize: 12, py: 1, bgcolor: "rgba(2,4,12,.55)" }} role="log" aria-live="off">
          {list.map(e => (
            <Box key={e.id} sx={{ display: "grid", gridTemplateColumns: "190px 56px 70px 1fr", gap: 1, px: 2, py: .2, "&:hover": { bgcolor: alpha(C.blue, .06) }, borderLeft: `2px solid ${e.level === "error" ? C.red : e.level === "warn" ? C.amber : "transparent"}` }}>
              <Box sx={{ color: alpha(C.dim, .85) }}>{iso(e.ts)}</Box>
              <Box sx={{ color: LVL[e.level] || C.text, textTransform: "uppercase" }}>{e.level}</Box>
              <Box sx={{ color: C.violet }}>{e.kind}</Box>
              <Box sx={{ color: C.text, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{e.msg}</Box>
            </Box>
          ))}
          {!list.length && <Typography sx={{ p: 2, color: "text.secondary" }}>No matching events</Typography>}
        </Box>
      </GlassCard>
    </>
  );
}
