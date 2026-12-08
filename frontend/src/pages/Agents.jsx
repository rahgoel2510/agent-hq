import { useMemo, useState } from "react";
import { Button, Chip, InputAdornment, MenuItem, Stack, TextField } from "@mui/material";
import Add from "@mui/icons-material/Add";
import Search from "@mui/icons-material/Search";
import SmartToy from "@mui/icons-material/SmartToy";
import { useData } from "../store";
import { Empty, GlassCard, Grid, PageHeader } from "../components/ui";
import AgentCard from "../components/AgentCard";
import { useAgentEditor } from "../components/Layout";

export default function Agents() {
  const { agents, stats } = useData();
  const edit = useAgentEditor();
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [prov, setProv] = useState("");
  const statOf = Object.fromEntries(stats.map(s => [s.agent, s]));
  const tags = useMemo(() => [...new Set(agents.flatMap(a => a.tags))].sort(), [agents]);
  const list = agents.filter(a =>
    (!q || a.name.includes(q.toLowerCase()) || a.model.toLowerCase().includes(q.toLowerCase())) &&
    (!tag || a.tags.includes(tag)) && (!prov || a.provider === prov));
  return (
    <>
      <PageHeader title="Agents & workflows" sub="Each agent has its own model, guardrails, tools, MCP connections and step-by-step workflow."
        actions={<Button variant="contained" startIcon={<Add />} onClick={() => edit(null)}>New agent</Button>} />
      <Stack direction="row" sx={{ gap: 1.5, alignItems: "center", mb: 2.5, flexWrap: "wrap" }}>
        <TextField placeholder="Search name or model" value={q} onChange={e => setQ(e.target.value)} sx={{ maxWidth: 280 }}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> }, htmlInput: { "aria-label": "Search agents" } }} />
        <TextField select value={prov} onChange={e => setProv(e.target.value)} sx={{ width: 170 }} label="Provider">
          <MenuItem value="">All providers</MenuItem><MenuItem value="openrouter">OpenRouter</MenuItem><MenuItem value="local">Local</MenuItem>
        </TextField>
        {tags.map(t => <Chip key={t} label={t} clickable color={tag === t ? "secondary" : "default"} variant={tag === t ? "filled" : "outlined"} onClick={() => setTag(tag === t ? "" : t)} />)}
      </Stack>
      {list.length
        ? <Grid min={320}>{list.map((a, i) => <AgentCard key={a.name} agent={a} stat={statOf[a.name]} delay={.03 * i} />)}</Grid>
        : <GlassCard><Empty icon={<SmartToy />} title={agents.length ? "No agents match" : "No agents yet"} action={!agents.length && <Button variant="contained" onClick={() => edit(null)}>Create an agent</Button>}>
          {agents.length ? "Clear the filters to see every agent." : "Create an agent to get started."}</Empty></GlassCard>}
    </>
  );
}
