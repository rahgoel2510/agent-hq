import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Autocomplete, Box, Button, Chip, CircularProgress, Collapse, Dialog, FormControlLabel, IconButton, Slider, Stack, Switch, TextField, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { AnimatePresence, motion } from "motion/react";
import Close from "@mui/icons-material/Close";
import Bolt from "@mui/icons-material/Bolt";
import Psychology from "@mui/icons-material/Psychology";
import AltRoute from "@mui/icons-material/AltRoute";
import Autorenew from "@mui/icons-material/Autorenew";
import Functions from "@mui/icons-material/Functions";
import Policy from "@mui/icons-material/Policy";
import LinkIcon from "@mui/icons-material/Link";
import HealthAndSafety from "@mui/icons-material/HealthAndSafety";
import AccountTree from "@mui/icons-material/AccountTree";
import RocketLaunch from "@mui/icons-material/RocketLaunch";
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import Shield from "@mui/icons-material/Shield";
import ArrowForward from "@mui/icons-material/ArrowForward";
import ArrowBack from "@mui/icons-material/ArrowBack";
import Check from "@mui/icons-material/Check";
import Lock from "@mui/icons-material/Lock";
import LockOpen from "@mui/icons-material/LockOpen";
import Cloud from "@mui/icons-material/Cloud";
import Computer from "@mui/icons-material/Computer";
import Build from "@mui/icons-material/Build";
import Hub from "@mui/icons-material/Hub";
import PlayArrow from "@mui/icons-material/PlayArrow";
import DataObject from "@mui/icons-material/DataObject";
import Keyboard from "@mui/icons-material/Keyboard";
import Public from "@mui/icons-material/Public";
import Inventory2 from "@mui/icons-material/Inventory2";
import Tune from "@mui/icons-material/Tune";
import RestartAlt from "@mui/icons-material/RestartAlt";
import Visibility from "@mui/icons-material/Visibility";
import { C, MONO } from "../theme";
import { get, post, put } from "../api";
import { useData, useRoute, useToast } from "../store";
import { DEFAULTS, Field, GUARDS, ProviderPicker, privacyScore, toConfig } from "./agentForm";
import ModelPicker from "./ModelPicker";
import PiiPanel from "./PiiPanel";
import YamlEditor from "./YamlEditor";
import JobGraph, { condLabel } from "./JobGraph";

/* The New agent wizard: blueprint -> brain -> workflow -> privacy -> launch */

const STEPS = [
  { k: "blueprint", label: "Blueprint", Icon: AutoAwesome, hint: "Pick a working workflow to start from" },
  { k: "brain", label: "Brain", Icon: Psychology, hint: "Name, model, instructions and tools" },
  { k: "workflow", label: "Workflow", Icon: AccountTree, hint: "Steps, branches, loops and reasoning in YAML" },
  { k: "privacy", label: "Privacy", Icon: Shield, hint: "How data is masked at every step" },
  { k: "launch", label: "Launch", Icon: RocketLaunch, hint: "Review, preview the masking and create" },
];
const TPL_ICON = { bolt: Bolt, psychology: Psychology, alt_route: AltRoute, autorenew: Autorenew, functions: Functions, policy: Policy, link: LinkIcon, health_and_safety: HealthAndSafety };
const CAT = { Starter: C.blue, Reasoning: C.violet, Logic: C.cyan, Agentic: C.amber, Privacy: C.magenta };
const FEATURES = {
  reasoning: { label: "Reasoning", color: C.violet, Icon: Psychology },
  json: { label: "Structured JSON", color: C.cyan, Icon: DataObject },
  branching: { label: "Branching", color: C.blue, Icon: AltRoute },
  loop: { label: "Self-correcting loop", color: C.amber, Icon: Autorenew },
  tools: { label: "Tools", color: C.green, Icon: Build },
  privacy: { label: "Pseudonymised", color: C.magenta, Icon: Lock },
};
const CHEATS = [
  ["${{ input }}", "the run's input (already masked)"],
  ["${{ steps.plan.output }}", "an earlier step's answer (masked)"],
  ["${{ steps.triage.json.category }}", "a field of a format: json answer"],
  ["${{ env.tone }}", "a constant from env:"],
  ["${{ attempt }}", "1, 2, 3… inside a step with until:"],
  ["if: ${{ steps.a.json.score >= 8 && contains(input, 'refund') }}", "run only when true (needs earlier steps to pass)"],
  ["if: failure()   ·   if: always()", "recover from, or run after, failures"],
  ["until: ${{ steps.draft.json.score >= 8 }}  +  max-attempts: 3", "repeat a step until it is good enough"],
  ["with: { reasoning: high, format: json, temperature: 0 }", "how a model step thinks and answers"],
  ["privacy: { mask: true, pseudonymize: true, local-only: true }", "tighten privacy for this workflow"],
];
const featuresOf = steps => {
  const f = new Set();
  steps.forEach(s => {
    if (s.reasoning && s.reasoning !== "none") f.add("reasoning");
    if (s.format === "json") f.add("json");
    if (s.until) f.add("loop");
    if (s.if && s.if !== "success()") f.add("branching");
    if (s.kind === "tool" || s.kind === "agent" || s.kind === "mcp") f.add("tools");
  });
  return [...f];
};

function FeatureChip({ f, size = "small" }) {
  const m = FEATURES[f];
  if (!m) return null;
  return <Chip size={size} icon={<m.Icon sx={{ fontSize: "14px !important", color: `${m.color} !important` }} />} label={m.label} variant="outlined"
    sx={{ borderColor: alpha(m.color, .4), color: m.color, bgcolor: alpha(m.color, .06), height: 22, "& .MuiChip-label": { px: .8, fontSize: 11 } }} />;
}

function KindIcon({ s, size = 13 }) {
  const I = s.kind === "agent" ? Hub : s.kind === "llm" ? (s.reasoning && s.reasoning !== "none" ? Psychology : AutoAwesome) : s.kind === "mcp" ? Public : Build;
  const col = s.kind === "agent" ? C.cyan : s.kind === "llm" ? C.violet : s.kind === "mcp" ? C.amber : C.green;
  return <I sx={{ fontSize: size, color: col }} />;
}

