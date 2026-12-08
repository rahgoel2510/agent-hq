import json
import os
import re
import secrets
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from prometheus_client import CONTENT_TYPE_LATEST, Gauge, generate_latest
from pydantic import BaseModel, Field

import alerts
import catalog
import httpx
import mcp_client
import pii
import privacy
import providers
import rag
import workflow as wf
from db import (DB_PATH, db, delete_mcp, get_mcp, get_setting, init_db, list_mcp, log_event, put_mcp,
                set_setting)
from engine import (
    ACTIVE, DEFAULT_MODEL, EVAL_RATIO, FREE_ONLY, LIVE, AgentConfig, Blocked, Limited, NotFound,
    benchmark_model, check_llm, check_model, explain_run, get_agent, local_only_problem, list_agents, llm_status, run_agent, run_agent_async,
)
from privacy import PRIVACY_PROMPT
from tools import TOOLS

VERSION = "1.2.0"
TOKEN = os.getenv("HQ_TOKEN", "")
ALERT_INTERVAL = int(os.getenv("HQ_ALERT_INTERVAL", "15"))
HERE = Path(__file__).parent
NAME_RE = re.compile(r"^[a-z0-9_-]{1,40}$")
MCP_NAME_RE = re.compile(r"^[a-z0-9_-]{1,30}$")
DERIVED = ("name", "updated_at", "workflow_summary")
START = time.time()
STOP = threading.Event()

UPTIME = Gauge("hq_uptime_seconds", "Seconds since start")
ALERTS_FIRING = Gauge("hq_alerts_firing", "Firing alerts", ["severity"])


# ---------- background workers ----------
_next_due: dict[str, float] = {}
_running: set[str] = set()


def _scheduled_run(agent):
    try:
        run_agent(agent, agent["schedule_input"], "schedule")
    except Limited as exc:
        log_event("warn", "schedule", f"{agent['name']} skipped: {exc}")
    except Exception as exc:
        log_event("error", "schedule", f"{agent['name']}: {type(exc).__name__}: {str(exc)[:200]}")
    finally:
        _running.discard(agent["name"])


def scheduler_loop():
    while not STOP.is_set():
        now = time.time()
        try:
            for a in list_agents():
                name, every = a["name"], a["schedule_seconds"]
                if not (a["enabled"] and every and a["schedule_input"]):
                    _next_due.pop(name, None)
                    continue
                due = _next_due.setdefault(name, now + every)
                if now >= due and name not in _running:
                    _next_due[name] = now + every
                    _running.add(name)
                    threading.Thread(target=_scheduled_run, args=(a,), daemon=True).start()
        except Exception as exc:
            log_event("error", "schedule", type(exc).__name__)
        STOP.wait(5)


def alert_loop():
    STOP.wait(2)
    while not STOP.is_set():
        try:
            alerts.evaluate_all()
        except Exception as exc:
            log_event("error", "alert", f"evaluator: {type(exc).__name__}")
        STOP.wait(ALERT_INTERVAL)


def prune_loop():
    while not STOP.is_set():
        try:
            cutoff = time.time() - int(get_setting("retention_days", "14")) * 86400
            with db() as c:
                c.execute("DELETE FROM runs WHERE started_at<?", (cutoff,))
                c.execute("DELETE FROM alerts WHERE state='resolved' AND resolved_at<?", (cutoff,))
                c.execute("DELETE FROM events WHERE id <= (SELECT COALESCE(MAX(id),0)-5000 FROM events)")
        except Exception as exc:
            log_event("error", "prune", type(exc).__name__)
        STOP.wait(3600)


def seed_agent():
    if list_agents():
        return
    cfg = AgentConfig(
        provider=providers.DEFAULT_PROVIDER,
        model=DEFAULT_MODEL,
        system_prompt="You are a helpful agent. Use tools when they help.",
        tools=["say_hello", "get_time", "calc"],
        workflow=next(t["yaml"] for t in wf.TEMPLATES if t["id"] == "chain"),
    )
    with db() as c:
        c.execute(
            "INSERT INTO agents(name,config,updated_at) VALUES(?,?,?)",
            ("hello", cfg.model_dump_json(), time.time()),
        )


@asynccontextmanager
async def lifespan(_):
    init_db()
    rag.init()
    if providers.migrate_env():
        log_event("info", "config", "moved the OpenRouter API key from .env into settings")
    seed_agent()
    log_event("info", "system", f"agent-hq {VERSION} started, default provider {providers.DEFAULT_PROVIDER}")
    def warm_pii():
        pii.warm()
        st = pii.status()
        if st["available"]:
            log_event("info", "system", f"Presidio PII engine ready ({st['model']}, {st['load_ms']}ms)")
        else:
            log_event("warn", "system", f"Presidio unavailable, agents fall back to regex redaction: {st['error']}")
    for fn in (scheduler_loop, alert_loop, prune_loop, warm_pii):
        threading.Thread(target=fn, daemon=True, name=fn.__name__).start()
    yield
    STOP.set()


app = FastAPI(title="Agent HQ", version=VERSION, lifespan=lifespan)
app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")
OPEN_PATHS = {"/", "/healthz"}


@app.middleware("http")
async def guard(request: Request, call_next):
    path = request.url.path
    if TOKEN and path not in OPEN_PATHS and not path.startswith("/static/"):
        supplied = request.headers.get("x-hq-token") or request.headers.get("authorization", "").removeprefix("Bearer ")
        if not secrets.compare_digest(supplied.encode(), TOKEN.encode()):
            return JSONResponse({"detail": "unauthorized"}, status_code=401)
    return await call_next(request)


