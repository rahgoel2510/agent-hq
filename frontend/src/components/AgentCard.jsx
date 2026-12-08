import { useState } from "react";
import { Box, Chip, IconButton, ListItemIcon, Menu, MenuItem, Stack, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import MoreVert from "@mui/icons-material/MoreVert";
import Cloud from "@mui/icons-material/Cloud";
import Computer from "@mui/icons-material/Computer";
import Shield from "@mui/icons-material/Shield";
import Schedule from "@mui/icons-material/Schedule";
import Edit from "@mui/icons-material/Edit";
import AccountTree from "@mui/icons-material/AccountTree";
import PowerSettingsNew from "@mui/icons-material/PowerSettingsNew";
import Delete from "@mui/icons-material/Delete";
import { C, MONO } from "../theme";
import { ago, del, ms, num, put } from "../api";
import { useData, useRoute, useToast } from "../store";
import { GlassCard, Mono, useConfirm } from "./ui";
import Pipeline from "./Pipeline";
import { useAgentEditor } from "./Layout";
import { toConfig } from "./AgentDialog";

export default function AgentCard({ agent, stat, delay }) {
  const { navigate } = useRoute();
  const { refresh } = useData();
  const edit = useAgentEditor();
  const toast = useToast();
  const confirm = useConfirm();
  const [menu, setMenu] = useState(null);
  const s = stat || { runs: 0, errors: 0, p95_ms: 0, tokens: 0 };
  const err = s.runs ? s.errors / s.runs : 0;
  const col = !agent.enabled ? C.dim : err > .2 ? C.red : err > 0 ? C.amber : C.green;
  const wfs = agent.workflow_summary || { steps: [] };
  const g = agent.guardrails || {};
  const local = agent.provider === "local";

  const toggle = async () => {
    setMenu(null);
    try { await put(`/api/agents/${agent.name}`, { ...toConfig(agent), enabled: !agent.enabled }); toast(`${agent.name} ${agent.enabled ? "disabled" : "enabled"}`, "success"); refresh() }
    catch (e) { toast(e.message, "error") }
  };
  const remove = async () => {
    setMenu(null);
    if (!await confirm({ title: `Delete ${agent.name}?`, body: "The agent's configuration and workflow are removed. Past runs stay in the history.", ok: "Delete", danger: true })) return;
    try { await del(`/api/agents/${agent.name}`); toast(`${agent.name} deleted`, "success"); refresh() } catch (e) { toast(e.message, "error") }
  };

  return (
    <GlassCard accent={col} hover delay={delay} onClick={() => navigate(`/agents/${agent.name}`)} role="link" aria-label={`Open agent ${agent.name}`} tabIndex={0}
      onKeyDown={e => { if (e.key === "Enter" && e.target === e.currentTarget) navigate(`/agents/${agent.name}`) }}>
      <Stack direction="row" sx={{ alignItems: "flex-start", gap: 1 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
            <Box sx={{ width: 9, height: 9, borderRadius: 9, bgcolor: col, boxShadow: `0 0 10px ${col}`, flex: "none" }} />
            <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 15, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{agent.name}</Typography>
            {!agent.enabled && <Chip size="small" label="disabled" variant="outlined" />}
          </Stack>
          <Stack direction="row" sx={{ alignItems: "center", gap: .6, mt: .6, color: "text.secondary" }}>
            {local ? <Computer sx={{ fontSize: 14, color: C.green }} /> : <Cloud sx={{ fontSize: 14, color: C.blue }} />}
            <Mono sx={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{agent.model}</Mono>
          </Stack>
        </Box>
        <IconButton size="small" aria-label={`Actions for ${agent.name}`} onClick={e => { e.stopPropagation(); setMenu(e.currentTarget) }}><MoreVert fontSize="small" /></IconButton>
        <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)} onClick={e => e.stopPropagation()}>
          <MenuItem onClick={() => { setMenu(null); navigate(`/agents/${agent.name}`) }}><ListItemIcon><AccountTree fontSize="small" /></ListItemIcon>Workflow & runs</MenuItem>
          <MenuItem onClick={() => { setMenu(null); edit(agent) }}><ListItemIcon><Edit fontSize="small" /></ListItemIcon>Configure</MenuItem>
          <MenuItem onClick={toggle}><ListItemIcon><PowerSettingsNew fontSize="small" /></ListItemIcon>{agent.enabled ? "Disable" : "Enable"}</MenuItem>
          <MenuItem onClick={remove} sx={{ color: C.red }}><ListItemIcon><Delete fontSize="small" sx={{ color: C.red }} /></ListItemIcon>Delete</MenuItem>
        </Menu>
      </Stack>

      <Box sx={{ my: 1.6, p: 1, borderRadius: 2.5, bgcolor: "rgba(2,4,12,.4)", border: `1px solid ${C.line}` }}>
        <Typography variant="caption" component="div" sx={{ mb: .5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: wfs.error ? C.red : "text.secondary" }}>
          {wfs.error ? "Workflow has errors" : wfs.name}
        </Typography>
        <Pipeline steps={wfs.steps} compact />
      </Box>

      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 1 }}>
        {[["runs/h", num(s.runs)], ["errors", s.runs ? Math.round(err * 100) + "%" : "–"], ["p95", s.runs ? ms(s.p95_ms) : "–"], ["tokens", num(s.tokens)]].map(([l, v]) => (
          <Box key={l}><Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 14 }}>{v}</Typography><Typography variant="caption" sx={{ fontSize: 10.5 }}>{l}</Typography></Box>
        ))}
      </Box>

      <Stack direction="row" sx={{ gap: .7, alignItems: "center", mt: 1.5, flexWrap: "wrap" }}>
        <Tooltip title={g.privacy_mode && g.redact ? "Privacy mode and redaction on" : "Privacy protections partly off"}>
          <Chip size="small" icon={<Shield sx={{ fontSize: 13 }} />} label={g.privacy_mode && g.redact ? "private" : "open"} variant="outlined" sx={{ color: g.privacy_mode && g.redact ? C.green : C.amber, height: 22 }} />
        </Tooltip>
        {agent.schedule_seconds > 0 && <Chip size="small" icon={<Schedule sx={{ fontSize: 13 }} />} label={`${agent.schedule_seconds}s`} variant="outlined" sx={{ height: 22 }} />}
        {(agent.tools.length + agent.mcp_servers.length) > 0 && <Chip size="small" label={`${agent.tools.length} tools · ${agent.mcp_servers.length} mcp`} variant="outlined" sx={{ height: 22 }} />}
        {agent.tags.slice(0, 3).map(t => <Chip key={t} size="small" label={t} sx={{ height: 22, bgcolor: alpha(C.violet, .12), color: C.violet }} />)}
        <Box sx={{ flex: 1 }} />
        <Typography variant="caption" sx={{ fontSize: 10.5 }}>{s.last_run_at ? ago(s.last_run_at) : "no runs"}</Typography>
      </Stack>
    </GlassCard>
  );
}