/* step pills in a row, branches tinted, for the blueprint cards */
function MiniChain({ steps }) {
  return (
    <Stack direction="row" sx={{ flexWrap: "wrap", alignItems: "center", gap: .5, rowGap: .6 }}>
      {steps.map((s, i) => {
        const cond = s.if && s.if !== "success()";
        return (
          <Stack key={s.id} direction="row" sx={{ alignItems: "center", gap: .5 }}>
            {i > 0 && <Box sx={{ width: 8, height: 1.5, bgcolor: C.line2 }} />}
            <Tooltip title={`${s.name}${cond ? ` · if ${condLabel(s.if)}` : ""}${s.until ? ` · until ${condLabel(s.until)}` : ""}`}>
              <Stack direction="row" sx={{ alignItems: "center", gap: .4, px: .7, py: .2, borderRadius: 5, border: `1px ${cond ? "dashed" : "solid"} ${cond ? alpha(C.violet, .5) : C.line2}`, bgcolor: "rgba(2,4,12,.45)" }}>
                <KindIcon s={s} />
                <Box component="span" sx={{ fontFamily: MONO, fontSize: 10.5, color: cond ? C.violet : C.dim }}>{s.id}</Box>
                {s.until && <Autorenew sx={{ fontSize: 11, color: C.amber }} />}
              </Stack>
            </Tooltip>
          </Stack>
        );
      })}
    </Stack>
  );
}

function Stepper({ step, maxOk, onGo }) {
  return (
    <Stack direction="row" sx={{ alignItems: "center", px: { xs: 1, sm: 3 }, py: 1.5, gap: { xs: .5, sm: 1 } }}>
      {STEPS.map((st, i) => {
        const done = i < step, active = i === step, can = i <= maxOk + 1 && i !== step;
        return (
          <Stack key={st.k} direction="row" sx={{ alignItems: "center", flex: i < STEPS.length - 1 ? 1 : "none", gap: { xs: .5, sm: 1 } }}>
            <Stack direction="row" component="button" onClick={can ? () => onGo(i) : undefined} aria-current={active ? "step" : undefined} disabled={!can && !active}
              sx={{ all: "unset", display: "flex", alignItems: "center", gap: 1, cursor: can ? "pointer" : "default", borderRadius: 5, pr: 1, "&:focus-visible": { boxShadow: `0 0 0 2px ${C.cyan}` } }}>
              <Box sx={{ position: "relative", width: 34, height: 34, borderRadius: "50%", display: "grid", placeItems: "center", flex: "none",
                bgcolor: done ? alpha(C.green, .15) : active ? alpha(C.cyan, .16) : "rgba(2,4,12,.5)", border: `1.5px solid ${done ? C.green : active ? C.cyan : C.line2}`, transition: "all .3s" }}>
                {active && <Box component={motion.div} layoutId="wiz-glow" sx={{ position: "absolute", inset: -5, borderRadius: "50%", boxShadow: `0 0 18px ${alpha(C.cyan, .55)}` }} />}
                {done ? <Check sx={{ fontSize: 18, color: C.green }} /> : <st.Icon sx={{ fontSize: 18, color: active ? C.cyan : C.dim }} />}
              </Box>
              <Box sx={{ display: { xs: active ? "block" : "none", md: "block" } }}>
                <Typography sx={{ fontSize: 13, fontWeight: 700, color: active ? C.text : done ? alpha(C.text, .8) : C.dim, lineHeight: 1.2 }}>{st.label}</Typography>
                <Typography sx={{ fontSize: 10.5, color: C.dim, display: { xs: "none", lg: "block" } }}>Step {i + 1}</Typography>
              </Box>
            </Stack>
            {i < STEPS.length - 1 && <Box sx={{ flex: 1, height: 2, borderRadius: 1, bgcolor: C.line, position: "relative", overflow: "hidden", minWidth: 12 }}>
              <Box component={motion.div} initial={false} animate={{ width: done ? "100%" : "0%" }} transition={{ duration: .45 }} sx={{ position: "absolute", inset: 0, bgcolor: C.green }} />
            </Box>}
          </Stack>
        );
      })}
    </Stack>
  );
}