# Clean page URLs (hub.goelagents.in/agents/hello): any browser GET that is not an API, asset or
# probe path gets the app shell, and the client router draws the page. Registered after guard,
# so it runs first: the shell holds no data, and every /api call it makes is still checked.
SERVER_PREFIXES = ("/api", "/static", "/metrics", "/healthz", "/docs", "/redoc", "/openapi.json")


@app.middleware("http")
async def spa_pages(request: Request, call_next):
    path = request.url.path
    if (request.method in ("GET", "HEAD") and not path.startswith(SERVER_PREFIXES)
            and "." not in path.rsplit("/", 1)[-1]):
        return dashboard()
    return await call_next(request)


@app.exception_handler(rag.RagError)
async def _rag(_, exc):
    return JSONResponse({"detail": str(exc)}, status_code=400)


@app.exception_handler(NotFound)
async def _nf(_, exc):
    return JSONResponse({"detail": str(exc)}, status_code=404)


@app.exception_handler(Limited)
async def _lim(_, exc):
    return JSONResponse({"detail": str(exc)}, status_code=429)


@app.exception_handler(Blocked)
async def _blk(_, exc):
    return JSONResponse({"detail": str(exc)}, status_code=422)


@app.exception_handler(wf.WorkflowError)
async def _wfe(_, exc):
    return JSONResponse({"detail": f"workflow: {exc}", "errors": exc.errors}, status_code=400)


# ---------- schemas ----------
class RunIn(BaseModel):
    input: str = Field(min_length=1, max_length=8000)
    debug: bool = False
    wait: bool = True


class RerunIn(BaseModel):
    debug: bool = False


class WorkflowIn(BaseModel):
    yaml: str = Field("", max_length=20000)
    provider: Literal["openrouter", "local"] = "openrouter"


class ProviderIn(BaseModel):
    base_url: str | None = Field(None, max_length=500)
    api_key: str | None = Field(None, max_length=500)
    clear_key: bool = False


class McpIn(BaseModel):
    url: str = Field(min_length=8, max_length=2000)
    headers: dict[str, str] | None = None
    enabled: bool = True


class Case(BaseModel):
    input: str = Field(min_length=1, max_length=8000)
    contains: str = Field(min_length=1, max_length=500)


class EvalIn(BaseModel):
    cases: list[Case] = Field(min_length=1, max_length=50)


class RuleIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    agent: str = "*"
    metric: Literal["error_rate", "p95_ms", "avg_ms", "runs", "tokens", "llm_up"]
    op: Literal[">", ">=", "<", "<=", "=="]
    threshold: float
    window_s: int = Field(300, ge=30, le=86400)
    severity: Literal["info", "warning", "critical"] = "warning"
    enabled: bool = True
    cooldown_s: int = Field(600, ge=60, le=86400)


class SettingsIn(BaseModel):
    webhook_url: str | None = None
    retention_days: int | None = Field(None, ge=1, le=365)


class ImportIn(BaseModel):
    agents: dict[str, AgentConfig] = {}
    rules: list[RuleIn] = []


# ---------- basics ----------
@app.get("/", response_class=HTMLResponse)
def dashboard():
    return HTMLResponse((HERE / "static" / "index.html").read_text(), headers={"Cache-Control": "no-cache"})


@app.get("/healthz")
def healthz():
    return {"ok": True}


@app.get("/api/tools")
def list_tools():
    return [{"name": n, "description": t["description"], "params": list(t["parameters"]["properties"]),
             "required": t["parameters"]["required"]} for n, t in TOOLS.items()]


def _mcp_tool_public(t):
    sch = t.get("inputSchema") or {}
    return {"name": t["name"], "description": (t.get("description") or "")[:300],
            "params": list((sch.get("properties") or {}))[:20], "required": list(sch.get("required") or [])[:20]}


def _read(path):
    try:
        return int(open(path).read().split()[0])
    except Exception:
        return None


def _rss():
    try:
        for line in open("/proc/self/status"):
            if line.startswith("VmRSS"):
                return int(line.split()[1]) * 1024
    except Exception:
        pass
    return None


@app.get("/api/system")
def system():
    with db() as c:
        runs = c.execute("SELECT COUNT(*) FROM runs").fetchone()[0]
    try:
        db_size = os.path.getsize(DB_PATH)
    except OSError:
        db_size = 0
    return {
        "version": VERSION,
        "uptime_s": round(time.time() - START),
        "rss_bytes": _rss(),
        "cgroup_mem_bytes": _read("/sys/fs/cgroup/memory.current") or _read("/sys/fs/cgroup/memory/memory.usage_in_bytes"),
        "cgroup_mem_limit": _read("/sys/fs/cgroup/memory.max") or _read("/sys/fs/cgroup/memory/memory.limit_in_bytes"),
        "load_avg": list(os.getloadavg()) if hasattr(os, "getloadavg") else [],
        "db_bytes": db_size,
        "runs_total": runs,
        "active_runs": int(ACTIVE._value.get()),
        "threads": threading.active_count(),
        "llm_base_url": providers.cfg(providers.DEFAULT_PROVIDER)["base"],
        "default_provider": providers.DEFAULT_PROVIDER,
        "auth_enabled": bool(TOKEN),
        "free_only": FREE_ONLY,
        "alert_interval_s": ALERT_INTERVAL,
        "scheduled_agents": len(_next_due),
        "mcp_connections": len(list_mcp()),
        "live_runs": len(LIVE),
    }


def _provider_public(pid, refresh=False):
    c = providers.cfg(pid)
    up, models = check_llm(pid, max_age=0 if refresh else None)
    st = llm_status(pid)
    return {"id": pid, "label": c["label"], "private": c["private"], "base_url": c["base"],
            "needs_key": providers.PROVIDERS[pid]["needs_key"], "key_set": bool(c["key"]),
            "key_masked": providers.mask(c["key"]), "free_only": c["free_only"], "up": up,
            "models": models, "error": st.get("error"), "checked_at": st.get("ts")}


