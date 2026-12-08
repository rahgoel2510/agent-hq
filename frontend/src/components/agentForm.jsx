import { Box, Stack, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import Cloud from "@mui/icons-material/Cloud";
import Computer from "@mui/icons-material/Computer";
import { C, MONO } from "../theme";
import { Dot } from "./ui";

/* pieces shared by the New agent wizard and the Configure dialog */

export const DEFAULTS = {
  provider: "openrouter", model: "", system_prompt: "You are a helpful agent.", tools: [], mcp_servers: [], workflow: "",
  temperature: 0.2, enabled: true, max_steps: 6, max_tokens: 0, timeout_s: 120, retries: 1, rpm_limit: 0, daily_token_budget: 0,
  schedule_seconds: 0, schedule_input: "", tags: [],
  guardrails: { privacy_mode: true, redact: true, pseudonymize: true, block_secrets: false, block_pii: false, deny_data_collection: true, zdr: false,
    pii_engine: "presidio", pii_threshold: 0.5, pii_entities: [] },
};
const KEYS = Object.keys(DEFAULTS);
export const toConfig = a => ({ ...Object.fromEntries(KEYS.map(k => [k, a[k] ?? DEFAULTS[k]])), guardrails: { ...DEFAULTS.guardrails, ...(a.guardrails || {}) } });

export const GUARDS = [
  { k: "privacy_mode", label: "Privacy mode", help: "Adds the data-privacy rule set to the system prompt of every model call: minimise data, never reveal secrets, ask before sharing, flag risky requests." },
  { k: "redact", label: "Redact sensitive data", help: "Masks secrets and the personal data found by the detector below before they reach the model, MCP servers, logs or the database. Every step's output is masked again before later steps read it." },
  { k: "pseudonymize", label: "Consistent placeholders", needs: "redact", help: "The same value always becomes the same placeholder for the whole run ([PERSON_1], [PERSON_2]), so models can still reason about who is who. The mapping is kept in memory and dropped when the run ends." },
  { k: "block_secrets", label: "Block inputs with secrets", help: "Refuses a run when its input contains an API key, token, private key or password, instead of masking it." },
  { k: "block_pii", label: "Block inputs with personal data", help: "Refuses a run when the detector below finds personal data (names, emails, phone, card or ID numbers) in its input, instead of masking it." },
  { k: "deny_data_collection", label: "Deny data collection", cloud: true, help: "OpenRouter only routes the request to providers that do not store or train on prompts." },
  { k: "zdr", label: "Zero data retention only", cloud: true, help: "OpenRouter only uses endpoints with a zero-data-retention policy. Fewer free models qualify, so runs may fail with no endpoint." },
];

/* 0-100: how much of the available protection is switched on, for the privacy meter */
export function privacyScore(g, provider, wfPrivacy) {
  const local = provider === "local";
  const redact = g.redact || wfPrivacy?.mask;
  const parts = [
    [20, g.privacy_mode], [25, redact], [10, redact && (wfPrivacy?.pseudonymize ?? g.pseudonymize)],
    [10, g.pii_engine === "presidio"], [10, g.block_secrets || redact],
    [15, local || g.deny_data_collection], [10, local || g.zdr],
  ];
  return parts.reduce((a, [w, on]) => a + (on ? w : 0), 0);
}

export function Field({ label, help, children }) {
  return (
    <Box>
      <Typography variant="overline" color="text.secondary" component="div" sx={{ mb: .5 }}>{label}</Typography>
      {children}
      {help && <Typography variant="caption" component="div" sx={{ mt: .5 }}>{help}</Typography>}
    </Box>
  );
}

export function ProviderPicker({ provs, value, onPick }) {
  return (
    <Box role="radiogroup" aria-label="Model provider" sx={{ display: "grid", gridTemplateColumns: { sm: "1fr 1fr" }, gap: 1.5 }}>
      {provs.map(p => {
        const on = value === p.id;
        return (
          <Box key={p.id} role="radio" aria-checked={on} tabIndex={0} onClick={() => onPick(p.id)} onKeyDown={e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onPick(p.id))}
            sx={{ p: 2, borderRadius: 3, cursor: "pointer", border: `1.5px solid ${on ? C.cyan : C.line2}`, bgcolor: on ? alpha(C.cyan, .07) : "transparent", transition: "all .2s", outline: "none", "&:focus-visible": { boxShadow: `0 0 0 3px ${alpha(C.cyan, .3)}` } }}>
            <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
              {p.private ? <Computer sx={{ color: C.green }} /> : <Cloud sx={{ color: C.blue }} />}
              <Typography sx={{ fontWeight: 700, flex: 1 }}>{p.label}</Typography>
              <Dot color={p.up ? C.green : C.red} />
            </Stack>
            <Typography variant="caption" component="div" sx={{ mt: .8 }}>
              {p.private ? "Private: prompts never leave this machine. Runs on Ollama or another OpenAI-compatible local server." : `Cloud: free models only${p.key_set ? "" : " · no API key set (Settings)"}. Prompts go to OpenRouter and its upstream provider.`}
            </Typography>
            <Typography variant="caption" component="div" sx={{ mt: .5, fontFamily: MONO, color: p.up ? C.green : C.red }}>{p.up ? `${p.models.length} models available` : (p.error || "unreachable")}</Typography>
          </Box>
        );
      })}
    </Box>
  );
}