function Meter({ score }) {
  const r = 46, c = 2 * Math.PI * r;
  const col = score >= 80 ? C.green : score >= 55 ? C.amber : C.red;
  return (
    <Box sx={{ position: "relative", width: 120, height: 120, flex: "none" }}>
      <svg width="120" height="120" viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r={r} fill="none" stroke={C.line} strokeWidth="10" />
        <motion.circle cx="60" cy="60" r={r} fill="none" stroke={col} strokeWidth="10" strokeLinecap="round" transform="rotate(-90 60 60)"
          strokeDasharray={c} initial={false} animate={{ strokeDashoffset: c * (1 - score / 100) }} transition={{ duration: .6 }} style={{ filter: `drop-shadow(0 0 6px ${alpha(col, .6)})` }} />
      </svg>
      <Stack sx={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center" }} role="img" aria-label={`Privacy score ${score} of 100`}>
        <Typography sx={{ fontFamily: MONO, fontSize: 28, fontWeight: 800, color: col, lineHeight: 1 }}>{score}</Typography>
        <Typography sx={{ fontSize: 10.5, color: C.dim }}>{score >= 80 ? "strong" : score >= 55 ? "fair" : "weak"}</Typography>
      </Stack>
    </Box>
  );
}

/* where data goes at each step, and whether it is masked on the way */
function DataFlow({ steps, provider, provLabel, masked, pseudo, engine, mcpOn }) {
  const egress = s => s.kind === "tool" ? { label: "This machine", Icon: Computer, color: C.green }
    : s.kind === "mcp" ? { label: "External MCP server", Icon: Public, color: C.amber }
      : provider === "local" ? { label: "Local model", Icon: Computer, color: C.green } : { label: `Cloud model · ${provLabel}`, Icon: Cloud, color: C.blue };
  const Node = ({ icon: I, title, sub, color, children, delay }) => (
    <Box component={motion.div} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay }}
      sx={{ flex: "none", width: 170, p: 1.3, borderRadius: 2.5, bgcolor: "#121733", border: `1px solid ${alpha(color, .45)}`, boxShadow: `0 8px 22px -16px ${color}` }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: .8, mb: .5 }}>
        <I sx={{ fontSize: 17, color }} />
        <Typography noWrap sx={{ fontSize: 12.5, fontWeight: 700, flex: 1 }}>{title}</Typography>
      </Stack>
      <Typography sx={{ fontSize: 10.5, color: C.dim, lineHeight: 1.4 }}>{sub}</Typography>
      {children}
    </Box>
  );
  const Link = ({ i }) => (
    <Stack sx={{ alignItems: "center", justifyContent: "center", flex: "none", width: 44, gap: .2 }}>
      {masked ? <Lock sx={{ fontSize: 13, color: C.green }} /> : <LockOpen sx={{ fontSize: 13, color: C.red }} />}
      <Box sx={{ width: "100%", height: 2, position: "relative", bgcolor: alpha(masked ? C.green : C.red, .25), overflow: "hidden", borderRadius: 1 }}>
        <Box component={motion.div} animate={{ x: ["-100%", "220%"] }} transition={{ duration: 1.6, repeat: Infinity, delay: i * .2, ease: "linear" }}
          sx={{ position: "absolute", top: 0, width: "45%", height: "100%", bgcolor: masked ? C.green : C.red }} />
      </Box>
    </Stack>
  );
  return (
    <Box sx={{ overflowX: "auto", pb: 1 }}>
      <Stack direction="row" sx={{ alignItems: "stretch", minWidth: "min-content", py: .5 }}>
        <Node icon={Keyboard} title="Your input" sub="Typed in, sent by the API, CLI or a schedule" color={C.dim} delay={0} />
        <Link i={0} />
        <Node icon={Shield} title="Scan & mask" color={masked ? C.green : C.red} delay={.05}
          sub={masked ? `${engine === "presidio" ? "Presidio + secret patterns" : "Secret and PII patterns"}${pseudo ? ", consistent [TYPE_n] placeholders" : ""}` : "Redaction is off: the raw input goes to every step"} />
        {steps.map((s, i) => {
          const e = egress(s);
          return [
            <Link key={`l${s.id}`} i={i + 1} />,
            <Node key={s.id} icon={e.Icon} title={s.name} color={e.color} delay={.08 + i * .05} sub={e.label + (s.kind === "agent" && mcpOn ? " + MCP tools" : "")}>
              <Stack direction="row" sx={{ alignItems: "center", gap: .5, mt: .7 }}>
                <KindIcon s={s} size={12} />
                <Box component="span" sx={{ fontFamily: MONO, fontSize: 10, color: C.dim }}>{s.uses}</Box>
              </Stack>
              <Typography sx={{ fontSize: 10, mt: .4, color: masked ? C.green : C.red }}>{masked ? "sees masked data · output re-masked" : "sees raw data"}</Typography>
            </Node>,
          ];
        })}
        <Link i={steps.length + 1} />
        <Node icon={Inventory2} title="Output & logs" color={masked ? C.green : C.red} delay={.1 + steps.length * .05}
          sub={masked ? "Stored masked. The placeholder map is dropped when the run ends." : "Stored as the model wrote it"} />
      </Stack>
    </Box>
  );
}

/* masked text with placeholders picked out */
function MaskedText({ text }) {
  const parts = String(text).split(/(\[[A-Z][A-Z0-9_]*\])/g);
  return parts.map((p, i) => /^\[[A-Z][A-Z0-9_]*\]$/.test(p)
    ? <Box key={i} component="span" sx={{ px: .5, mx: .1, borderRadius: .7, bgcolor: alpha(C.magenta, .14), color: C.magenta, border: `1px solid ${alpha(C.magenta, .35)}`, fontWeight: 700 }}>{p}</Box>
    : <span key={i}>{p}</span>);
}

const slide = { enter: d => ({ opacity: 0, x: d * 40 }), center: { opacity: 1, x: 0 }, exit: d => ({ opacity: 0, x: d * -40 }) };
const pre = { p: 1.5, borderRadius: 2, bgcolor: "rgba(2,4,12,.7)", border: `1px solid ${C.line}`, fontFamily: MONO, fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.9 };

