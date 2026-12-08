import { useEffect, useState } from "react";
import { Box, InputAdornment, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import Search from "@mui/icons-material/Search";
import { C } from "../theme";
import { ago, clip, ms, num } from "../api";
import { useData, usePoll, useRoute } from "../store";
import { Empty, GlassCard, Mono, PageHeader, StatusChip } from "../components/ui";

export default function Runs() {
  const { agents } = useData();
  const { navigate } = useRoute();
  const [agent, setAgent] = useState("");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [limit, setLimit] = useState(50);
  useEffect(() => { const t = setTimeout(() => setDq(q), 300); return () => clearTimeout(t) }, [q]);
  const qs = new URLSearchParams({ limit, ...(agent && { agent }), ...(status && { status }), ...(dq && { q: dq }) });
  const { data, loading, error } = usePoll(`/api/runs?${qs}`, 3000);
  const rows = data || [];
  return (
    <>
      <PageHeader title="Runs" sub="Every workflow run, newest first. Open one for its step graph and logs." />
      <Stack direction="row" sx={{ gap: 1.5, mb: 2, flexWrap: "wrap" }}>
        <TextField placeholder="Search input, output, error" value={q} onChange={e => setQ(e.target.value)} sx={{ maxWidth: 300 }}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }, htmlInput: { "aria-label": "Search runs" } }} />
        <TextField select label="Agent" value={agent} onChange={e => setAgent(e.target.value)} sx={{ width: 180 }}>
          <MenuItem value="">All agents</MenuItem>{agents.map(a => <MenuItem key={a.name} value={a.name}>{a.name}</MenuItem>)}
        </TextField>
        <TextField select label="Status" value={status} onChange={e => setStatus(e.target.value)} sx={{ width: 160 }}>
          {[["", "All"], ["running", "Running"], ["ok", "Success"], ["error", "Failed"], ["cancelled", "Cancelled"]].map(([v, l]) => <MenuItem key={v} value={v}>{l}</MenuItem>)}
        </TextField>
        <TextField select label="Show" value={limit} onChange={e => setLimit(e.target.value)} sx={{ width: 110 }}>
          {[25, 50, 100, 200].map(n => <MenuItem key={n} value={n}>{n}</MenuItem>)}
        </TextField>
      </Stack>
      <GlassCard sx={{ p: 0 }}>
        {error && <Typography color="error" sx={{ p: 2 }}>{error}</Typography>}
        {!loading && !rows.length && <Empty title="No runs match">Change the filters, or run an agent.</Empty>}
        {rows.length > 0 && <TableContainer>
          <Table size="small">
            <TableHead><TableRow>
              <TableCell>Run</TableCell><TableCell>Status</TableCell><TableCell>Agent</TableCell><TableCell>Source</TableCell>
              <TableCell sx={{ width: "40%" }}>Input → result</TableCell><TableCell align="right">Duration</TableCell><TableCell align="right">Tokens</TableCell><TableCell align="right">Tools</TableCell><TableCell align="right">Started</TableCell>
            </TableRow></TableHead>
            <TableBody>
              {rows.map(r => (
                <TableRow key={r.id} hover onClick={() => navigate(`/runs/${r.id}`)} tabIndex={0} role="link" onKeyDown={e => e.key === "Enter" && navigate(`/runs/${r.id}`)}
                  sx={{ cursor: "pointer", "&:hover td": { bgcolor: alpha(C.cyan, .03) } }}>
                  <TableCell><Mono sx={{ color: "text.secondary" }}>#{r.id}</Mono></TableCell>
                  <TableCell><StatusChip status={r.status} /></TableCell>
                  <TableCell><Mono sx={{ fontWeight: 700 }}>{r.agent}</Mono></TableCell>
                  <TableCell><Typography variant="caption">{r.source}</Typography></TableCell>
                  <TableCell sx={{ maxWidth: 0 }}>
                    <Typography variant="body2" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{clip(r.input, 140)}</Typography>
                    <Typography variant="caption" component="div" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: r.error ? C.red : "text.secondary" }}>{clip(r.error || r.output, 160)}</Typography>
                  </TableCell>
                  <TableCell align="right"><Mono>{r.status === "running" ? "…" : ms(r.latency_ms)}</Mono></TableCell>
                  <TableCell align="right"><Mono>{num((r.prompt_tokens || 0) + (r.completion_tokens || 0))}</Mono></TableCell>
                  <TableCell align="right"><Mono>{r.tool_calls ?? 0}</Mono></TableCell>
                  <TableCell align="right"><Typography variant="caption" sx={{ whiteSpace: "nowrap" }}>{ago(r.started_at)}</Typography></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>}
      </GlassCard>
      <Box sx={{ height: 24 }} />
    </>
  );
}