@app.get("/api/health")
def health():
    up, models = check_llm()
    return {"llm_up": up, "llm_base_url": providers.cfg(providers.DEFAULT_PROVIDER)["base"], "models": models,
            "free_only": FREE_ONLY, "default_provider": providers.DEFAULT_PROVIDER,
            "providers": [_provider_public(p) for p in providers.PROVIDERS]}


@app.get("/api/providers")
def providers_list():
    return [_provider_public(p) for p in providers.PROVIDERS]


@app.put("/api/providers/{pid}")
def provider_put(pid: str, body: ProviderIn):
    if pid not in providers.PROVIDERS:
        raise NotFound(f"provider '{pid}' not found")
    if body.base_url is not None:
        if body.base_url and not body.base_url.startswith(("http://", "https://")):
            raise HTTPException(400, "base_url must start with http:// or https://")
        set_setting(f"provider_{pid}_base_url", body.base_url.strip())
    if body.clear_key:
        set_setting(f"provider_{pid}_api_key", "")
    elif body.api_key:
        set_setting(f"provider_{pid}_api_key", body.api_key.strip())
    log_event("info", "config", f"provider {pid} updated" + (" (API key changed)" if body.api_key or body.clear_key else ""))
    return _provider_public(pid, refresh=True)


@app.get("/api/providers/{pid}/catalog")
def provider_catalog(pid: str, refresh: bool = False):
    """Models with description, capabilities, measured usage here and the last benchmark."""
    if pid not in providers.PROVIDERS:
        raise NotFound(f"provider '{pid}' not found")
    _, models = check_llm(pid, max_age=0 if refresh else None)
    return catalog.catalog(pid, models, refresh)


class BenchIn(BaseModel):
    provider: Literal["openrouter", "local"]
    model: str = Field(min_length=1, max_length=200)


@app.post("/api/models/benchmark")
def model_benchmark(body: BenchIn):
    """Run three small probes against a model (about three requests) and store the result."""
    return benchmark_model(body.provider, body.model)


@app.get("/api/privacy/prompt")
def privacy_prompt():
    return {"prompt": PRIVACY_PROMPT}


@app.get("/api/privacy/pii")
def privacy_pii():
    """Presidio status and the entity types it can detect."""
    return pii.status()


class AnalyzeIn(BaseModel):
    text: str = Field(max_length=20000)
    pii_engine: Literal["presidio", "regex"] = "presidio"
    pii_threshold: float = Field(0.5, ge=0.1, le=1.0)
    pii_entities: list[str] = Field(default_factory=list, max_length=60)
    pseudonymize: bool = False


@app.post("/api/privacy/analyze")
def privacy_analyze(body: AnalyzeIn):
    """Dry run of an agent's PII settings on sample text. Nothing is stored or logged."""
    g = body.model_dump()
    eng = privacy.engine(g)
    spans = pii.analyze(body.text, body.pii_entities or None, body.pii_threshold) if eng == "presidio" else []
    counts = {}
    redacted = privacy.redact(body.text, counts, g, privacy.Vault() if body.pseudonymize else None)
    return {"engine": eng, "spans": spans, "scan": privacy.scan(body.text, g), "redacted": redacted, "masked": counts}


# ---------- agents ----------
@app.get("/api/agents")
def agents_list():
    out = list_agents()
    for a in out:
        a["workflow_summary"] = wf.summary(a["workflow"])
    return out


def _validate_agent(body: AgentConfig, check_connections=True):
    bad = [t for t in body.tools if t not in TOOLS]
    if bad:
        raise HTTPException(400, f"unknown tools: {bad}")
    names = {m["name"] for m in list_mcp()}
    if check_connections:
        missing = [m for m in body.mcp_servers if m not in names]
        if missing:
            raise HTTPException(400, f"unknown MCP connections: {missing}")
    try:
        check_model(body.model, body.provider)
    except Limited as exc:
        raise HTTPException(400, str(exc))
    spec = wf.parse(body.workflow, mcp_names=names if check_connections else None,
                    check_model=lambda m: check_model(m, body.provider))
    problem = local_only_problem(body.model_dump(), spec)
    if problem:
        raise HTTPException(400, problem)


@app.put("/api/agents/{name}")
def upsert_agent(name: str, body: AgentConfig):
    if not NAME_RE.match(name):
        raise HTTPException(400, "name must match [a-z0-9_-], 1 to 40 characters")
    _validate_agent(body)
    with db() as c:
        c.execute(
            "INSERT INTO agents(name,config,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET "
            "config=excluded.config, updated_at=excluded.updated_at",
            (name, body.model_dump_json(), time.time()),
        )
    log_event("info", "config", f"agent {name} saved")
    return get_agent(name)


def _require_free(model):
    try:
        check_model(model)
    except Limited as exc:
        raise HTTPException(400, str(exc))


@app.delete("/api/agents/{name}")
def delete_agent(name: str):
    get_agent(name)
    with db() as c:
        c.execute("DELETE FROM agents WHERE name=?", (name,))
    log_event("warn", "config", f"agent {name} deleted")
    return {"deleted": name}


@app.post("/api/agents/{name}/run")
def run(name: str, body: RunIn):
    agent = get_agent(name)
    if not agent["enabled"]:
        raise HTTPException(409, f"agent '{name}' is disabled")
    if body.wait:
        return run_agent(agent, body.input, "api", body.debug)
    return run_agent_async(agent, body.input, "ui", body.debug)


