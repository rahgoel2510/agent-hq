"""Embedding model benchmark for the RAG pipeline.

Run inside the container:   docker exec -w /app agent-hq python rag_bench.py
                            docker exec -w /app agent-hq python rag_bench.py bm25 or-1b-input_type
Writes /data/rag_bench.json (shown on the Knowledge page) and prints a markdown table.

The corpus is prepared exactly as ingestion prepares it (normalise, mask PII, chunk, drop exact and
near duplicates), so the scores describe what the live index will do. Passage vectors go through
the embedding cache, so ingesting afterwards with the chosen model costs no extra requests.
"""
import json
import math
import re
import sqlite3
import statistics
import sys
import time
from pathlib import Path

import numpy as np

import pii
import privacy
import rag

EVAL = Path("/workspace/eval/rag_questions.json")
NEMO_1B, NEMO_8B = "nvidia/nemotron-3.5-embed-1b:free", "nvidia/nemotron-3.5-embed-8b:free"
CANDIDATES = {
    "bm25": {"kind": "lexical", "label": "BM25 keyword search (SQLite FTS5), no model"},
    "or-1b-none": {"kind": "dense", "model": NEMO_1B, "mode": "none", "label": "Nemotron 3.5 Embed 1B, plain text"},
    "or-1b-input_type": {"kind": "dense", "model": NEMO_1B, "mode": "input_type", "label": "Nemotron 3.5 Embed 1B, input_type query/passage"},
    "or-1b-prefix": {"kind": "dense", "model": NEMO_1B, "mode": "prefix", "label": "Nemotron 3.5 Embed 1B, 'query:'/'passage:' prefixes"},
    "or-8b-input_type": {"kind": "dense", "model": NEMO_8B, "mode": "input_type", "label": "Nemotron 3.5 Embed 8B, input_type query/passage"},
    "ollama-llama3.1": {"kind": "dense", "model": "ollama/llama3.1", "mode": "none", "label": "Llama 3.1 8B via local Ollama (a chat model, not an embedding model)"},
    "hybrid-1b": {"kind": "hybrid", "dense": "or-1b-input_type", "label": "Hybrid: 1B input_type + BM25, RRF k=60"},
    "hybrid-8b": {"kind": "hybrid", "dense": "or-8b-input_type", "label": "Hybrid: 8B input_type + BM25, RRF k=60"},
}
LATENCY_PROBES = 5


def corpus():
    cfg = rag.config()
    pii.warm()
    chunks, hashes, sigs = [], set(), []
    for d in rag._load_dir(rag.KB_DIR):
        text = rag.normalise(d["text"])
        h = rag.sha(text)
        if h in hashes:
            continue
        hashes.add(h)
        masked = rag.mask_document(text, {}, cfg, privacy.Vault(namespace="KB"))
        _, pieces = rag.chunk(masked, Path(d["source"]).stem, cfg["chunk_chars"], cfg["overlap_chars"])
        for p in pieces:
            sig = rag.minhash(p["body"])
            if any(float((s == sig).mean()) >= cfg["minhash_dup"] for s in sigs):
                continue
            sigs.append(sig)
            chunks.append({"gold": f"{d['source']}#{p['section']}", "text": p["text"]})
    return chunks


def bm25_rank(chunks, questions):
    con = sqlite3.connect(":memory:")
    con.execute("CREATE VIRTUAL TABLE f USING fts5(text, tokenize='porter unicode61')")
    con.executemany("INSERT INTO f(rowid, text) VALUES(?,?)", [(i, c["text"]) for i, c in enumerate(chunks)])
    out = []
    for q in questions:
        fq = rag._fts_query(q["q"])
        rows = con.execute("SELECT rowid, bm25(f) FROM f WHERE f MATCH ? ORDER BY bm25(f) LIMIT 20", (fq,)).fetchall() if fq else []
        out.append([(r[0], -r[1]) for r in rows])
    return out


def dense_rank(chunks, questions, spec, info):
    t0 = time.time()
    pv = rag.embed([c["text"] for c in chunks], "passage", spec["model"], spec["mode"], use_cache=True)
    info["passage_s"] = round(time.time() - t0, 2)
    t0 = time.time()
    qv = rag.embed([q["q"] for q in questions], "query", spec["model"], spec["mode"], use_cache=True)
    info["query_batch_s"] = round(time.time() - t0, 2)
    lat = []
    for q in questions[:LATENCY_PROBES]:  # single uncached queries: what a chat turn waits for
        t = time.time()
        rag.embed([q["q"] + " ?"], "query", spec["model"], spec["mode"], use_cache=False)
        lat.append((time.time() - t) * 1000)
    info["query_ms_p50"] = round(statistics.median(lat))
    info["query_ms_max"] = round(max(lat))
    info["dims"] = int(len(pv[0]))
    info["index_mb_per_100k_chunks"] = round(100_000 * len(pv[0]) * 4 / 1e6)
    mat = np.vstack(pv)
    out = []
    for v in qv:
        s = mat @ v
        order = np.argsort(-s)[:20]
        out.append([(int(i), float(s[i])) for i in order])
    return out, mat, np.vstack(qv)


def rrf(a, b, k=60):
    out = []
    for ra, rb in zip(a, b):
        score, cos = {}, {}
        for rank, (i, s) in enumerate(ra):
            score[i] = score.get(i, 0) + 1 / (k + rank + 1)
            cos[i] = s
        for rank, (i, _) in enumerate(rb):
            score[i] = score.get(i, 0) + 1 / (k + rank + 1)
        out.append([(i, cos.get(i, 0.0)) for i in sorted(score, key=lambda i: -score[i])[:20]])
    return out