export default function AgentWizard({ onClose }) {
  const { refresh, agents } = useData();
  const { navigate } = useRoute();
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [templates, setTemplates] = useState([]);
  const [snippets, setSnippets] = useState([]);
  const [cat, setCat] = useState("All");
  const [tpl, setTpl] = useState(null);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [cfg, setCfg] = useState(() => toConfig({}));
  const [yaml, setYaml] = useState("");
  const [val, setVal] = useState({ ok: false, errors: [], steps: [] });
  const [checking, setChecking] = useState(false);
  const [sample, setSample] = useState("");
  const [preview, setPreview] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [provs, setProvs] = useState([]);
  const [tools, setTools] = useState([]);
  const [mcp, setMcp] = useState([]);
  const [cheats, setCheats] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const scroller = useRef(null);
  useEffect(() => { scroller.current?.scrollTo({ top: 0 }) }, [step]);
  const set = (k, v) => setCfg(c => ({ ...c, [k]: v }));
  const setG = (k, v) => setCfg(c => ({ ...c, guardrails: { ...c.guardrails, [k]: v } }));

  useEffect(() => {
    get("/api/workflow/templates").then(setTemplates).catch(e => setErr(e.message));
    get("/api/workflow/snippets").then(setSnippets).catch(() => {});
    get("/api/providers").then(p => {
      setProvs(p);
      setCfg(c => c.model ? c : { ...c, model: c.provider === "openrouter" ? "openrouter/free" : p.find(x => x.id === c.provider)?.models?.[0] || "" });
    }).catch(e => setErr(e.message));
    get("/api/tools").then(setTools).catch(() => {});
    get("/api/mcp").then(setMcp).catch(() => {});
  }, []);

  // live validation of the YAML against the chosen provider, debounced
  useEffect(() => {
    if (!yaml) return;
    setChecking(true);
    const t = setTimeout(async () => {
      try {
        const r = await post("/api/workflow/validate", { yaml, provider: cfg.provider });
        setVal(r.ok ? { ...r, errors: [] } : { ok: false, errors: r.errors, steps: [] });
      } catch (e) { setVal({ ok: false, errors: [{ msg: e.message }], steps: [] }) } finally { setChecking(false) }
    }, 350);
    return () => clearTimeout(t);
  }, [yaml, cfg.provider]);

  const suggest = t => {
    const base = t.id.replace(/_/g, "-");
    let n = base, i = 2;
    while (agents.some(a => a.name === n)) n = `${base}-${i++}`;
    return n;
  };
  const choose = t => {
    setTpl(t); setYaml(t.yaml); setSample(t.sample || ""); setPreview(null);
    setCfg(c => ({ ...c, tools: t.tools || [], system_prompt: t.system || DEFAULTS.system_prompt }));
    if (!nameTouched) setName(suggest(t));
  };
  const pickProvider = pid => {
    const p = provs.find(x => x.id === pid);
    setCfg(c => ({ ...c, provider: pid, model: pid === "openrouter" ? "openrouter/free" : p?.models?.[0] || "" }));
  };

  const nameErr = !name ? "Give the agent a name" : !/^[a-z0-9_-]{1,40}$/.test(name) ? "Use a-z, 0-9, _ or -, up to 40 characters" : agents.some(a => a.name === name) ? "An agent with this name exists" : "";
  const okAt = [!!tpl, !nameErr && !!cfg.model, val.ok && !checking, true, true];
  const maxOk = okAt.findIndex(x => !x) === -1 ? STEPS.length - 1 : okAt.findIndex(x => !x) - 1;
  const go = i => { if (i > step && !okAt.slice(0, i).every(Boolean)) return; setDir(i > step ? 1 : -1); setStep(i) };
  const next = () => {
    const why = [!tpl && "Pick a blueprint to continue", nameErr || (!cfg.model && "Pick a model"), !val.ok && (checking ? "Checking the workflow…" : "Fix the workflow errors first")][step];
    if (why) { setErr(why); return }
    setErr(""); go(step + 1);
  };

  const wfPriv = val.privacy || tpl?.privacy || {};
  const masked = !!(cfg.guardrails.redact || wfPriv.mask);
  const pseudo = masked && (wfPriv.pseudonymize ?? cfg.guardrails.pseudonymize);
  const score = privacyScore(cfg.guardrails, cfg.provider, wfPriv);
  const prov = provs.find(p => p.id === cfg.provider);
  const steps = val.ok ? val.steps : tpl?.steps || [];
  const feats = useMemo(() => [...new Set([...featuresOf(steps), ...(wfPriv.pseudonymize || wfPriv.mask ? ["privacy"] : [])])], [steps, wfPriv]);
  const agentSteps = steps.some(s => s.kind === "agent");
  const cats = ["All", ...new Set(templates.map(t => t.category))];

  const insert = sn => {
    let body = sn.yaml;
    const id = body.match(/id: ([\w-]+)/)?.[1];
    if (id && new RegExp(`id: ${id}\\b`).test(yaml)) {
      let n = 2;
      while (new RegExp(`id: ${id}${n}\\b`).test(yaml)) n++;
      body = body.replace(`id: ${id}`, `id: ${id}${n}`);
    }
    if (sn.top) {
      const key = body.split(":")[0];
      if (new RegExp(`^${key}:`, "m").test(yaml)) { toast(`The workflow already has a ${key}: block`, "info"); return }
      setYaml(/^steps:/m.test(yaml) ? yaml.replace(/^steps:/m, body + "steps:") : body + yaml);
    } else setYaml((yaml.endsWith("\n") ? yaml : yaml + "\n") + "\n" + body);
    toast(`Added ${sn.name.toLowerCase()}`, "success");
  };

  const runPreview = async () => {
    if (!sample.trim()) return;
    setPreviewing(true);
    try {
      const ents = wfPriv.entities?.length ? [...new Set([...(cfg.guardrails.pii_entities || []), ...wfPriv.entities])] : cfg.guardrails.pii_entities;
      setPreview(await post("/api/privacy/analyze", { text: sample, pii_engine: cfg.guardrails.pii_engine, pii_threshold: cfg.guardrails.pii_threshold, pii_entities: ents, pseudonymize: !!pseudo }));
    } catch (e) { toast(e.message, "error") } finally { setPreviewing(false) }
  };

  const create = async runIt => {
    setErr("");
    if (nameErr) { go(1); setErr(nameErr); return }
    if (!val.ok) { go(2); setErr("Fix the workflow errors first"); return }
    setBusy(true);
    try {
      await put(`/api/agents/${encodeURIComponent(name)}`, { ...cfg, workflow: yaml });
      await refresh();
      toast(`Agent ${name} created`, "success");
      if (runIt && sample.trim()) {
        const r = await post(`/api/agents/${encodeURIComponent(name)}/run`, { input: sample, debug: false, wait: false });
        onClose(); navigate(`/runs/${r.id}`);
      } else { onClose(); navigate(`/agents/${name}`) }
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  };

  const card = { p: 2, borderRadius: 3, border: `1px solid ${C.line}`, bgcolor: "rgba(10,13,30,.55)" };
  const H = ({ children, sub }) => <Box sx={{ mb: 2 }}><Typography variant="h5" sx={{ fontWeight: 800, letterSpacing: -.3 }}>{children}</Typography>{sub && <Typography variant="body2" sx={{ color: "text.secondary", mt: .4 }}>{sub}</Typography>}</Box>;

  const pages = [
    /* 1 · blueprint */
    <Box key="bp">
      <H sub="Every blueprint is a complete YAML workflow that runs as is. You can change all of it in step 3.">What should your agent do?</H>
      <Stack direction="row" sx={{ gap: 1, mb: 2, flexWrap: "wrap" }}>
        {cats.map(c => <Chip key={c} label={c} clickable onClick={() => setCat(c)} variant={cat === c ? "filled" : "outlined"}
          sx={cat === c ? { bgcolor: alpha(CAT[c] || C.cyan, .18), color: CAT[c] || C.cyan, borderColor: "transparent" } : {}} />)}
      </Stack>
      {!templates.length && <CircularProgress size={22} />}
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(270px, 1fr))", gap: 1.6 }}>
        {templates.filter(t => cat === "All" || t.category === cat).map((t, i) => {
          const sel = tpl?.id === t.id, col = CAT[t.category] || C.cyan, I = TPL_ICON[t.icon] || Bolt;
          return (
            <Box key={t.id} component={motion.button} type="button" layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * .04 }} whileHover={{ y: -3 }}
              onClick={() => choose(t)} onDoubleClick={() => { choose(t); setDir(1); setStep(1) }} aria-pressed={sel}
              sx={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "flex", flexDirection: "column", gap: 1.1, p: 2, borderRadius: 3, position: "relative", overflow: "hidden",
                bgcolor: sel ? alpha(col, .08) : "rgba(10,13,30,.6)", border: `1.5px solid ${sel ? col : C.line}`, boxShadow: sel ? `0 0 0 3px ${alpha(col, .15)}, 0 18px 40px -24px ${col}` : "none", transition: "border-color .2s, box-shadow .2s, background .2s",
                "&:hover": { borderColor: alpha(col, .6) }, "&:focus-visible": { boxShadow: `0 0 0 3px ${alpha(col, .45)}` } }}>
              <Box sx={{ position: "absolute", right: -30, top: -30, width: 110, height: 110, borderRadius: "50%", background: `radial-gradient(${alpha(col, .22)}, transparent 70%)`, pointerEvents: "none" }} />
              <Stack direction="row" sx={{ alignItems: "center", gap: 1.2 }}>
                <Box sx={{ width: 40, height: 40, borderRadius: 2.5, display: "grid", placeItems: "center", bgcolor: alpha(col, .14), border: `1px solid ${alpha(col, .35)}` }}>
                  <I sx={{ color: col, fontSize: 22 }} />
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 750, fontSize: 15 }}>{t.name}</Typography>
                  <Typography sx={{ fontSize: 11, color: col, fontWeight: 600, letterSpacing: .4, textTransform: "uppercase" }}>{t.category} · {t.steps?.length} steps</Typography>
                </Box>
                {sel && <Box component={motion.div} initial={{ scale: 0 }} animate={{ scale: 1 }} sx={{ width: 22, height: 22, borderRadius: "50%", bgcolor: col, display: "grid", placeItems: "center" }}><Check sx={{ fontSize: 15, color: "#05060d" }} /></Box>}
              </Stack>
              <Typography sx={{ fontSize: 12.5, color: "text.secondary", lineHeight: 1.5, minHeight: 56 }}>{t.description}</Typography>
              <Stack direction="row" sx={{ gap: .6, flexWrap: "wrap" }}>{(t.features || []).map(f => <FeatureChip key={f} f={f} />)}</Stack>
              <Box sx={{ pt: 1, borderTop: `1px dashed ${C.line}` }}><MiniChain steps={t.steps || []} /></Box>
            </Box>
          );
        })}
      </Box>
    </Box>,

    /* 2 · brain */
    <Box key="brain">
      <H sub="Who the agent is, which model thinks for it and which tools its agent steps may call.">Give it a brain</H>
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1fr 1fr" }, gap: 3 }}>
        <Stack sx={{ gap: 2.5 }}>
          <Field label="Name" help="Lowercase id for URLs, the CLI and metrics. It can't be changed later.">
            <TextField value={name} autoFocus onChange={e => { setName(e.target.value.toLowerCase()); setNameTouched(true) }} error={!!name && !!nameErr} helperText={name && nameErr} placeholder="research-bot" slotProps={{ htmlInput: { "aria-label": "Agent name" } }} />
          </Field>
          <Field label="Tags" help="Up to 8 labels for grouping and filtering.">
            <Autocomplete multiple freeSolo options={[]} value={cfg.tags} onChange={(_, v) => set("tags", v.map(t => t.trim()).filter(Boolean).slice(0, 8))} renderInput={p => <TextField {...p} placeholder="type and press Enter" />} />
          </Field>
          <Field label="Instructions (system prompt)" help="Used by every model step unless a step sets with.system. The privacy rule set is added in front when privacy mode is on.">
            <TextField multiline minRows={5} maxRows={12} value={cfg.system_prompt} onChange={e => set("system_prompt", e.target.value)} slotProps={{ htmlInput: { maxLength: 8000, "aria-label": "System prompt", style: { fontFamily: MONO, fontSize: 12.5 } } }} />
          </Field>
        </Stack>
        <Stack sx={{ gap: 2.5 }}>
          <Field label="Where it thinks"><ProviderPicker provs={provs} value={cfg.provider} onPick={pickProvider} /></Field>
          <Field label="Model" help="Steps can override it with with.model, and pick their own reasoning effort."><ModelPicker provider={cfg.provider} value={cfg.model} onChange={v => set("model", v)} /></Field>
          <Field label={`Default temperature · ${cfg.temperature}`} help="Lower is focused and repeatable. Steps can set their own with.temperature.">
            <Slider value={cfg.temperature} min={0} max={2} step={0.05} onChange={(_, v) => set("temperature", v)} aria-label="Temperature" sx={{ maxWidth: 380 }} />
          </Field>
        </Stack>
      </Box>
      <Box sx={{ ...card, mt: 3 }}>
        <Stack direction="row" sx={{ alignItems: "center", gap: 1, mb: 1 }}>
          <Build sx={{ fontSize: 18, color: C.green }} />
          <Typography sx={{ fontWeight: 700 }}>Tools for agent steps</Typography>
          {!agentSteps && <Chip size="small" label="this workflow has no agent step" variant="outlined" sx={{ ml: "auto" }} />}
        </Stack>
        <Typography variant="caption" component="div" sx={{ mb: 1.2 }}>An <Box component="code" sx={{ fontFamily: MONO }}>agent</Box> step decides by itself which of these to call. <Box component="code" sx={{ fontFamily: MONO }}>tool/…</Box> steps run their tool directly and need nothing here.</Typography>
        <Stack direction="row" sx={{ flexWrap: "wrap", gap: 1 }}>
          {tools.map(t => {
            const on = cfg.tools.includes(t.name);
            return <Tooltip key={t.name} title={t.description}><Chip label={t.name} clickable color={on ? "primary" : "default"} variant={on ? "filled" : "outlined"} icon={on ? <Check /> : undefined}
              onClick={() => set("tools", on ? cfg.tools.filter(x => x !== t.name) : [...cfg.tools, t.name])} aria-pressed={on} /></Tooltip>;
          })}
          {mcp.map(m => {
            const on = cfg.mcp_servers.includes(m.name);
            return <Chip key={`m-${m.name}`} label={`MCP · ${m.name}`} clickable color={on ? "secondary" : "default"} variant={on ? "filled" : "outlined"} disabled={!m.enabled && !on}
              onClick={() => set("mcp_servers", on ? cfg.mcp_servers.filter(x => x !== m.name) : [...cfg.mcp_servers, m.name])} aria-pressed={on} />;
          })}
        </Stack>
      </Box>
    </Box>,

    /* 3 · workflow */
    <Box key="wf">
      <H sub="Each step is a model call, a tool or an agent loop. Add logic with if:, loops with until:, and reasoning or JSON answers with with:.">Design the workflow</H>
      <Box sx={{ display: "grid", gridTemplateColumns: { lg: "minmax(0,1.1fr) minmax(0,1fr)" }, gap: 2.5, alignItems: "start" }}>
        <Box>
          <Stack direction="row" sx={{ gap: .8, flexWrap: "wrap", mb: 1.2, alignItems: "center" }}>
            <Typography variant="overline" sx={{ color: "text.secondary", mr: .5 }}>Insert</Typography>
            {snippets.map(sn => <Tooltip key={sn.id} title={sn.description}><Chip size="small" label={sn.name} clickable onClick={() => insert(sn)} variant="outlined"
              icon={{ reasoning: <Psychology />, json: <DataObject />, branch: <AltRoute />, loop: <Autorenew />, agent: <Hub />, tool: <Build />, fallback: <HealthAndSafety />, privacy: <Lock />, env: <Tune /> }[sn.id]} /></Tooltip>)}
          </Stack>
          <YamlEditor value={yaml} onChange={setYaml} errors={val.errors} minRows={16} />
          <Stack direction="row" sx={{ mt: 1, gap: 1, alignItems: "center", flexWrap: "wrap" }}>
            {checking ? <Chip size="small" icon={<CircularProgress size={12} />} label="checking" />
              : val.ok ? <Chip size="small" color="success" variant="outlined" icon={<Check />} label={`valid · ${val.steps.length} steps`} />
                : <Chip size="small" color="error" variant="outlined" label={`${val.errors.length} problem${val.errors.length === 1 ? "" : "s"}`} />}
            <Button size="small" startIcon={<RestartAlt />} onClick={() => tpl && setYaml(tpl.yaml)} disabled={!tpl || yaml === tpl.yaml}>Reset to blueprint</Button>
            <Button size="small" onClick={() => setCheats(c => !c)}>{cheats ? "Hide" : "Show"} expression cheatsheet</Button>
          </Stack>
          {!val.ok && !checking && val.errors.length > 0 && <Alert severity="error" variant="outlined" sx={{ mt: 1.2 }}>
            {val.errors.slice(0, 6).map((e, i) => <div key={i}>{e.line ? <b>line {e.line}: </b> : null}{e.msg}</div>)}
          </Alert>}
          <Collapse in={cheats}>
            <Box sx={{ ...card, mt: 1.2, p: 1.5 }}>
              {CHEATS.map(([code, what]) => (
                <Box key={code} sx={{ display: "grid", gridTemplateColumns: { sm: "minmax(0,1.3fr) minmax(0,1fr)" }, gap: 1, py: .6, borderBottom: `1px solid ${C.line}`, "&:last-child": { borderBottom: 0 } }}>
                  <Box component="code" sx={{ fontFamily: MONO, fontSize: 11.5, color: C.cyan, wordBreak: "break-word" }}>{code}</Box>
                  <Typography sx={{ fontSize: 12, color: "text.secondary" }}>{what}</Typography>
                </Box>
              ))}
            </Box>
          </Collapse>
        </Box>
        <Stack sx={{ gap: 1.5 }}>
          <JobGraph steps={steps} name={val.name || tpl?.name} on={val.on} maxHeight={380} />
          <Box sx={card}>
            <Typography variant="overline" sx={{ color: "text.secondary" }}>How it runs</Typography>
            {steps.map((s, i) => {
              const cond = s.if && s.if !== "success()";
              return (
                <Stack key={s.id} direction="row" sx={{ gap: 1.2, py: .8, alignItems: "flex-start", borderTop: i ? `1px solid ${C.line}` : 0 }}>
                  <Box sx={{ width: 22, height: 22, flex: "none", borderRadius: "50%", display: "grid", placeItems: "center", fontSize: 11, fontFamily: MONO, bgcolor: "rgba(2,4,12,.6)", border: `1px solid ${C.line2}`, color: C.dim }}>{i + 1}</Box>
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Stack direction="row" sx={{ alignItems: "center", gap: .7, flexWrap: "wrap" }}>
                      <KindIcon s={s} size={15} />
                      <Typography sx={{ fontSize: 13, fontWeight: 650 }}>{s.name}</Typography>
                      <Box component="code" sx={{ fontFamily: MONO, fontSize: 10.5, color: C.dim }}>{s.uses}</Box>
                    </Stack>
                    <Stack direction="row" sx={{ gap: .5, flexWrap: "wrap", mt: .4 }}>
                      {cond && <Chip size="small" label={`if ${condLabel(s.if)}`} sx={{ height: 20, fontFamily: MONO, fontSize: 10.5, color: /failure|always|cancelled/.test(s.if) ? C.amber : C.violet, bgcolor: alpha(C.violet, .08) }} />}
                      {s.until && <Chip size="small" icon={<Autorenew sx={{ fontSize: "13px !important" }} />} label={`until ${condLabel(s.until)} · max ${s.max_attempts}`} sx={{ height: 20, fontFamily: MONO, fontSize: 10.5, color: C.amber, bgcolor: alpha(C.amber, .08) }} />}
                      {s.reasoning && s.reasoning !== "none" && <Chip size="small" label={`reasoning ${s.reasoning}`} sx={{ height: 20, fontSize: 10.5, color: C.violet, bgcolor: alpha(C.violet, .08) }} />}
                      {s.format === "json" && <Chip size="small" label="JSON answer" sx={{ height: 20, fontSize: 10.5, color: C.cyan, bgcolor: alpha(C.cyan, .08) }} />}
                      {s.continue_on_error && <Chip size="small" label="continue on error" sx={{ height: 20, fontSize: 10.5 }} />}
                    </Stack>
                  </Box>
                </Stack>
              );
            })}
            {!steps.length && <Typography variant="caption">Fix the YAML to see the steps.</Typography>}
          </Box>
        </Stack>
      </Box>
    </Box>,

    /* 4 · privacy */
    <Box key="privacy">
      <H sub="Masking happens at every hand-off: the input, each step's prompt and output, tool results, MCP calls, logs and storage.">Protect the data</H>
      <Box sx={{ ...card, display: "flex", gap: 3, alignItems: "center", flexWrap: "wrap", mb: 2.5 }}>
        <Meter score={score} />
        <Box sx={{ flex: 1, minWidth: 260 }}>
          <Typography sx={{ fontWeight: 750, fontSize: 16, mb: .8 }}>{score >= 80 ? "Strong privacy across the workflow" : score >= 55 ? "Fair: some protections are off" : "Weak: personal data can leave unmasked"}</Typography>
          {[
            [masked, masked ? `Personal data and secrets are masked before every step${pseudo ? ", with consistent placeholders so models can still tell people apart" : ""}` : "Redaction is off: steps see raw personal data"],
            [cfg.guardrails.privacy_mode, cfg.guardrails.privacy_mode ? "Every model gets the privacy rule set" : "Models don't get the privacy rule set"],
            [cfg.provider === "local" || cfg.guardrails.deny_data_collection, cfg.provider === "local" ? "Prompts stay on this machine (Local provider)" : cfg.guardrails.deny_data_collection ? "OpenRouter only uses providers that don't store or train on prompts" : "Cloud providers may store or train on prompts"],
          ].map(([ok, t]) => (
            <Stack key={t} direction="row" sx={{ gap: 1, alignItems: "flex-start", mb: .5 }}>
              {ok ? <Lock sx={{ fontSize: 16, color: C.green, mt: .2 }} /> : <LockOpen sx={{ fontSize: 16, color: C.red, mt: .2 }} />}
              <Typography sx={{ fontSize: 13, color: ok ? C.text : alpha(C.red, .9) }}>{t}</Typography>
            </Stack>
          ))}
        </Box>
      </Box>
      {(wfPriv.mask || wfPriv.pseudonymize || wfPriv.entities?.length > 0 || wfPriv.local_only) && <Alert severity="info" variant="outlined" icon={<Policy />} sx={{ mb: 2 }}>
        This workflow's <Box component="code" sx={{ fontFamily: MONO }}>privacy:</Box> block tightens the settings below:
        {[wfPriv.mask && " masking is forced on", wfPriv.pseudonymize && " placeholders are numbered", wfPriv.entities?.length && ` ${wfPriv.entities.length} entity types are always masked`, wfPriv.local_only && " models must run locally"].filter(Boolean).join(",")}.
        A workflow can add protection but never remove it.
      </Alert>}
      <Typography variant="overline" sx={{ color: "text.secondary" }}>Data flow</Typography>
      <DataFlow steps={steps} provider={cfg.provider} provLabel={prov?.label || cfg.provider} masked={masked} pseudo={pseudo} engine={cfg.guardrails.pii_engine} mcpOn={cfg.mcp_servers.length > 0} />
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "1fr 1fr" }, gap: 1.2, mt: 2 }}>
        {GUARDS.map(gd => {
          const cloudOff = gd.cloud && cfg.provider !== "openrouter";
          const forced = (gd.k === "redact" && wfPriv.mask) || (gd.k === "pseudonymize" && wfPriv.pseudonymize != null);
          const off = cloudOff || (gd.needs && !masked) || forced;
          const checked = gd.k === "redact" ? masked : gd.k === "pseudonymize" ? !!pseudo : !!cfg.guardrails[gd.k];
          return (
            <Box key={gd.k} sx={{ p: 1.5, borderRadius: 2.5, border: `1px solid ${checked ? alpha(C.green, .3) : C.line}`, bgcolor: checked ? alpha(C.green, .03) : "transparent", opacity: cloudOff ? .5 : 1 }}>
              <FormControlLabel sx={{ m: 0, width: "100%", justifyContent: "space-between", alignItems: "flex-start" }} labelPlacement="start" disabled={off}
                control={<Switch checked={checked} onChange={e => setG(gd.k, e.target.checked)} />}
                label={<Box sx={{ pr: 2 }}><Typography sx={{ fontWeight: 650, fontSize: 14 }}>{gd.label}{cloudOff ? " (cloud only)" : forced ? " (set by the workflow)" : ""}</Typography><Typography variant="caption">{gd.help}</Typography></Box>} />
            </Box>
          );
        })}
      </Box>
      <Box sx={{ mt: 2 }}><PiiPanel g={cfg.guardrails} setG={setG} /></Box>
    </Box>,

    /* 5 · launch */
    <Box key="launch">
      <H sub="Check the setup, see exactly what a model would receive, then create the agent.">Ready for launch</H>
      <Box sx={{ display: "grid", gridTemplateColumns: { md: "minmax(0,1fr) minmax(0,1.2fr)" }, gap: 2.5, alignItems: "start" }}>
        <Stack sx={{ gap: 2 }}>
          <Box sx={card}>
            {[
              ["Agent", <Box component="span" sx={{ fontFamily: MONO, color: C.cyan }}>{name}</Box>],
              ["Blueprint", tpl?.name],
              ["Model", <Stack direction="row" component="span" sx={{ alignItems: "center", gap: .6 }}>{cfg.provider === "local" ? <Computer sx={{ fontSize: 15, color: C.green }} /> : <Cloud sx={{ fontSize: 15, color: C.blue }} />}<Box component="span" sx={{ fontFamily: MONO, fontSize: 12.5 }}>{cfg.model}</Box></Stack>],
              ["Workflow", `${val.name || "workflow"} · ${steps.length} steps`],
              ["Tools", cfg.tools.length ? cfg.tools.join(", ") : "none for agent steps"],
              ["Privacy", <Stack direction="row" component="span" sx={{ alignItems: "center", gap: .6 }}><Shield sx={{ fontSize: 15, color: score >= 80 ? C.green : score >= 55 ? C.amber : C.red }} />{score}/100{pseudo ? " · placeholders" : ""}</Stack>],
            ].map(([k, v]) => (
              <Stack key={k} direction="row" sx={{ py: .9, borderBottom: `1px solid ${C.line}`, "&:last-of-type": { borderBottom: 0 }, gap: 2 }}>
                <Typography sx={{ width: 90, flex: "none", fontSize: 12.5, color: "text.secondary" }}>{k}</Typography>
                <Box sx={{ fontSize: 13, minWidth: 0, wordBreak: "break-word" }}>{v}</Box>
              </Stack>
            ))}
            <Stack direction="row" sx={{ gap: .6, flexWrap: "wrap", mt: 1.2 }}>{feats.map(f => <FeatureChip key={f} f={f} />)}</Stack>
          </Box>
          <Box sx={card}>
            <Button size="small" startIcon={<Tune />} onClick={() => setAdvanced(a => !a)}>{advanced ? "Hide" : "Show"} limits and schedule</Button>
            <Collapse in={advanced}>
              <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5, mt: 1.5 }}>
                {[["max_steps", "Agent loop turns", 1, 20], ["timeout_s", "Timeout (s)", 5, 900], ["retries", "Retries", 0, 5], ["daily_token_budget", "Daily token budget", 0, 1e9]].map(([k, l, min, max]) => (
                  <TextField key={k} size="small" type="number" label={l} value={cfg[k]} onChange={e => set(k, Math.max(min, Math.min(max, parseInt(e.target.value || "0", 10) || 0)))} slotProps={{ htmlInput: { min, max } }} />
                ))}
              </Box>
              <Typography variant="overline" component="div" sx={{ color: "text.secondary", mt: 1.5 }}>Run on a schedule</Typography>
              <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
                {[[0, "Off"], [300, "5 min"], [900, "15 min"], [3600, "1 hour"], [86400, "1 day"]].map(([v, l]) => <Chip key={v} label={l} clickable size="small" variant={cfg.schedule_seconds === v ? "filled" : "outlined"} color={cfg.schedule_seconds === v ? "primary" : "default"} onClick={() => setCfg(c => ({ ...c, schedule_seconds: v, schedule_input: v && !c.schedule_input ? sample : c.schedule_input }))} />)}
              </Stack>
              {cfg.schedule_seconds > 0 && <Typography variant="caption" component="div" sx={{ mt: 1 }}>Scheduled runs use the test input on the right. You can change it later in Configure.</Typography>}
            </Collapse>
          </Box>
        </Stack>
        <Box sx={{ ...card, borderColor: alpha(C.cyan, .3) }}>
          <Stack direction="row" sx={{ alignItems: "center", gap: 1, mb: 1 }}>
            <PlayArrow sx={{ color: C.cyan }} />
            <Typography sx={{ fontWeight: 750 }}>Test input</Typography>
          </Stack>
          <TextField multiline minRows={4} maxRows={10} value={sample} onChange={e => { setSample(e.target.value); setPreview(null) }} placeholder="What the agent should work on" slotProps={{ htmlInput: { maxLength: 8000, "aria-label": "Test input" } }} />
          <Button sx={{ mt: 1.2 }} variant="outlined" size="small" startIcon={previewing ? <CircularProgress size={14} /> : <Visibility />} onClick={runPreview} disabled={!sample.trim() || previewing}>Preview what the model sees</Button>
          <AnimatePresence>
            {preview && <Box component={motion.div} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} sx={{ mt: 1.5 }}>
              <Typography variant="overline" sx={{ color: "text.secondary" }}>
                {masked ? `Sent to models · ${Object.keys(preview.masked).length ? Object.entries(preview.masked).map(([k, n]) => `${n} ${k.replace(/_/g, " ")}`).join(", ") + " masked" : "nothing to mask"}` : "Redaction is off: this is sent as typed"}
              </Typography>
              <Box sx={pre}>{masked ? <MaskedText text={preview.redacted} /> : sample}</Box>
              <Typography variant="caption" component="div" sx={{ mt: .6 }}>Engine: {preview.engine === "presidio" ? "Presidio" : "patterns"}. Every later step reads the same placeholders, and step outputs are masked again before the next step.</Typography>
            </Box>}
          </AnimatePresence>
        </Box>
      </Box>
    </Box>,
  ];

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="lg" aria-labelledby="wiz-title"
      slotProps={{ paper: { sx: { height: { md: "90vh" }, display: "flex", flexDirection: "column", overflow: "hidden" } } }}>
      <Stack direction="row" sx={{ alignItems: "center", px: 3, pt: 2, gap: 1.5 }}>
        <Box sx={{ width: 34, height: 34, borderRadius: 2, display: "grid", placeItems: "center", background: `linear-gradient(135deg, ${alpha(C.cyan, .3)}, ${alpha(C.violet, .3)})` }}><AutoAwesome sx={{ color: C.cyan, fontSize: 20 }} /></Box>
        <Box sx={{ flex: 1 }}>
          <Typography id="wiz-title" sx={{ fontWeight: 800, fontSize: 18 }}>Create an agent</Typography>
          <Typography sx={{ fontSize: 12, color: "text.secondary" }}>{STEPS[step].hint}</Typography>
        </Box>
        <IconButton aria-label="Close" onClick={onClose} disabled={busy}><Close /></IconButton>
      </Stack>
      <Stepper step={step} maxOk={maxOk} onGo={go} />
      <Box sx={{ height: "1px", flex: "none", bgcolor: C.line }} />
      <Box ref={scroller} sx={{ flex: 1, overflowY: "auto", overflowX: "hidden", px: { xs: 2, sm: 3 }, py: 2.5, position: "relative" }}>
        {err && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setErr("")}>{err}</Alert>}
        <AnimatePresence mode="wait" custom={dir} initial={false}>
          <Box key={step} component={motion.div} custom={dir} variants={slide} initial="enter" animate="center" exit="exit" transition={{ duration: .22 }}>
            {pages[step]}
          </Box>
        </AnimatePresence>
      </Box>
      <Stack direction="row" sx={{ px: 3, py: 1.8, gap: 1, alignItems: "center", borderTop: `1px solid ${C.line}`, bgcolor: "rgba(5,6,13,.5)" }}>
        <Typography variant="caption" sx={{ flex: 1, display: { xs: "none", sm: "block" } }}>
          {tpl ? <>Blueprint <b>{tpl.name}</b>{feats.length ? ` · ${feats.map(f => FEATURES[f].label.toLowerCase()).join(", ")}` : ""}</> : "Double-click a blueprint to jump straight to the next step."}
        </Typography>
        {step > 0 && <Button startIcon={<ArrowBack />} onClick={() => go(step - 1)} disabled={busy}>Back</Button>}
        {step < STEPS.length - 1
          ? <Button variant="contained" endIcon={<ArrowForward />} onClick={next} disabled={step === 2 && checking}>{step === 0 && !tpl ? "Pick a blueprint" : `Next: ${STEPS[step + 1].label}`}</Button>
          : <>
            <Button onClick={() => create(false)} disabled={busy} variant={sample.trim() ? "text" : "contained"}>{busy ? "Creating…" : "Create agent"}</Button>
            {sample.trim() && <Button variant="contained" startIcon={<RocketLaunch />} onClick={() => create(true)} disabled={busy}>{busy ? "Creating…" : "Create & run test"}</Button>}
          </>}
      </Stack>
    </Dialog>
  );
}