@app.post("/api/agents/{name}/eval")
def evaluate(name: str, body: EvalIn):
    agent = get_agent(name)
    results = []
    for case in body.cases:
        try:
            r = run_agent(agent, case.input, "eval")
            passed = r["status"] == "ok" and case.contains.lower() in r["output"].lower()
            results.append({"input": case.input, "passed": passed, "output": r["output"][:300], "error": r["error"]})
        except Limited as exc:
            results.append({"input": case.input, "passed": False, "output": "", "error": str(exc)})
    ratio = sum(x["passed"] for x in results) / len(results)
    EVAL_RATIO.labels(name).set(ratio)
    log_event("info", "eval", f"{name} pass ratio {ratio:.0%}")
    return {"agent": name, "pass_ratio": ratio, "results": results}


# ---------- runs and stats ----------
@app.get("/api/runs")
def runs_list(limit: int = 30, agent: str | None = None, status: str | None = None, q: str | None = None):
    sql, args = "SELECT id,agent,source,input,output,status,error,latency_ms,prompt_tokens," \
                "completion_tokens,tool_calls,steps,started_at FROM runs WHERE 1=1", []
    if agent:
        sql += " AND agent=?"
        args.append(agent)
    if status:
        sql += " AND status=?"
        args.append(status)
    if q:
        sql += " AND (input LIKE ? OR output LIKE ? OR error LIKE ?)"
        args += [f"%{q}%"] * 3
    sql += " ORDER BY id DESC LIMIT ?"
    args.append(max(1, min(limit, 200)))
    with db() as c:
        return [dict(r) for r in c.execute(sql, args).fetchall()]


def _legacy_steps(d):
    """Runs from before workflows: present the agent loop as one step built from its trace."""
    logs = []
    for t in d["trace"]:
        if t.get("t") == "llm":
            logs.append({"ts": d["started_at"], "level": "info",
                         "msg": f"LLM turn {t.get('step')}: {t.get('ms')}ms · {t.get('prompt_tokens')}+"
                                f"{t.get('completion_tokens')} tokens · {t.get('tool_calls')} tool calls"})
            if t.get("content"):
                logs.append({"ts": d["started_at"], "level": "info", "msg": "Answer: " + t["content"]})
        else:
            logs.append({"ts": d["started_at"], "level": "info", "msg": f"→ {t.get('name')}({t.get('args')})"})
            logs.append({"ts": d["started_at"], "level": "info", "msg": f"← {t.get('name')}: {t.get('result')}"})
    if d.get("error"):
        logs.append({"ts": d["started_at"], "level": "error", "msg": "Error: " + d["error"]})
    end = d["started_at"] + (d["latency_ms"] or 0) / 1000
    return {"name": "agent run (before workflows)", "steps": [{
        "id": "agent", "name": "Run agent", "uses": "agent", "kind": "agent", "if": "success()",
        "continue_on_error": False, "status": "success" if d["status"] == "ok" else "failure",
        "started_at": d["started_at"], "ended_at": end, "output": d["output"] or "", "error": d.get("error"),
        "logs": logs}]}


def _run_data(run_id):
    live = LIVE.get(run_id)
    if live:
        return live.snapshot()
    with db() as c:
        row = c.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
    if not row:
        raise NotFound(f"run {run_id} not found")
    d = dict(row)
    d["trace"] = json.loads(d["trace"] or "[]")
    w = json.loads(d["wf_steps"]) if d.get("wf_steps") else _legacy_steps(d)
    d["workflow_name"], d["wf_steps"], d["workflow_on"] = w["name"], w["steps"], w.get("on") or ["manual"]
    d["debug"], d["live"] = bool(d.get("debug")), False
    return d


@app.get("/api/runs/{run_id}")
def run_detail(run_id: int):
    return _run_data(run_id)


@app.post("/api/runs/{run_id}/cancel")
def run_cancel(run_id: int):
    live = LIVE.get(run_id)
    if not live:
        raise HTTPException(409, f"run {run_id} is not running")
    live.cancel.set()
    log_event("warn", "run", f"#{run_id} cancel requested")
    return {"cancelling": run_id}


@app.post("/api/runs/{run_id}/rerun")
def run_rerun(run_id: int, body: RerunIn):
    old = _run_data(run_id)
    agent = get_agent(old["agent"])
    if not agent["enabled"]:
        raise HTTPException(409, f"agent '{agent['name']}' is disabled")
    return run_agent_async(agent, old["input"], "rerun", body.debug)


@app.post("/api/runs/{run_id}/explain")
def run_explain(run_id: int):
    """Explain why a run failed, using the run's agent model (free-only and guardrails apply)."""
    d = _run_data(run_id)
    if run_id in LIVE:
        raise HTTPException(409, f"run {run_id} is still running")
    agent = get_agent(d["agent"])
    try:
        return explain_run(d, agent)
    except (Limited, NotFound):
        raise
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"the model call failed: {exc.response.status_code} {exc.response.text[:300]}")
    except Exception as exc:
        raise HTTPException(502, f"the model call failed: {type(exc).__name__}: {exc}")


def _ts(t):
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int((t % 1) * 1000):03d}Z"


@app.get("/api/runs/{run_id}/logs", response_class=PlainTextResponse)
def run_logs(run_id: int):
    d = _run_data(run_id)
    out = [f"{_ts(d['started_at'])} Run #{d['id']} · agent {d['agent']} · workflow {d['workflow_name']} · "
           f"status {d['status']}" + (" · debug logging" if d.get("debug") else "")]
    for s in d["wf_steps"]:
        out.append(f"{_ts(s['started_at'] or d['started_at'])} ##[group]{s['name']} ({s['uses']}) · {s['status']}")
        for ln in s["logs"]:
            tag = {"debug": "##[debug]", "warn": "##[warning]", "error": "##[error]"}.get(ln["level"], "")
            for part in str(ln["msg"]).splitlines() or [""]:
                out.append(f"{_ts(ln['ts'])} {tag}{part}")
        out.append(f"{_ts(s['ended_at'] or s['started_at'] or d['started_at'])} ##[endgroup]")
    if d.get("error"):
        out.append(f"##[error]{d['error']}")
    return "\n".join(out) + "\n"