def metrics(chunks, questions, ranked, gate_scores):
    rows = {"all": [], "lexical": [], "paraphrase": []}
    for q, r in zip(questions, ranked):
        if not q["gold"]:
            continue
        ids = [chunks[i]["gold"] for i, _ in r]
        rank = ids.index(q["gold"]) + 1 if q["gold"] in ids else None
        for key in ("all", q["style"]):
            rows[key].append(rank)

    def agg(ranks):
        n = len(ranks)
        return {"n": n,
                "recall@1": round(sum(1 for r in ranks if r and r <= 1) / n, 3),
                "recall@3": round(sum(1 for r in ranks if r and r <= 3) / n, 3),
                "recall@5": round(sum(1 for r in ranks if r and r <= 5) / n, 3),
                "mrr@10": round(sum(1 / r for r in ranks if r and r <= 10) / n, 3),
                "ndcg@5": round(sum(1 / math.log2(r + 1) for r in ranks if r and r <= 5) / n, 3)}
    out = {k: agg(v) for k, v in rows.items() if v}
    # can the top score tell "in the knowledge base" from "not in it"? pick the best cut-off
    if gate_scores is not None:
        pos = [s for q, s in zip(questions, gate_scores) if q["gold"]]
        neg = [s for q, s in zip(questions, gate_scores) if not q["gold"]]
        best = max(((sum(p >= t for p in pos) + sum(n < t for n in neg)) / (len(pos) + len(neg)), t)
                   for t in sorted(set(pos + neg)))
        out["gate"] = {"answerable_top_min": round(min(pos), 3), "answerable_top_median": round(statistics.median(pos), 3),
                       "unanswerable_top_max": round(max(neg), 3), "margin": round(min(pos) - max(neg), 3),
                       "best_threshold": round(best[1], 3), "gate_accuracy": round(best[0], 3)}
    return out


def main(names):
    questions = json.loads(EVAL.read_text())["questions"]
    chunks = corpus()
    print(f"corpus: {len(chunks)} chunks after masking and dedupe; {len(questions)} questions "
          f"({sum(1 for q in questions if not q['gold'])} unanswerable)", flush=True)
    results, ranked, qmats = {}, {}, {}
    lex = bm25_rank(chunks, questions)
    for name in names:
        spec = CANDIDATES[name]
        info = {"label": spec["label"], "kind": spec["kind"]}
        t0 = time.time()
        try:
            if spec["kind"] == "lexical":
                ranked[name] = lex
                info.update(dims=None, query_ms_p50=0, cost_per_1m_tokens=0)
                gate = None
            elif spec["kind"] == "dense":
                ranked[name], _, qmats[name] = dense_rank(chunks, questions, spec, info)
                info["model"], info["mode"] = spec["model"], spec["mode"]
                info["cost_per_1m_tokens"] = 0
                gate = [r[0][1] if r else 0.0 for r in ranked[name]]
            else:
                if spec["dense"] not in ranked:
                    raise RuntimeError(f"run {spec['dense']} first")
                ranked[name] = rrf(ranked[spec["dense"]], lex)
                d = results[spec["dense"]]
                info.update({k: d[k] for k in ("model", "mode", "dims", "query_ms_p50", "cost_per_1m_tokens") if k in d})
                gate = [r[0][1] if r else 0.0 for r in ranked[spec["dense"]]]  # gate on the dense cosine
            info.update(metrics(chunks, questions, ranked[name], gate))
        except Exception as exc:
            info["error"] = f"{type(exc).__name__}: {str(exc)[:300]}"
        info["seconds"] = round(time.time() - t0, 1)
        results[name] = info
        print(json.dumps({name: info}), flush=True)
    # does the provider honour input_type? identical vectors mean it is ignored
    if "or-1b-none" in qmats and "or-1b-input_type" in qmats:
        sim = float(np.mean(np.sum(qmats["or-1b-none"] * qmats["or-1b-input_type"], axis=1)))
        results["or-1b-input_type"]["same_vectors_as_plain"] = sim > 0.9999
        results["or-1b-input_type"]["mean_cosine_to_plain"] = round(sim, 4)
    out = {"at": time.time(), "corpus_chunks": len(chunks), "questions": len(questions),
           "answerable": sum(1 for q in questions if q["gold"]), "results": results}
    old = rag.benchmark_result() or {}
    merged = {**old, **out, "results": {**(old.get("results") or {}), **results}}
    rag.BENCH_PATH.write_text(json.dumps(merged, indent=1))
    print("\n| config | R@1 | R@3 | R@5 | MRR@10 | nDCG@5 | paraphrase R@1 | gate acc | margin | dims | p50 ms |")
    print("|---|---|---|---|---|---|---|---|---|---|---|")
    for n, r in merged["results"].items():
        if "all" not in r:
            print(f"| {n} | error: {r.get('error')} |")
            continue
        a, p, g = r["all"], r.get("paraphrase", {}), r.get("gate", {})
        print(f"| {n} | {a['recall@1']} | {a['recall@3']} | {a['recall@5']} | {a['mrr@10']} | {a['ndcg@5']} | "
              f"{p.get('recall@1', '-')} | {g.get('gate_accuracy', '-')} | {g.get('margin', '-')} | {r.get('dims') or '-'} | "
              f"{r.get('query_ms_p50', '-')} |")


if __name__ == "__main__":
    rag.init()
    main(sys.argv[1:] or list(CANDIDATES))
