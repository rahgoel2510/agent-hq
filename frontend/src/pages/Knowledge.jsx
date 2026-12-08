import { useEffect, useRef, useState } from "react";
import { Alert, Box, Button, Chip, Collapse, IconButton, LinearProgress, MenuItem, Stack, Table, TableBody, TableCell,
  TableHead, TableRow, TextField, Tooltip, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import Send from "@mui/icons-material/Send";
import Add from "@mui/icons-material/Add";
import CloudUpload from "@mui/icons-material/CloudUpload";
import DeleteOutline from "@mui/icons-material/Delete";
import Shield from "@mui/icons-material/Shield";
import { C, MONO } from "../theme";
import { ago, del, get, ms, post } from "../api";
import { usePoll, useToast } from "../store";
import { GlassCard, Grid, Kpi, Mono, PageHeader, SectionTitle } from "../components/ui";

const pct = v => v == null ? "–" : Math.round(v * 100) + "%";

function Masked({ counts }) {
  const n = Object.values(counts || {}).reduce((a, b) => a + b, 0);
  if (!n) return null;
  return (
    <Tooltip title={`Masked before anything left this app: ${Object.entries(counts).map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`).join(", ")}`}>
      <Chip size="small" icon={<Shield sx={{ fontSize: 14 }} />} label={`${n} masked`} sx={{ color: C.green, borderColor: alpha(C.green, .4) }} variant="outlined" />
    </Tooltip>
  );
}

function Turn({ m }) {
  const [open, setOpen] = useState(false);
  const meta = m.meta || {};
  if (m.role === "user") {
    return (
      <Box sx={{ alignSelf: "flex-end", maxWidth: "85%" }}>
        <Box sx={{ px: 1.8, py: 1.2, borderRadius: 3, bgcolor: alpha(C.cyan, .12), border: `1px solid ${alpha(C.cyan, .3)}` }}>
          <Typography sx={{ whiteSpace: "pre-wrap", fontSize: 14 }}>{m.display ?? m.content}</Typography>
        </Box>
        <Stack direction="row" sx={{ justifyContent: "flex-end", mt: .5 }}><Masked counts={meta.pii_masked} /></Stack>
      </Box>
    );
  }
  return (
    <Box sx={{ alignSelf: "flex-start", maxWidth: "92%" }}>
      <Box sx={{ px: 1.8, py: 1.2, borderRadius: 3, bgcolor: alpha(C.violet, .08), border: `1px solid ${C.line2}` }}>
        <Typography sx={{ whiteSpace: "pre-wrap", fontSize: 14 }}>{m.display ?? m.content}</Typography>
      </Box>
      <Stack direction="row" sx={{ gap: .6, mt: .6, flexWrap: "wrap", alignItems: "center" }}>
        {meta.cache && <Chip size="small" color="success" variant="outlined" label={`cache: ${meta.cache}`} />}
        {meta.retrieval && <Chip size="small" variant="outlined" label={meta.retrieval} />}
        {meta.top_score != null && <Chip size="small" variant="outlined" label={`top ${meta.top_score.toFixed(2)}`} />}
        {meta.served_by && <Chip size="small" variant="outlined" label={meta.served_by} />}
        {meta.latency_ms != null && <Chip size="small" variant="outlined" label={ms(meta.latency_ms)} />}
        {meta.memories?.length > 0 && <Chip size="small" variant="outlined" sx={{ color: C.amber }} label={`${meta.memories.length} memories`} />}
        {meta.uncited_answer && <Chip size="small" color="warning" variant="outlined" label="no citation" />}
        {meta.sources && <Button size="small" onClick={() => setOpen(o => !o)}>{open ? "Hide" : "What the model saw"}</Button>}
      </Stack>
      {meta.degraded && <Alert severity="warning" sx={{ mt: .8, py: 0 }}>{meta.degraded}</Alert>}
      <Collapse in={open}>
        <Box sx={{ mt: 1, p: 1.5, borderRadius: 2, border: `1px solid ${C.line}`, bgcolor: alpha("#000", .25) }}>
          <Typography variant="caption" color="text.secondary">Question as sent (masked)</Typography>
          <Mono sx={{ display: "block", fontSize: 12, mb: 1 }}>{meta.masked_query}</Mono>
          {(meta.sources || []).map(s => (
            <Box key={s.n} sx={{ mb: 1 }}>
              <Typography sx={{ fontSize: 12.5, fontWeight: 700 }}>[{s.n}] {s.title} › {s.section} <Mono sx={{ color: "text.secondary", fontSize: 11 }}>{s.source} · cos {s.score?.toFixed(3)}</Mono></Typography>
              <Typography sx={{ fontSize: 12, color: "text.secondary" }}>{s.snippet}</Typography>
            </Box>
          ))}
          {meta.memories?.map(x => <Typography key={x.id} sx={{ fontSize: 12, color: C.amber }}>memory ({x.score}): {x.text}</Typography>)}
        </Box>
      </Collapse>
    </Box>
  );
}

function Chat() {
  const toast = useToast();
  const sessions = usePoll("/api/rag/sessions", 0);
  const [sid, setSid] = useState("");
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }) }, [msgs, busy]);
  useEffect(() => {
    if (!sid) { setMsgs([]); return }
    get(`/api/rag/sessions/${sid}`).then(s => setMsgs(s.messages)).catch(e => toast(e.message, "error"));
  }, [sid, toast]);

  async function send() {
    const m = text.trim();
    if (!m || busy) return;
    setBusy(true); setText("");
    setMsgs(x => [...x, { id: "pending", role: "user", content: m, display: m, meta: {} }]);
    try {
      const r = await post("/api/rag/chat", { message: m, session_id: sid || null });
      if (r.session_id !== sid) { setSid(r.session_id); sessions.reload() }
      const s = await get(`/api/rag/sessions/${r.session_id}`);
      setMsgs(s.messages);
    } catch (e) {
      toast(e.message, "error");
      setMsgs(x => x.filter(y => y.id !== "pending"));
      setText(m);
    } finally { setBusy(false) }
  }

  return (
    <GlassCard accent={C.cyan} sx={{ display: "flex", flexDirection: "column", height: { xs: 620, lg: "calc(100vh - 210px)" }, minHeight: 520 }}>
      <Stack direction="row" sx={{ gap: 1, alignItems: "center", mb: 1.5 }}>
        <TextField select size="small" label="Conversation" value={sid} onChange={e => setSid(e.target.value)} sx={{ flex: 1, minWidth: 0 }}>
          <MenuItem value="">New conversation</MenuItem>
          {(sessions.data || []).map(s => <MenuItem key={s.id} value={s.id}>{s.title || s.id} · {s.messages} msgs · {ago(s.updated_at)}</MenuItem>)}
        </TextField>
        <Tooltip title="New conversation"><IconButton aria-label="New conversation" onClick={() => setSid("")}><Add /></IconButton></Tooltip>
        {sid && <Tooltip title="Delete this conversation"><IconButton aria-label="Delete conversation" onClick={async () => { await del(`/api/rag/sessions/${sid}`); setSid(""); sessions.reload() }}><DeleteOutline /></IconButton></Tooltip>}
      </Stack>
      <Box sx={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 1.6, pr: .5 }}>
        {!msgs.length && (
          <Box sx={{ m: "auto", textAlign: "center", maxWidth: 420 }}>
            <Typography sx={{ fontWeight: 700, mb: 1 }}>Ask the knowledge base</Typography>
            <Typography color="text.secondary" sx={{ fontSize: 13.5, mb: 2 }}>Names, emails, phone numbers and secrets are masked before your message is embedded, searched, cached, stored or sent to a model. You see your own values back; nothing else does.</Typography>
            <Stack sx={{ gap: 1 }}>
              {["My VPN shows error 691 after a password change", "How many vacation days do I get?", "When should L1 escalate a ticket to L2?"].map(q =>
                <Button key={q} size="small" variant="outlined" onClick={() => setText(q)}>{q}</Button>)}
            </Stack>
          </Box>
        )}
        {msgs.map(m => <Turn key={m.id} m={m} />)}
        {busy && <LinearProgress sx={{ my: 1 }} />}
        <div ref={end} />
      </Box>
      <Stack direction="row" sx={{ gap: 1, mt: 1.5 }}>
        <TextField fullWidth multiline maxRows={4} size="small" placeholder="Ask a question…" value={text} onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send() } }} />
        <Button variant="contained" onClick={send} disabled={busy || !text.trim()} aria-label="Send"><Send /></Button>
      </Stack>
    </GlassCard>
  );
}

function Pipeline() {
  const toast = useToast();
  const st = usePoll("/api/rag/stats", 10000);
  const mem = usePoll("/api/rag/memories", 10000);
  const [busy, setBusy] = useState(false);
  const d = st.data;
  async function ingest() {
    setBusy(true);
    try {
      const r = await post("/api/rag/ingest", {});
      toast(`${r.indexed} chunks indexed, ${r.unchanged} docs unchanged, ${r.dup_exact + r.dup_near + r.dup_semantic} duplicate chunks skipped` +
        (r.embed_deferred ? `, ${r.embed_deferred} embeddings deferred` : ""), r.embed_deferred ? "warning" : "success");
      st.reload();
    } catch (e) { toast(e.message, "error") } finally { setBusy(false) }
  }
  if (!d) return <LinearProgress />;
  const li = d.last_ingest || {};
  const bench = d.benchmark?.results || {};
  const cfg = d.config;
  return (
    <Stack sx={{ gap: 2 }}>
      <Grid min={130}>
        <Kpi label="Documents" value={d.documents.filter(x => x.status === "indexed").length} color={C.cyan} />
        <Kpi label="Chunks" value={d.chunks} color={C.violet} sub={d.stale_chunks ? `${d.stale_chunks} not embedded` : `${d.dims || "–"} dims`} />
        <Kpi label="Answer cache" value={d.answer_cache.entries} color={C.green} sub={`${d.answer_cache.hits} hits`} />
        <Kpi label="Memories" value={d.memories} color={C.amber} sub={`KB v${d.kb_version}`} />
      </Grid>
      <GlassCard accent={C.violet}>
        <SectionTitle right={<Button size="small" variant="contained" startIcon={<CloudUpload />} onClick={ingest} disabled={busy}>Ingest folder</Button>}>Ingestion</SectionTitle>
        {busy && <LinearProgress sx={{ mb: 1 }} />}
        <Typography sx={{ fontSize: 12.5, color: "text.secondary", mb: 1 }}>
          Source <Mono>{d.kb_dir}</Mono> · embed <Mono>{cfg.embed_model}</Mono> ({cfg.embed_mode}) · answer <Mono>{cfg.chat_provider}/{cfg.chat_model}</Mono> · {cfg.retrieval} retrieval, top {cfg.top_k}, min cos {cfg.min_score}
        </Typography>
        {d.last_ingest && (
          <Stack direction="row" sx={{ gap: .6, flexWrap: "wrap", mb: 1.5 }}>
            <Chip size="small" variant="outlined" label={`last run ${ago(li.at)}`} />
            <Chip size="small" variant="outlined" label={`${li.chunks_seen} chunks seen`} />
            <Chip size="small" variant="outlined" label={`${li.duplicate_docs} duplicate docs`} />
            <Chip size="small" variant="outlined" label={`exact ${li.dup_exact} · near ${li.dup_near} · semantic ${li.dup_semantic}`} />
            <Chip size="small" variant="outlined" label={`${li.embed_cache_hits} cache hits · ${li.embed_requests} API calls`} />
            {li.embed_deferred > 0 && <Chip size="small" color="warning" variant="outlined" label={`${li.embed_deferred} deferred`} />}
            <Masked counts={li.pii_masked} />
          </Stack>
        )}
        <Box sx={{ overflowX: "auto" }}>
          <Table size="small">
            <TableHead><TableRow><TableCell>Document</TableCell><TableCell>Status</TableCell><TableCell align="right">Chunks</TableCell><TableCell>Masked</TableCell></TableRow></TableHead>
            <TableBody>
              {d.documents.map(x => (
                <TableRow key={x.source}>
                  <TableCell><Mono sx={{ fontSize: 12 }}>{x.source}</Mono></TableCell>
                  <TableCell>{x.status === "duplicate" ? <Tooltip title={`same content as ${x.dup_of}`}><Chip size="small" label="duplicate" sx={{ color: C.amber }} variant="outlined" /></Tooltip> : x.status}</TableCell>
                  <TableCell align="right">{x.chunks}</TableCell>
                  <TableCell><Masked counts={x.masked} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      </GlassCard>
      <GlassCard accent={C.green}>
        <SectionTitle>Embedding benchmark</SectionTitle>
        {d.benchmark?.note && <Typography sx={{ fontSize: 12, color: "text.secondary", mb: 1 }}>{d.benchmark.note}</Typography>}
        <Box sx={{ overflowX: "auto" }}>
          <Table size="small">
            <TableHead><TableRow><TableCell>Config</TableCell><TableCell align="right">R@1</TableCell><TableCell align="right">R@3</TableCell><TableCell align="right">MRR</TableCell><TableCell align="right">Paraphrase R@1</TableCell><TableCell align="right">Gate</TableCell><TableCell align="right">Dims</TableCell><TableCell align="right">p50</TableCell></TableRow></TableHead>
            <TableBody>
              {Object.entries(bench).map(([k, r]) => (
                <TableRow key={k} selected={r.model === cfg.embed_model && r.mode === cfg.embed_mode && r.kind === "dense"}>
                  <TableCell><Tooltip title={r.label || ""}><Mono sx={{ fontSize: 12 }}>{k}</Mono></Tooltip></TableCell>
                  {r.error ? <TableCell colSpan={7} sx={{ color: "text.secondary", fontSize: 12 }}>{r.error}</TableCell> : <>
                    <TableCell align="right">{pct(r.all?.["recall@1"])}</TableCell>
                    <TableCell align="right">{pct(r.all?.["recall@3"])}</TableCell>
                    <TableCell align="right">{r.all?.["mrr@10"]?.toFixed(3)}</TableCell>
                    <TableCell align="right">{pct(r.paraphrase?.["recall@1"])}</TableCell>
                    <TableCell align="right">{pct(r.gate?.gate_accuracy)}</TableCell>
                    <TableCell align="right">{r.dims || "–"}</TableCell>
                    <TableCell align="right">{r.query_ms_p50 ? ms(r.query_ms_p50) : "–"}</TableCell>
                  </>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      </GlassCard>
      <GlassCard accent={C.amber}>
        <SectionTitle>Long-term memory</SectionTitle>
        {!(mem.data || []).length && <Typography sx={{ fontSize: 13, color: "text.secondary" }}>Nothing remembered yet. Facts the user states about themselves ("I work in the payments team") are stored masked and de-duplicated.</Typography>}
        {(mem.data || []).map(x => (
          <Stack key={x.id} direction="row" sx={{ alignItems: "center", gap: 1, py: .4 }}>
            <Typography sx={{ flex: 1, fontSize: 13 }}>{x.text}</Typography>
            <Typography sx={{ fontSize: 11, color: "text.secondary", fontFamily: MONO }}>{x.hits} uses · {ago(x.updated_at)}</Typography>
            <IconButton size="small" aria-label="Forget" onClick={async () => { await del(`/api/rag/memories/${x.id}`); mem.reload() }}><DeleteOutline fontSize="small" /></IconButton>
          </Stack>
        ))}
      </GlassCard>
    </Stack>
  );
}

export default function Knowledge() {
  return (
    <Box>
      <PageHeader title="Knowledge" sub="Masked RAG over your documents: ingest, dedupe, embed, retrieve, answer with citations." />
      <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", lg: "minmax(0,1.15fr) minmax(0,1fr)" }, alignItems: "start" }}>
        <Chat />
        <Pipeline />
      </Box>
    </Box>
  );
}