# ---------- workflows ----------
@app.get("/api/workflow/templates")
def workflow_templates():
    out = []
    for t in wf.TEMPLATES:
        spec = wf.parse(t["yaml"])
        out.append({**t, "steps": wf.public_steps(spec), "privacy": spec["privacy"], "env": spec["env"]})
    return out


@app.get("/api/workflow/snippets")
def workflow_snippets():
    return wf.SNIPPETS


@app.post("/api/workflow/validate")
def workflow_validate(body: WorkflowIn):
    try:
        spec = wf.parse(body.yaml, mcp_names={m["name"] for m in list_mcp()},
                        check_model=lambda m: check_model(m, body.provider))
    except wf.WorkflowError as exc:
        return {"ok": False, "errors": exc.errors}
    return {"ok": True, "name": spec["name"], "description": spec["description"], "on": spec["on"],
            "env": spec["env"], "privacy": spec["privacy"], "steps": wf.public_steps(spec)}


# ---------- MCP connections ----------
def _mcp_public(m):
    st = mcp_client.STATUS.get(m["name"]) or {}
    return {"name": m["name"], "url": m["url"], "enabled": m["enabled"], "header_names": sorted(m["headers"]),
            "tools": st.get("tools"), "ok": st.get("ok"), "error": st.get("error"), "checked_at": st.get("ts"),
            "server": st.get("server"), "updated_at": m["updated_at"]}


@app.get("/api/mcp")
def mcp_list():
    return [_mcp_public(m) for m in list_mcp()]


@app.put("/api/mcp/{name}")
def mcp_put(name: str, body: McpIn):
    if not MCP_NAME_RE.match(name):
        raise HTTPException(400, "name must match [a-z0-9_-], 1 to 30 characters")
    if not body.url.startswith(("http://", "https://")):
        raise HTTPException(400, "url must start with http:// or https://")
    old = get_mcp(name)
    headers = body.headers if body.headers is not None else (old["headers"] if old else {})
    put_mcp(name, body.url.strip(), headers, body.enabled)
    mcp_client.forget(name)
    log_event("info", "config", f"MCP connection {name} saved")
    return _mcp_public(get_mcp(name))


@app.delete("/api/mcp/{name}")
def mcp_delete(name: str):
    delete_mcp(name)
    mcp_client.forget(name)
    log_event("warn", "config", f"MCP connection {name} deleted")
    return {"deleted": name}


@app.post("/api/mcp/{name}/test")
def mcp_test(name: str):
    m = get_mcp(name)
    if not m:
        raise NotFound(f"MCP connection '{name}' not found")
    mcp_client.forget(name)
    t0 = time.time()
    try:
        tools = mcp_client.list_tools(m, max_age=0)
    except Exception as exc:
        log_event("error", "mcp", f"{name}: test failed: {type(exc).__name__}: {str(exc)[:200]}")
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}"[:500]}
    log_event("info", "mcp", f"{name}: connected, {len(tools)} tools")
    return {"ok": True, "ms": round((time.time() - t0) * 1000), "server": mcp_client.STATUS[name].get("server"),
            "tools": [_mcp_tool_public(t) for t in tools]}


@app.get("/api/mcp/{name}/tools")
def mcp_tools(name: str):
    m = get_mcp(name)
    if not m:
        raise NotFound(f"MCP connection '{name}' not found")
    try:
        tools = mcp_client.list_tools(m)
    except Exception as exc:
        raise HTTPException(502, f"{type(exc).__name__}: {exc}"[:500])
    return [_mcp_tool_public(t) for t in tools]


def _p95(vals):
    vals = sorted(vals)
    return vals[min(len(vals) - 1, int(len(vals) * 0.95))] if vals else 0


