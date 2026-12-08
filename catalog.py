"""Model catalog for the model picker: what a model is, what it can do, and how it has performed here.

Three sources, merged per model:
  meta    provider metadata (OpenRouter /models, Ollama /api/tags), cached for 10 minutes
  usage   measured from every model call Agent HQ makes (model_stats table)
  bench   the last on-demand benchmark (model_bench table), see engine.benchmark_model
"""
import json
import re
import threading
import time

import httpx

import providers
from db import db

CACHE_S = 600
_cache, _lock = {}, threading.Lock()


def record_call(pid, model, ms, completion_tokens=0, error=None):
    """Add one model call to the running totals. Never raises: stats must not break a run."""
    try:
        with db() as c:
            c.execute("INSERT OR IGNORE INTO model_stats(provider, model) VALUES(?,?)", (pid, model))
            if error:
                c.execute("UPDATE model_stats SET calls=calls+1, errors=errors+1, last_at=?, last_error=? "
                          "WHERE provider=? AND model=?", (time.time(), str(error)[:300], pid, model))
            else:
                c.execute("UPDATE model_stats SET calls=calls+1, total_ms=total_ms+?, completion_tokens=completion_tokens+?, "
                          "last_at=? WHERE provider=? AND model=?", (ms, completion_tokens or 0, time.time(), pid, model))
    except Exception:
        pass


def save_bench(pid, model, result):
    with db() as c:
        c.execute("INSERT OR REPLACE INTO model_bench(provider, model, at, result) VALUES(?,?,?,?)",
                  (pid, model, time.time(), json.dumps(result)))


def _usage(pid):
    with db() as c:
        rows = c.execute("SELECT * FROM model_stats WHERE provider=?", (pid,)).fetchall()
    out = {}
    for r in rows:
        ok = r["calls"] - r["errors"]
        out[r["model"]] = {
            "calls": r["calls"], "errors": r["errors"],
            "success_rate": round(ok / r["calls"] * 100, 1) if r["calls"] else None,
            "avg_ms": round(r["total_ms"] / ok) if ok else None,
            "tps": round(r["completion_tokens"] / (r["total_ms"] / 1000), 1) if ok and r["total_ms"] and r["completion_tokens"] else None,
            "last_at": r["last_at"], "last_error": r["last_error"],
        }
    return out


def _bench(pid):
    with db() as c:
        rows = c.execute("SELECT * FROM model_bench WHERE provider=?", (pid,)).fetchall()
    return {r["model"]: {**json.loads(r["result"]), "at": r["at"]} for r in rows}


def _clean(desc):
    desc = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", desc or "")  # markdown links -> text
    return re.sub(r"\s+", " ", desc).strip()


def _openrouter(c, allowed):
    r = httpx.get(f"{c['base']}/models", timeout=10, headers=providers.headers(c))
    r.raise_for_status()
    out = []
    for m in r.json().get("data", []):
        if m["id"] not in allowed:
            continue
        arch, params = m.get("architecture") or {}, set(m.get("supported_parameters") or [])
        reasoning = m.get("reasoning") or {}
        top = m.get("top_provider") or {}
        out.append({
            "id": m["id"], "name": m.get("name") or m["id"], "description": _clean(m.get("description"))[:900],
            "context": m.get("context_length") or top.get("context_length"),
            "max_output": top.get("max_completion_tokens"),
            "inputs": arch.get("input_modalities") or ["text"], "outputs": arch.get("output_modalities") or ["text"],
            "tools": "tools" in params, "structured": "structured_outputs" in params or "response_format" in params,
            "reasoning": "always" if reasoning.get("mandatory") else ("optional" if "reasoning" in params else None),
            "open_weight": m.get("is_open_weight"), "moderated": top.get("is_moderated"),
            "created": m.get("created"), "router": arch.get("tokenizer") == "Router" or m["id"].startswith(("openrouter/", "~")),
        })
    if "openrouter/free" in allowed and not any(x["id"] == "openrouter/free" for x in out):
        out.insert(0, {"id": "openrouter/free", "name": "OpenRouter: Free router",
                       "description": "Routes each request to any currently available free model. Most reliable when single "
                                      "free models are rate limited, but the model (and its quality) can change between calls.",
                       "context": None, "max_output": None, "inputs": ["text"], "outputs": ["text"], "tools": True,
                       "structured": False, "reasoning": None, "open_weight": None, "moderated": None, "created": None,
                       "router": True})
    return out


def _ollama(c, allowed):
    root = re.sub(r"/v1/?$", "", c["base"])
    r = httpx.get(f"{root}/api/tags", timeout=5)
    r.raise_for_status()
    out = []
    for m in r.json().get("models", []):
        d = m.get("details") or {}
        size = m.get("size") or 0
        bits = [d.get("family"), d.get("parameter_size") and f"{d['parameter_size']} parameters",
                d.get("quantization_level") and f"{d['quantization_level']} quantized", size and f"{size / 1e9:.1f} GB on disk"]
        out.append({
            "id": m["name"], "name": m["name"], "description": "Runs on this machine through Ollama: " + ", ".join(b for b in bits if b) + ". Prompts never leave the computer.",
            "context": None, "max_output": None, "inputs": ["text"], "outputs": ["text"], "tools": None, "structured": None,
            "reasoning": None, "open_weight": True, "moderated": False, "created": None, "router": False,
            "params": d.get("parameter_size"), "quant": d.get("quantization_level"), "size": size,
        })
    known = {m["id"] for m in out}
    out += [{"id": m, "name": m, "description": "Installed on the local server.", "inputs": ["text"], "outputs": ["text"]}
            for m in allowed if m not in known]
    return out


def catalog(pid, allowed, refresh=False):
    """Models of a provider with metadata, measured usage and last benchmark. allowed = ids the provider may run."""
    key = (pid, tuple(sorted(allowed)))
    with _lock:
        hit = _cache.get(pid)
    if refresh or not hit or hit["key"] != key or time.time() - hit["ts"] > CACHE_S:
        c = providers.cfg(pid)
        try:
            meta = _openrouter(c, set(allowed)) if pid == "openrouter" else _ollama(c, set(allowed))
            err = None
        except Exception as exc:
            meta, err = [{"id": m, "name": m, "description": ""} for m in allowed], f"{type(exc).__name__}: {exc}"[:200]
        hit = {"key": key, "ts": time.time(), "meta": meta, "error": err}
        with _lock:
            _cache[pid] = hit
    usage, bench = _usage(pid), _bench(pid)
    return {"provider": pid, "error": hit["error"],
            "models": [{**m, "usage": usage.get(m["id"]), "bench": bench.get(m["id"])} for m in hit["meta"]]}