def _window(rows):
    done = [r for r in rows if r["status"] in ("ok", "error")]
    ok = sum(r["status"] == "ok" for r in done)
    lat = sorted(r["latency_ms"] or 0 for r in done)
    return {"runs": len(rows), "ok": ok, "errors": len(done) - ok,
            "success_rate": round(ok / len(done) * 100, 1) if done else None,
            "median_ms": lat[len(lat) // 2] if lat else None,
            "tokens": sum((r["prompt_tokens"] or 0) + (r["completion_tokens"] or 0) for r in rows),
            "tool_calls": sum(r["tool_calls"] or 0 for r in rows)}


@app.get("/api/overview")
def overview():
    """Everything the Overview page needs, already judged: what needs attention, agent health, 24h activity."""
    now = time.time()
    day = now - 86400
    with db() as c:
        rows = [dict(r) for r in c.execute(
            "SELECT id,agent,source,status,error,latency_ms,prompt_tokens,completion_tokens,tool_calls,started_at "
            "FROM runs WHERE started_at>=? ORDER BY id", (now - 2 * 86400,))]
        last_runs = {r["agent"]: dict(r) for r in c.execute(
            "SELECT r.id,r.agent,r.status,r.error,r.latency_ms,r.started_at,r.source FROM runs r "
            "JOIN (SELECT agent, MAX(id) mid FROM runs GROUP BY agent) m ON r.id=m.mid")}
        recent_by_agent = {}
        for r in c.execute("SELECT agent,status FROM runs ORDER BY id DESC LIMIT 500"):
            recent_by_agent.setdefault(r["agent"], []).append(r["status"])
        firing = [dict(r) for r in c.execute("SELECT id,rule_name,agent,severity,message,started_at FROM alerts "
                                             "WHERE state='firing' ORDER BY started_at DESC")]
    cur = [r for r in rows if r["started_at"] >= day]
    prev = [r for r in rows if r["started_at"] < day]
    hours = []
    for h in range(24):
        t0 = now - (24 - h) * 3600
        b = [r for r in cur if t0 <= r["started_at"] < t0 + 3600]
        hours.append({"t": t0, "ok": sum(r["status"] == "ok" for r in b), "error": sum(r["status"] == "error" for r in b),
                      "other": sum(r["status"] not in ("ok", "error") for r in b)})

    provs = {p: _provider_public(p) for p in providers.PROVIDERS}
    agents, attention = [], []
    for a in list_agents():
        name = a["name"]
        mine = [r for r in cur if r["agent"] == name]
        w = _window(mine)
        streak = 0
        for st in recent_by_agent.get(name, []):
            if st != "error":
                break
            streak += 1
        problem = None
        try:
            check_model(a["model"], a["provider"])
        except Exception as exc:
            problem = str(exc)
        spec = wf.summary(a["workflow"])
        g = a["guardrails"]
        p = provs[a["provider"]]
        agents.append({
            "name": name, "provider": a["provider"], "provider_label": p["label"], "private": p["private"],
            "model": a["model"], "enabled": a["enabled"], "steps": len(spec["steps"]), "workflow": spec["name"],
            "tags": a.get("tags", []), "last": last_runs.get(name), "fail_streak": streak, **{f"d_{k}": v for k, v in w.items()},
            "schedule_seconds": a["schedule_seconds"] if a["schedule_input"] else 0, "next_run_at": _next_due.get(name),
            "protected": bool(g["privacy_mode"] and g["redact"]), "model_problem": problem,
        })
        if not a["enabled"]:
            continue
        if problem:
            attention.append({"level": "error", "title": f"{name} can't run its model",
                              "detail": problem, "action": "Configure", "href": f"/agents/{name}", "agent": name})
        if streak:
            lr = last_runs[name]
            attention.append({"level": "error", "title": f"{name} failed " + (f"{streak} runs in a row" if streak > 1 else "its last run"),
                              "detail": (lr.get("error") or "")[:240], "action": f"Open run #{lr['id']}", "href": f"/runs/{lr['id']}", "agent": name})
        if not p["private"] and not (g["privacy_mode"] and g["redact"]):
            attention.append({"level": "warn", "title": f"{name} sends prompts to the cloud without full privacy guardrails",
                              "detail": "Privacy mode or redaction is off for a cloud model.", "action": "Guardrails", "href": f"/agents/{name}", "agent": name})
    used = {a["provider"] for a in agents if a["enabled"]}
    for pid in used:
        p = provs[pid]
        if not p["up"]:
            attention.append({"level": "error", "title": f"{p['label']} is unreachable", "detail": p.get("error") or "",
                              "action": "Settings", "href": "/settings"})
        elif p.get("needs_key") and not p.get("key_set"):
            attention.append({"level": "error", "title": f"{p['label']} has no API key", "detail": "Agents on this provider will fail.",
                              "action": "Settings", "href": "/settings"})
    for f in firing:
        attention.append({"level": "error" if f["severity"] == "critical" else "warn", "title": f"Alert: {f['rule_name']}",
                          "detail": f["message"] or "", "action": "Alerts", "href": "/alerts", "since": f["started_at"]})
    if not pii.status()["available"] and not pii.status()["loading"]:
        attention.append({"level": "warn", "title": "Presidio is unavailable", "detail": "Personal-data detection fell back to regex rules.",
                          "action": "Server logs", "href": "/logs"})
    attention.sort(key=lambda x: x["level"] != "error")
    sched = sorted((a for a in agents if a["enabled"] and a["schedule_seconds"] and a["next_run_at"]), key=lambda a: a["next_run_at"])
    return {"now": now, "day": _window(cur), "prev_day": _window(prev), "hours": hours, "agents": agents,
            "attention": attention, "providers": list(provs.values()), "live_runs": len(LIVE),
            "next_scheduled": [{"agent": a["name"], "at": a["next_run_at"], "every": a["schedule_seconds"]} for a in sched[:5]]}


@app.get("/api/stats")
def stats(minutes: int = 60):
    minutes = max(1, min(minutes, 10080))
    since = time.time() - minutes * 60
    out = {a["name"]: {"agent": a["name"], "runs": 0, "errors": 0, "avg_ms": 0, "p95_ms": 0, "tokens": 0,
                       "tool_calls": 0, "last_run_at": None} for a in list_agents()}
    with db() as c:
        rows = c.execute(
            "SELECT agent,status,latency_ms,prompt_tokens+completion_tokens tok,tool_calls "
            "FROM runs WHERE started_at>=? AND status IN ('ok','error')", (since,)).fetchall()
        last = {r[0]: r[1] for r in c.execute("SELECT agent, MAX(started_at) FROM runs GROUP BY agent")}
    lat: dict[str, list] = {}
    for r in rows:
        s = out.setdefault(r["agent"], {"agent": r["agent"], "runs": 0, "errors": 0, "avg_ms": 0, "p95_ms": 0,
                                         "tokens": 0, "tool_calls": 0, "last_run_at": None})
        s["runs"] += 1
        s["errors"] += r["status"] != "ok"
        s["tokens"] += r["tok"] or 0
        s["tool_calls"] += r["tool_calls"] or 0
        lat.setdefault(r["agent"], []).append(r["latency_ms"])
    for name, s in out.items():
        v = lat.get(name, [])
        s["avg_ms"] = sum(v) / len(v) if v else 0
        s["p95_ms"] = _p95(v)
        s["last_run_at"] = last.get(name)
    return {"minutes": minutes, "agents": list(out.values())}


@app.get("/api/timeseries")
def timeseries(minutes: int = 60, agent: str | None = None):
    minutes = max(5, min(minutes, 1440))
    n, now = 60, time.time()
    start, size = now - minutes * 60, minutes * 60 / 60
    sql = ("SELECT started_at,status,latency_ms,prompt_tokens+completion_tokens tok FROM runs "
           "WHERE started_at>=? AND status IN ('ok','error')")
    args = [start]
    if agent:
        sql += " AND agent=?"
        args.append(agent)
    with db() as c:
        rows = c.execute(sql + " LIMIT 50000", args).fetchall()
    buckets = [{"t": start + i * size, "runs": 0, "errors": 0, "tokens": 0, "lat": []} for i in range(n)]
    for r in rows:
        b = buckets[min(n - 1, int((r["started_at"] - start) / size))]
        b["runs"] += 1
        b["errors"] += r["status"] != "ok"
        b["tokens"] += r["tok"] or 0
        b["lat"].append(r["latency_ms"])
    return [{"t": b["t"], "runs": b["runs"], "errors": b["errors"], "tokens": b["tokens"],
             "avg_ms": sum(b["lat"]) / len(b["lat"]) if b["lat"] else 0, "p95_ms": _p95(b["lat"])}
            for b in buckets]


# ---------- alerts ----------
@app.get("/api/rules")
def rules_list():
    with db() as c:
        return [dict(r) for r in c.execute("SELECT * FROM rules ORDER BY id")]


def _check_rule_agent(rule: RuleIn):
    if rule.agent != "*":
        get_agent(rule.agent)


@app.post("/api/rules")
def rule_create(rule: RuleIn):
    _check_rule_agent(rule)
    with db() as c:
        if c.execute("SELECT 1 FROM rules WHERE name=?", (rule.name,)).fetchone():
            raise HTTPException(409, "a rule with this name exists")
        rid = c.execute(
            "INSERT INTO rules(name,agent,metric,op,threshold,window_s,severity,enabled,cooldown_s) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (rule.name, rule.agent, rule.metric, rule.op, rule.threshold, rule.window_s,
             rule.severity, int(rule.enabled), rule.cooldown_s),
        ).lastrowid
    log_event("info", "config", f"rule '{rule.name}' created")
    return {"id": rid}


@app.put("/api/rules/{rule_id}")
def rule_update(rule_id: int, rule: RuleIn):
    _check_rule_agent(rule)
    with db() as c:
        if not c.execute("SELECT 1 FROM rules WHERE id=?", (rule_id,)).fetchone():
            raise NotFound(f"rule {rule_id} not found")
        c.execute(
            "UPDATE rules SET name=?,agent=?,metric=?,op=?,threshold=?,window_s=?,severity=?,enabled=?,"
            "cooldown_s=? WHERE id=?",
            (rule.name, rule.agent, rule.metric, rule.op, rule.threshold, rule.window_s,
             rule.severity, int(rule.enabled), rule.cooldown_s, rule_id),
        )
    log_event("info", "config", f"rule '{rule.name}' updated")
    return {"id": rule_id}


@app.delete("/api/rules/{rule_id}")
def rule_delete(rule_id: int):
    with db() as c:
        c.execute("DELETE FROM rules WHERE id=?", (rule_id,))
    log_event("warn", "config", f"rule {rule_id} deleted")
    return {"deleted": rule_id}


@app.get("/api/alerts")
def alerts_list(state: str = "all", limit: int = 50):
    sql, args = "SELECT * FROM alerts", []
    if state in ("firing", "resolved"):
        sql += " WHERE state=?"
        args.append(state)
    sql += " ORDER BY id DESC LIMIT ?"
    args.append(max(1, min(limit, 500)))
    with db() as c:
        return [dict(r) for r in c.execute(sql, args)]


@app.post("/api/alerts/test")
def alert_test():
    return alerts.notify("TEST", "info", "Agent HQ webhook test")


# ---------- settings, events, config ----------
def _mask(url):
    return "" if not url else re.sub(r"^(https?://[^/]+/).*(.{4})$", r"\1...\2", url)


@app.get("/api/settings")
def settings_get():
    url = get_setting("webhook_url", "")
    return {"webhook_set": bool(url), "webhook_masked": _mask(url),
            "retention_days": int(get_setting("retention_days", "14"))}


@app.put("/api/settings")
def settings_put(body: SettingsIn):
    if body.webhook_url is not None:
        if body.webhook_url and not body.webhook_url.startswith(("http://", "https://")):
            raise HTTPException(400, "webhook_url must start with http:// or https://")
        set_setting("webhook_url", body.webhook_url)
    if body.retention_days is not None:
        set_setting("retention_days", body.retention_days)
    log_event("info", "config", "settings updated")
    return settings_get()


@app.get("/api/events")
def events(after: int = 0, limit: int = 100):
    limit = max(1, min(limit, 500))
    with db() as c:
        if after:
            rows = c.execute("SELECT * FROM events WHERE id>? ORDER BY id LIMIT ?", (after, limit)).fetchall()
        else:
            rows = c.execute("SELECT * FROM events ORDER BY id DESC LIMIT ?", (limit,)).fetchall()[::-1]
    return [dict(r) for r in rows]


@app.get("/api/export/config")
def export_config():
    with db() as c:
        rules = [{k: r[k] for k in ("name", "agent", "metric", "op", "threshold", "window_s", "severity",
                                    "cooldown_s")} | {"enabled": bool(r["enabled"])}
                 for r in c.execute("SELECT * FROM rules ORDER BY id")]
    agents = {a["name"]: {k: v for k, v in a.items() if k not in DERIVED} for a in list_agents()}
    return {"version": VERSION, "agents": agents, "rules": rules}


@app.post("/api/import/config")
def import_config(body: ImportIn):
    for name, cfg in body.agents.items():
        if not NAME_RE.match(name):
            raise HTTPException(400, f"invalid agent '{name}'")
        _validate_agent(cfg, check_connections=False)
    with db() as c:
        for name, cfg in body.agents.items():
            c.execute(
                "INSERT INTO agents(name,config,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET "
                "config=excluded.config, updated_at=excluded.updated_at",
                (name, cfg.model_dump_json(), time.time()),
            )
        for r in body.rules:
            c.execute(
                "INSERT INTO rules(name,agent,metric,op,threshold,window_s,severity,enabled,cooldown_s) "
                "VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET agent=excluded.agent,"
                "metric=excluded.metric,op=excluded.op,threshold=excluded.threshold,window_s=excluded.window_s,"
                "severity=excluded.severity,enabled=excluded.enabled,cooldown_s=excluded.cooldown_s",
                (r.name, r.agent, r.metric, r.op, r.threshold, r.window_s, r.severity, int(r.enabled), r.cooldown_s),
            )
    log_event("info", "config", f"imported {len(body.agents)} agents, {len(body.rules)} rules")
    return {"agents": len(body.agents), "rules": len(body.rules)}


# ---------- knowledge base (RAG) ----------
class IngestDoc(BaseModel):
    source: str = Field(min_length=1, max_length=300)
    text: str = Field(max_length=2_000_000)


class IngestIn(BaseModel):
    documents: list[IngestDoc] | None = Field(None, max_length=500)
    prune: bool | None = None


class SearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=4000)
    k: int = Field(4, ge=1, le=20)


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    session_id: str | None = Field(None, max_length=40)
    use_cache: bool = True


class RagConfigIn(BaseModel):
    embed_model: str | None = Field(None, max_length=120)
    embed_mode: Literal["none", "input_type", "prefix"] | None = None
    chat_model: str | None = Field(None, max_length=120)
    chat_provider: Literal["openrouter", "local"] | None = None
    retrieval: Literal["dense", "hybrid"] | None = None
    bm25_weight: float | None = Field(None, ge=0, le=2)
    chunk_chars: int | None = Field(None, ge=200, le=4000)
    overlap_chars: int | None = Field(None, ge=0, le=1000)
    top_k: int | None = Field(None, ge=1, le=12)
    min_score: float | None = Field(None, ge=0, le=1)
    semantic_cache: float | None = Field(None, ge=0.8, le=1)
    cache_ttl_s: int | None = Field(None, ge=0, le=30 * 86400)
    deny_data_collection: bool | None = None


@app.get("/api/rag/stats")
def rag_stats():
    return rag.stats()


@app.put("/api/rag/config")
def rag_config(body: RagConfigIn):
    ch = body.model_dump(exclude_none=True)
    provider = ch.get("chat_provider") or rag.config()["chat_provider"]
    if "chat_model" in ch and provider == "openrouter":
        _require_free(ch["chat_model"])
    if "chat_provider" in ch and "chat_model" not in ch:
        raise HTTPException(400, "changing the chat provider needs a chat_model for it")
    if "embed_model" in ch and not (ch["embed_model"].endswith(":free") or ch["embed_model"].startswith("ollama/")):
        if providers.FREE_ONLY:
            raise HTTPException(400, "free-only mode: pick a ':free' embedding model or a local 'ollama/' one")
    cfg = rag.save_config(ch)
    log_event("info", "rag", f"config changed: {', '.join(ch)}")
    return cfg


@app.post("/api/rag/ingest")
def rag_ingest(body: IngestIn):
    """Ingest the posted documents, or the knowledge folder when none are posted."""
    docs = [d.model_dump() for d in body.documents] if body.documents else None
    return rag.ingest(docs, prune=body.prune)


@app.delete("/api/rag/documents")
def rag_delete_doc(source: str):
    if not rag.delete_document(source):
        raise HTTPException(404, "no such document")
    return {"deleted": source}


@app.post("/api/rag/search")
def rag_search(body: SearchIn):
    """Retrieval only, no model call: what the chatbot would be given for this question."""
    counts = {}
    masked = privacy.redact(body.query, counts, rag._guard(rag.config()), privacy.Vault())
    hits, _, mode = rag.search(masked, body.k)
    return {"masked_query": masked, "pii_masked": counts, "retrieval": mode, "hits": rag._sources(hits)}


@app.post("/api/rag/chat")
def rag_chat(body: ChatIn):
    return rag.chat(body.message, body.session_id, body.use_cache)


@app.get("/api/rag/sessions")
def rag_sessions():
    return rag.sessions()


@app.get("/api/rag/sessions/{sid}")
def rag_session(sid: str):
    s = rag.session(sid)
    if not s:
        raise HTTPException(404, "no such session")
    return s


@app.delete("/api/rag/sessions/{sid}")
def rag_session_delete(sid: str):
    return {"deleted": rag.delete_session(sid)}


@app.get("/api/rag/memories")
def rag_memories():
    return rag.memories()


@app.delete("/api/rag/memories/{mid}")
def rag_forget(mid: int):
    return {"deleted": rag.forget(mid)}


@app.delete("/api/rag/cache")
def rag_cache_clear():
    with db() as c:
        n = c.execute("DELETE FROM rag_answer_cache").rowcount
    return {"cleared": n}


@app.get("/metrics")
def metrics():
    check_llm()
    UPTIME.set(time.time() - START)
    for sev in ("info", "warning", "critical"):
        ALERTS_FIRING.labels(sev).set(0)
    with db() as c:
        for sev, n in c.execute("SELECT severity, COUNT(*) FROM alerts WHERE state='firing' GROUP BY severity"):
            ALERTS_FIRING.labels(sev).set(n)
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
