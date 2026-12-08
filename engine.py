import json
import os
import re
import threading
import time
import traceback

import httpx
from prometheus_client import Counter, Gauge, Histogram
from pydantic import BaseModel, Field, field_validator

from typing import Literal

import catalog
import mcp_client
import pii
import privacy
import providers
import workflow as wf
from db import db, get_mcp, log_event
from providers import DEFAULT_PROVIDER, FREE_ONLY
from tools import TOOLS, run_tool, tool_schemas

DEFAULT_MODEL = os.getenv("HQ_DEFAULT_MODEL", "llama3.1")
MAX_CONCURRENCY = int(os.getenv("HQ_MAX_CONCURRENCY", "4"))
LLM_CHECK_S = int(os.getenv("HQ_LLM_CHECK_S", "30"))
MAX_LOG_LINES = 3000

RUNS = Counter("hq_runs_total", "Agent runs", ["agent", "status"])
LATENCY = Histogram(
    "hq_run_seconds", "Agent run latency in seconds", ["agent"],
    buckets=(0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300),
)
TOKENS = Counter("hq_tokens_total", "Tokens used", ["agent", "kind"])
TOOL_CALLS = Counter("hq_tool_calls_total", "Tool calls", ["agent", "tool"])
STEPS = Counter("hq_workflow_steps_total", "Workflow steps", ["agent", "kind", "status"])
LLM_UP = Gauge("hq_llm_up", "1 when the LLM endpoint answers")
ACTIVE = Gauge("hq_active_runs", "Runs in flight")
EVAL_RATIO = Gauge("hq_eval_pass_ratio", "Pass ratio of the last eval", ["agent"])

_sem = threading.BoundedSemaphore(MAX_CONCURRENCY)


class NotFound(Exception):
    pass


class Limited(Exception):
    pass


class Cancelled(Exception):
    pass


class Blocked(Exception):
    """A guardrail refused the run."""


class Guardrails(BaseModel):
    privacy_mode: bool = True          # prepend the privacy rule set to the system prompt
    redact: bool = True                # mask secrets and personal data before models, MCP servers, logs and storage
    block_secrets: bool = False        # refuse runs whose input contains credentials
    deny_data_collection: bool = True  # OpenRouter: only route to providers that do not store or train on prompts
    zdr: bool = False                  # OpenRouter: only zero-data-retention endpoints
    pii_engine: Literal["presidio", "regex"] = "presidio"  # how personal data is found (secrets always use patterns)
    pii_threshold: float = Field(0.5, ge=0.1, le=1.0)       # Presidio: minimum confidence to mask a finding
    pii_entities: list[str] = Field(default_factory=list, max_length=60)  # Presidio: types to mask; empty = defaults
    block_pii: bool = False            # refuse runs whose input contains personal data
    pseudonymize: bool = True          # numbered placeholders ([PERSON_1], [PERSON_2]) that stay the same across a run

    @field_validator("pii_entities")
    @classmethod
    def _entities(cls, v):
        bad = [e for e in v if not re.fullmatch(r"[A-Z][A-Z0-9_]{1,40}", e)]
        if bad:
            raise ValueError(f"not an entity type: {', '.join(bad[:3])}")
        return sorted(set(v))


class AgentConfig(BaseModel):
    provider: Literal["openrouter", "local"] = "openrouter"
    model: str = Field(min_length=1, max_length=200)
    guardrails: Guardrails = Guardrails()
    system_prompt: str = Field("You are a helpful agent.", max_length=8000)
    tools: list[str] = []
    mcp_servers: list[str] = []
    workflow: str = Field("", max_length=20000)
    temperature: float = Field(0.2, ge=0, le=2)
    enabled: bool = True
    max_steps: int = Field(6, ge=1, le=20)
    max_tokens: int = Field(0, ge=0, le=64000)
    timeout_s: int = Field(120, ge=5, le=900)
    retries: int = Field(1, ge=0, le=5)
    rpm_limit: int = Field(0, ge=0, le=100000)
    daily_token_budget: int = Field(0, ge=0)
    schedule_seconds: int = Field(0, ge=0, le=86400)
    schedule_input: str = Field("", max_length=8000)
    tags: list[str] = []

    @field_validator("schedule_seconds")
    @classmethod
    def _sched(cls, v):
        if 0 < v < 30:
            raise ValueError("schedule_seconds must be 0 or at least 30")
        return v

    @field_validator("tags")
    @classmethod
    def _tags(cls, v):
        return [t.strip()[:24] for t in v if t.strip()][:8]


def clip(s, n):
    s = str(s or "")
    return s if len(s) <= n else s[:n] + "..."


# ---------- agents ----------
def agent_dict(row):
    cfg = AgentConfig(**json.loads(row["config"])).model_dump()
    cfg["name"] = row["name"]
    cfg["updated_at"] = row["updated_at"]
    return cfg


def get_agent(name):
    with db() as c:
        row = c.execute("SELECT * FROM agents WHERE name=?", (name,)).fetchone()
    if not row:
        raise NotFound(f"agent '{name}' not found")
    return agent_dict(row)


def list_agents():
    with db() as c:
        rows = c.execute("SELECT * FROM agents ORDER BY name").fetchall()
    return [agent_dict(r) for r in rows]


# ---------- llm health and free-only guard ----------
_llm: dict = {}  # provider id -> {"ts", "up", "models", "error"}


def _all_zero(v):
    """True only when every price in v is a number equal to zero. Anything unreadable counts as paid."""
    if isinstance(v, dict):
        return all(_all_zero(x) for x in v.values())
    if isinstance(v, list):
        return all(_all_zero(x) for x in v)
    if v is None or v == "":
        return True
    try:
        return float(v) == 0
    except (TypeError, ValueError):
        return False


def _is_free(m):
    """Free for sure: every listed price is zero, it is a :free variant (or the free router), and it
    only outputs text. Zero token prices alone are not enough: e.g. music models bill per song."""
    if "pricing" not in m or not _all_zero(m["pricing"]):
        return False
    if not (m.get("id", "").endswith(":free") or m.get("id") == "openrouter/free"):
        return False
    outs = (m.get("architecture") or {}).get("output_modalities") or ["text"]
    return list(outs) == ["text"]


def llm_status(pid):
    return _llm.get(pid) or {"ts": 0.0, "up": False, "models": [], "error": None}


def check_llm(pid=None, max_age=None):
    pid = pid or DEFAULT_PROVIDER
    max_age = LLM_CHECK_S if max_age is None else max_age
    now, cur = time.time(), llm_status(pid)
    if now - cur["ts"] < max_age:
        return cur["up"], cur["models"]
    c, err = providers.cfg(pid), None
    try:
        r = httpx.get(f"{c['base']}/models", timeout=5, headers=providers.headers(c))
        up = r.status_code < 500
        if r.status_code >= 400:
            err = f"HTTP {r.status_code}"
        try:
            data = r.json().get("data", [])
            if c["free_only"]:
                data = [m for m in data if _is_free(m)]
            models = sorted(m["id"] for m in data)
        except Exception:
            models = []
    except Exception as exc:
        up, models, err = False, [], f"{type(exc).__name__}: {exc}"[:200]
    if c["free_only"] and not models:
        up = False  # cannot prove any model is free, so treat the endpoint as unusable
    if pid == "openrouter" and not c["key"]:
        err = "no API key set"
    _llm[pid] = {"ts": now, "up": up, "models": models, "error": err}
    if pid == DEFAULT_PROVIDER:
        LLM_UP.set(1 if up else 0)
    return up, models


def check_model(model, pid=None):
    """Raise Limited unless the model may run: free-only for cloud, installed for local."""
    pid = pid or DEFAULT_PROVIDER
    c = providers.cfg(pid)
    if c["free_only"]:
        up, free = check_llm(pid, max_age=600)
        if not free:
            _llm.pop(pid, None)
            up, free = check_llm(pid)
        if model not in free:
            raise Limited(f"free-only mode: '{model}' is not a free {c['label']} model"
                          + ("" if free else " (could not load the free model list)"))
    elif pid == "local":
        up, have = check_llm(pid, max_age=120)
        if have and model not in have and f"{model}:latest" not in have:
            raise Limited(f"local model '{model}' is not installed in Ollama (have: {', '.join(have)})")


# ---------- limits ----------
def check_limits(agent):
    name, now = agent["name"], time.time()
    with db() as c:
        if agent["rpm_limit"]:
            n = c.execute(
                "SELECT COUNT(*) FROM runs WHERE agent=? AND started_at>?", (name, now - 60)
            ).fetchone()[0]
            if n >= agent["rpm_limit"]:
                raise Limited(f"rate limit: {agent['rpm_limit']} runs per minute for '{name}'")
        if agent["daily_token_budget"]:
            used = c.execute(
                "SELECT COALESCE(SUM(prompt_tokens+completion_tokens),0) FROM runs "
                "WHERE agent=? AND started_at>=?",
                (name, now - now % 86400),
            ).fetchone()[0]
            if used >= agent["daily_token_budget"]:
                raise Limited(f"daily token budget of {agent['daily_token_budget']} used up for '{name}'")


# ---------- runs ----------
LIVE: dict = {}  # run id -> Run while it executes


def _fmt_s(s):
    return f"{s * 1000:.0f}ms" if s < 1 else f"{s:.1f}s"


class Run:
    def __init__(self, agent, text, source, debug, spec, yaml_text):
        self.id = None
        self.agent, self.input, self.source, self.debug = agent, text, source, debug
        self.wf, self.yaml = spec, yaml_text
        self.stats = {"prompt": 0, "completion": 0, "tools": 0, "steps": 0}
        self.trace, self.outputs, self.status_of = [], {}, {}
        self.cancel = threading.Event()
        self.lock = threading.Lock()
        self.status, self.output, self.error = "running", "", None
        self.g = effective_guardrails(agent, spec)
        self.prov = providers.cfg(agent["provider"])
        self.vault = privacy.Vault() if self.g["pseudonymize"] else None  # in memory only, never stored
        self.env = spec.get("env") or {}
        self.attempts, self.attempt = {}, 1
        self.failed = False
        self.placeholders = {}  # placeholder counts per type, kept after the vault is dropped
        self.masked = {}  # kind -> count of values redacted in this run
        self.scan = {"engine": "regex", "findings": []}  # what the input contained, without values
        self.started, self.ended = time.time(), None
        self.steps = [{"id": s["id"], "name": s["name"], "uses": s["uses"], "kind": s["kind"], "if": s["if"],
                       "with": s["with"], "until": s.get("until"), "max_attempts": s.get("max_attempts", 1),
                       "reasoning": s.get("reasoning", "none"), "format": s.get("format", "text"), "attempts": 0,
                       "masked": {}, "continue_on_error": s["continue_on_error"], "status": "queued", "started_at": None,
                       "ended_at": None, "output": "", "error": None, "logs": []} for s in spec["steps"]]

    def red(self, v):
        """Mask data and count what was masked (use once per piece of data)."""
        return privacy.redact_obj(v, self.masked, self.g, self.vault) if self.g["redact"] else v

    def mask(self, v):
        """Mask data for display (logs, trace) without counting it again."""
        return privacy.redact_obj(v, None, self.g, self.vault) if self.g["redact"] else v

    def log(self, step, msg, level="info"):
        if level == "debug" and not self.debug:
            return
        if self.g["redact"]:
            # Data in log lines is masked by the caller; this pattern pass is a safety net. It skips the
            # name detector, which would flag ordinary words in system messages ("Local", "JSON") as people.
            msg = privacy.redact(str(msg), None, {**self.g, "pii_engine": "regex"}, self.vault)
        with self.lock:
            logs = step["logs"]
            if len(logs) < MAX_LOG_LINES:
                logs.append({"ts": time.time(), "level": level, "msg": str(msg)[:12000]})
            elif len(logs) == MAX_LOG_LINES:
                logs.append({"ts": time.time(), "level": "warn", "msg": "log truncated: too many lines"})

    def check_cancel(self):
        if self.cancel.is_set():
            raise Cancelled()

    def ctx(self):
        return {"input": self.input, "agent": self.agent, "run_id": self.id, "env": self.env,
                "outputs": self.outputs, "status": self.status_of, "attempts": self.attempts,
                "attempt": self.attempt, "failed": self.failed, "cancelled": self.cancel.is_set()}

    def wf_json(self):
        with self.lock:
            steps = [{**s, "logs": list(s["logs"])} for s in self.steps]
        return {"name": self.wf["name"], "on": self.wf.get("on", ["manual"]), "steps": steps,
                "privacy": {"redact": self.g["redact"], "pseudonymize": bool(self.g["pseudonymize"]), "engine": privacy.engine(self.g),
                            "placeholders": self.vault.summary() if self.vault else self.placeholders, "masked": dict(self.masked),
                            "local_only": self.wf.get("privacy", {}).get("local_only", False)}}

    def snapshot(self):
        w = self.wf_json()
        return {
            "id": self.id, "agent": self.agent["name"], "source": self.source, "status": self.status,
            "input": self.input, "output": self.output, "error": self.error, "debug": self.debug,
            "latency_ms": round(((self.ended or time.time()) - self.started) * 1000, 1),
            "prompt_tokens": self.stats["prompt"], "completion_tokens": self.stats["completion"],
            "tool_calls": self.stats["tools"], "steps": self.stats["steps"], "started_at": self.started,
            "trace": self.red(list(self.trace)), "workflow_name": w["name"], "workflow_on": w["on"], "wf_steps": w["steps"],
            "workflow": self.yaml,
            "live": self.ended is None,
        }


def _body(run, body):
    """Attach provider-side data-handling preferences required by the agent's guardrails."""
    if run.prov["id"] == "openrouter":
        prefs = {}
        if run.g["deny_data_collection"]:
            prefs["data_collection"] = "deny"
        if run.g["zdr"]:
            prefs["zdr"] = True
        if prefs:
            body["provider"] = prefs
    return body


def _chat(client, body, headers, retries, run=None, step=None, base=None, pid=None):
    """POST a chat completion with retries, and add the outcome to the model's measured stats."""
    pid = pid or (run.prov["id"] if run else DEFAULT_PROVIDER)
    t0 = time.time()
    try:
        data = _chat_once(client, body, headers, retries, run, step, base)
    except Exception as exc:
        catalog.record_call(pid, body.get("model", "?"), 0, error=f"{type(exc).__name__}: {exc}")
        raise
    catalog.record_call(pid, body.get("model", "?"), (time.time() - t0) * 1000,
                        (data.get("usage") or {}).get("completion_tokens") or 0)
    return data


def _chat_once(client, body, headers, retries, run=None, step=None, base=None):
    last = None
    base = base or (run.prov["base"] if run else providers.cfg(DEFAULT_PROVIDER)["base"])
    for attempt in range(retries + 1):
        try:
            r = client.post(f"{base}/chat/completions", json=body, headers=headers)
            if r.status_code >= 500 or r.status_code == 429:
                raise httpx.HTTPStatusError(f"upstream {r.status_code}", request=r.request, response=r)
            r.raise_for_status()
            return r.json()
        except (httpx.TransportError, httpx.HTTPStatusError) as exc:
            last = exc
            if run and step:
                detail = ""
                if isinstance(exc, httpx.HTTPStatusError):
                    try:
                        detail = " " + clip(exc.response.text, 300)
                    except Exception:
                        pass
                run.log(step, f"LLM call failed (attempt {attempt + 1}/{retries + 1}): {exc}{detail}", "warn")
            if isinstance(exc, httpx.HTTPStatusError):
                code = exc.response.status_code
                if code < 500 and code != 429:
                    raise
            if attempt < retries:
                time.sleep(0.5 * 2**attempt)
    raise last


def _usage(run, data):
    usage = data.get("usage") or {}
    pt = usage.get("prompt_tokens", 0) or 0
    ct = usage.get("completion_tokens", 0) or 0
    run.stats["prompt"] += pt
    run.stats["completion"] += ct
    return pt, ct


def _fn_name(server, tool):
    return re.sub(r"[^A-Za-z0-9_-]", "_", f"mcp__{server}__{tool}")[:64]


def _mcp_tools(run, step):
    schemas, mapping = [], {}
    for name in run.agent["mcp_servers"]:
        srv = get_mcp(name)
        if not srv or not srv["enabled"]:
            run.log(step, f"MCP connection '{name}' is missing or disabled, skipping it", "warn")
            continue
        try:
            tools = mcp_client.list_tools(srv, log=lambda m, lvl="debug": run.log(step, m, lvl))
        except Exception as exc:
            run.log(step, f"MCP '{name}': could not list tools: {exc}", "warn")
            continue
        for t in tools:
            fn = _fn_name(name, t["name"])
            mapping[fn] = (srv, t["name"])
            schemas.append({"type": "function", "function": {
                "name": fn, "description": clip(t.get("description") or "", 1000),
                "parameters": t.get("inputSchema") or {"type": "object", "properties": {}}}})
        run.log(step, f"MCP '{name}': {len(tools)} tools available")
    return schemas, mapping


def effective_guardrails(agent, spec):
    """The agent's guardrails, tightened by the workflow's privacy: block. A workflow can add protection, never remove it."""
    g = dict(agent["guardrails"])
    p = (spec or {}).get("privacy") or {}
    if p.get("mask"):
        g["redact"] = True
    if p.get("pseudonymize") is not None:
        g["pseudonymize"] = p["pseudonymize"]
    if p.get("entities"):
        g["pii_entities"] = sorted(set(g.get("pii_entities") or pii.DEFAULT_ENTITIES) | set(p["entities"]))
    return g


def local_only_problem(agent, spec):
    """Why a privacy.local-only workflow can't run with this agent, or None."""
    if not ((spec or {}).get("privacy") or {}).get("local_only"):
        return None
    prov = providers.cfg(agent["provider"])
    models = [s["id"] for s in spec["steps"] if s["kind"] in ("agent", "llm")]
    if models and not prov["private"]:
        return (f"privacy.local-only is set, but this agent uses the cloud provider {prov['label']} for steps "
                f"{', '.join(models)}. Pick the Local provider or remove local-only.")
    mcp = [s["id"] for s in spec["steps"] if s["kind"] == "mcp"]
    if mcp or (any(s["kind"] == "agent" for s in spec["steps"]) and agent.get("mcp_servers")):
        return "privacy.local-only is set, but the workflow calls MCP servers, which may be outside this machine."
    return None


EFFORT_HINT = {"low": "briefly", "medium": "step by step", "high": "thoroughly, step by step, checking each step and considering alternatives"}
_THINK = re.compile(r"<think>([\s\S]*?)</think>", re.I)
_OPEN_THINK = re.compile(r"</?think>", re.I)


def _system_for(run, opts, system):
    extra = []
    eff = opts.get("reasoning", "none")
    if eff != "none" and run.prov["id"] != "openrouter":
        extra.append(f"Before answering, think {EFFORT_HINT[eff]} inside <think></think> tags. "
                     "After the closing tag, give only the final answer.")
    if opts.get("format") == "json":
        extra.append("Reply with one valid JSON object only: no prose, no markdown code fences. "
                     "Keep placeholders such as [PERSON_1] exactly as written.")
    return system + ("\n\n" + "\n".join(extra) if extra else "")


def _split_thinking(run, step, msg):
    """Log the model's reasoning (masked) and return the answer without it."""
    content = msg.get("content") or ""
    thoughts = [t.strip() for t in _THINK.findall(content) if t.strip()]
    if msg.get("reasoning"):
        thoughts.insert(0, str(msg["reasoning"]).strip())
    content = _THINK.sub("", content).strip()
    if _OPEN_THINK.search(content):  # an unclosed <think>: keep the text, the answer is usually at its end
        content = _OPEN_THINK.sub("", content).strip()
    for t in thoughts:
        run.log(step, "Reasoning: " + clip(run.mask(t), 4000), "reason")
    return content


def _request(run, step, client, body, opts):
    """One chat completion with the step's reasoning setting; drops reasoning if the endpoint refuses it."""
    eff = opts.get("reasoning", "none")
    if eff != "none" and run.prov["id"] == "openrouter":
        body["reasoning"] = {"effort": eff}
    try:
        return _chat(client, body, providers.headers(run.prov), run.agent["retries"], run, step)
    except httpx.HTTPStatusError as exc:
        if "reasoning" in body and exc.response.status_code == 400:
            run.log(step, "The endpoint refused the reasoning setting, retrying without it", "warn")
            body.pop("reasoning")
            return _chat(client, body, providers.headers(run.prov), run.agent["retries"], run, step)
        raise


def _json_answer(run, step, client, body, content, opts):
    """For format: json, return the answer as compact JSON, asking the model once more if it isn't valid."""
    if opts.get("format") != "json":
        return content
    val = wf.as_json(content)
    if val is None:
        run.log(step, "The answer is not valid JSON, asking the model to fix it", "warn")
        body["messages"] = body["messages"] + [{"role": "assistant", "content": content},
                                               {"role": "user", "content": "That was not valid JSON. Reply with only the JSON object."}]
        data = _request(run, step, client, body, opts)
        _usage(run, data)
        content = _split_thinking(run, step, data["choices"][0]["message"])
        val = wf.as_json(content)
        if val is None:
            raise RuntimeError("the model did not return valid JSON")
    if isinstance(val, dict):
        run.log(step, "JSON fields: " + run.mask(", ".join(f"{k}={clip(json.dumps(v, ensure_ascii=False), 60)}" for k, v in list(val.items())[:12])))
    return json.dumps(val, ensure_ascii=False)


def _agent_step(run, step, prompt, model, system, opts):
    agent = run.agent
    builtin = tool_schemas(agent["tools"])
    mschemas, mmap = _mcp_tools(run, step)
    schemas = builtin + mschemas
    turns = int(opts.get("max_turns") or agent["max_steps"])
    run.log(step, f"Model {model} · {len(builtin)} built-in tools · {len(mschemas)} MCP tools · up to {turns} LLM turns"
                  + (f" · reasoning {opts['reasoning']}" if opts.get("reasoning", "none") != "none" else "")
                  + (" · JSON answer" if opts.get("format") == "json" else ""))
    messages = [{"role": "system", "content": _system_for(run, opts, system)}, {"role": "user", "content": prompt}]
    with httpx.Client(timeout=agent["timeout_s"]) as client:
        for turn in range(1, turns + 1):
            run.check_cancel()
            run.stats["steps"] += 1
            body = _body(run, {"model": model, "messages": messages, "temperature": opts["temperature"]})
            if agent["max_tokens"]:
                body["max_tokens"] = agent["max_tokens"]
            if schemas:
                body["tools"] = schemas
            run.log(step, f"LLM turn {turn}: sending {len(messages)} messages")
            run.log(step, "request: " + clip(json.dumps(body), 8000), "debug")
            t0 = time.time()
            data = _request(run, step, client, body, opts)
            pt, ct = _usage(run, data)
            msg = data["choices"][0]["message"]
            calls = msg.get("tool_calls") or []
            run.log(step, f"LLM turn {turn}: {_fmt_s(time.time() - t0)} · {pt}+{ct} tokens · "
                          f"{len(calls)} tool calls · served by {data.get('model') or model}")
            if run.debug:
                run.log(step, "response: " + clip(run.mask(json.dumps(data)), 8000), "debug")
            content = _split_thinking(run, step, msg)
            run.trace.append({"t": "llm", "step": turn, "ms": round((time.time() - t0) * 1000),
                              "prompt_tokens": pt, "completion_tokens": ct,
                              "content": clip(run.mask(content), 1000), "tool_calls": len(calls)})
            if not calls:
                run.log(step, "Answer: " + clip(run.mask(content), 2000))
                return _json_answer(run, step, client, body, content, opts)
            if content:
                run.log(step, "Thinking: " + clip(run.mask(content), 600), "reason")
            messages.append({"role": "assistant", "content": msg.get("content") or "", "tool_calls": calls})
            for call in calls:
                run.check_cancel()
                name = call["function"]["name"]
                raw = call["function"].get("arguments") or "{}"
                t1 = time.time()
                try:
                    args = json.loads(raw) if isinstance(raw, str) else raw
                except ValueError:
                    args = None
                run.log(step, f"→ {name}({clip(json.dumps(args) if args is not None else raw, 400)})")
                if args is None:
                    result = "Error: invalid JSON arguments"
                elif name in mmap:
                    srv, tname = mmap[name]
                    try:
                        result = mcp_client.call_tool(srv, tname, run.red(args),  # MCP servers are external
                                                      log=lambda m, lvl="debug": run.log(step, m, lvl))
                    except Exception as exc:
                        result = f"Error: {exc}"
                else:
                    result = run_tool(name, args, agent["tools"])
                run.stats["tools"] += 1
                TOOL_CALLS.labels(agent["name"], name).inc()
                result = run.red(str(result))  # tool output is masked before the model sees it
                run.log(step, f"← {name} {_fmt_s(time.time() - t1)}: {clip(result, 600)}",
                        "warn" if str(result).startswith("Error") else "info")
                run.trace.append({"t": "tool", "name": name, "args": clip(json.dumps(args), 500),
                                  "ms": round((time.time() - t1) * 1000), "result": clip(result, 1000)})
                messages.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": str(result)})
    raise RuntimeError(f"stopped after {turns} LLM turns without a final answer")


def _llm_step(run, step, prompt, model, system, opts):
    agent = run.agent
    body = _body(run, {"model": model, "temperature": opts["temperature"],
                       "messages": [{"role": "system", "content": _system_for(run, opts, system)},
                                    {"role": "user", "content": prompt}]})
    if agent["max_tokens"]:
        body["max_tokens"] = agent["max_tokens"]
    run.check_cancel()
    run.stats["steps"] += 1
    run.log(step, f"Model {model}: single completion, no tools"
                  + (f" · reasoning {opts['reasoning']}" if opts.get("reasoning", "none") != "none" else "")
                  + (" · JSON answer" if opts.get("format") == "json" else "") + f" · temperature {opts['temperature']}")
    run.log(step, "request: " + clip(json.dumps(body), 8000), "debug")
    t0 = time.time()
    with httpx.Client(timeout=agent["timeout_s"]) as client:
        data = _request(run, step, client, body, opts)
        pt, ct = _usage(run, data)
        content = _split_thinking(run, step, data["choices"][0]["message"])
        run.log(step, f"Completed in {_fmt_s(time.time() - t0)} · {pt}+{ct} tokens · served by {data.get('model') or model}")
        if run.debug:
            run.log(step, "response: " + clip(run.mask(json.dumps(data)), 8000), "debug")
        run.trace.append({"t": "llm", "step": run.stats["steps"], "ms": round((time.time() - t0) * 1000),
                          "prompt_tokens": pt, "completion_tokens": ct, "content": clip(run.mask(content), 1000), "tool_calls": 0})
        if not content.strip():
            raise RuntimeError("the model returned an empty answer")
        return _json_answer(run, step, client, body, content, opts)


def _run_step(run, spec, step):
    args = wf.resolve(spec["with"], run.ctx())
    if spec["kind"] in ("agent", "llm"):
        model = str(args.get("model") or run.agent["model"])
        check_model(model, run.prov["id"])
        system = str(args.get("system") or run.agent["system_prompt"])
        if run.g["privacy_mode"]:
            system = privacy.PRIVACY_PROMPT + "\n\nAGENT INSTRUCTIONS:\n" + system
        if run.vault:
            system += ("\n\nPersonal data in this task is replaced by placeholders such as [PERSON_1] or [EMAIL_ADDRESS_2]. "
                       "The same placeholder always means the same value. Use the placeholders as they are; never guess the real values.")
        temp = args.get("temperature")
        opts = {"reasoning": spec.get("reasoning", "none"), "format": spec.get("format", "text"),
                "temperature": float(temp) if temp not in (None, "") else run.agent["temperature"],
                "max_turns": args.get("max-turns")}
        before = dict(run.masked)
        prompt = run.red(str(args.get("prompt") if args.get("prompt") not in (None, "") else run.input))
        new = {k: n - before.get(k, 0) for k, n in run.masked.items() if n - before.get(k, 0)}
        run.log(step, _guard_line(run) + (f" · masked before sending: {privacy.describe(new)}" if new else ""))
        run.log(step, "prompt: " + clip(prompt, 1500))
        if spec["kind"] == "agent":
            return _agent_step(run, step, prompt, model, system, opts)
        return _llm_step(run, step, prompt, model, system, opts)
    run.log(step, "with: " + clip(run.mask(json.dumps(args, ensure_ascii=False)), 1500))
    if spec["kind"] == "tool":
        name = spec["uses"][5:]
        t0 = time.time()
        result = str(TOOLS[name]["fn"](**{k: v if isinstance(v, (int, float, bool)) else wf._text(v) for k, v in (args or {}).items()}))
        result = run.red(result)  # tool output (a file, say) is masked before anything else reads it
        run.stats["tools"] += 1
        TOOL_CALLS.labels(run.agent["name"], name).inc()
        run.trace.append({"t": "tool", "name": name, "args": clip(run.mask(json.dumps(args)), 500),
                          "ms": round((time.time() - t0) * 1000), "result": clip(result, 1000)})
        return result
    _, server, tool = spec["uses"].split("/", 2)
    if run.g["redact"]:
        args = run.red(args)  # MCP servers are external: never send them raw personal data or secrets
    srv = get_mcp(server)
    if not srv:
        raise RuntimeError(f"no MCP connection named '{server}'")
    if not srv["enabled"]:
        raise RuntimeError(f"MCP connection '{server}' is disabled")
    run.log(step, f"Calling {tool} on {srv['url']}")
    t0 = time.time()
    result = run.red(str(mcp_client.call_tool(srv, tool, args, log=lambda m, lvl="debug": run.log(step, m, lvl))))
    run.stats["tools"] += 1
    TOOL_CALLS.labels(run.agent["name"], f"mcp/{server}/{tool}").inc()
    run.trace.append({"t": "tool", "name": f"mcp/{server}/{tool}", "args": clip(json.dumps(args), 500),
                      "ms": round((time.time() - t0) * 1000), "result": clip(result, 1000)})
    return result


def _guard_line(run):
    g, p = run.g, run.prov
    parts = [f"Guardrails · provider {p['label']}" + (" (private, on this machine)" if p["private"] else " (cloud)"),
             "privacy rules " + ("on" if g["privacy_mode"] else "off"),
             "redaction " + (f"on ({_engine_label(g)}{', consistent placeholders' if run.vault else ''})" if g["redact"] else "off")]
    if p["id"] == "openrouter":
        parts.append("data collection " + ("denied" if g["deny_data_collection"] else "allowed"))
        if g["zdr"]:
            parts.append("zero data retention only")
    return " · ".join(parts)


def _engine_label(g):
    if privacy.engine(g) == "presidio":
        return f"Presidio {pii.MODEL}, confidence ≥ {g['pii_threshold']:.2f}"
    if g.get("pii_engine") == "presidio":
        return "regex: Presidio is not available"
    return "regex"


class UntilNotMet(RuntimeError):
    pass


def _attempts(run, spec, st):
    """Run a step once, or until its until: condition holds. Returns the (masked) output."""
    sid, n_max = spec["id"], spec.get("max_attempts", 1)
    out = ""
    for n in range(1, n_max + 1):
        run.check_cancel()
        run.attempt = n
        st["attempts"] = run.attempts[sid] = n
        if n_max > 1:
            run.log(st, f"Attempt {n} of {n_max}", "group")
        out = _run_step(run, spec, st)
        out = run.red(str(out)) if run.g["redact"] else str(out)
        run.outputs[sid] = out  # every later step, and the next attempt, only sees the masked output
        if not spec.get("until"):
            return out
        ok = wf.truthy(wf.evaluate(wf.parse_expr(spec["until"]), run.ctx()))
        run.log(st, f"until: {spec['until']} → {'true, done' if ok else 'false'}", "info" if ok else "warn")
        if ok:
            return out
        run.log(st, "Output: " + clip(out, 1000))
    raise UntilNotMet(f"until: {spec['until']} was still false after {n_max} attempts")


def _execute(run):
    first_err = None
    try:
        if run.steps:
            sc = run.scan
            msg = f"Input scan ({sc['engine']}): {privacy.describe_scan(sc)}"
            if sc["findings"]:
                msg += (" · masked before the run started" + (" with consistent placeholders" if run.vault else "")) \
                    if run.g["redact"] else " · redaction is off, so it is sent as is"
            run.log(run.steps[0], msg, "warn" if sc["findings"] else "info")
        for spec, st in zip(run.wf["steps"], run.steps):
            if run.cancel.is_set():
                st["status"] = "cancelled"
                run.status_of[spec["id"]] = "cancelled"
                continue
            try:
                go = wf.should_run(spec["if"], run.ctx())
            except Exception as exc:
                go = False
                run.log(st, f"if: could not be evaluated: {exc}", "error")
            if not go:
                st["status"] = "skipped"
                run.status_of[spec["id"]] = "skipped"
                run.log(st, f"Skipped: if: {spec['if']} is false")
                STEPS.labels(run.agent["name"], spec["kind"], "skipped").inc()
                continue
            st["status"], st["started_at"] = "in_progress", time.time()
            run.log(st, f"Run {spec['uses']}" + (f" (if: {spec['if']})" if spec["if"] != "success()" else ""), "group")
            before = dict(run.masked)
            try:
                out = _attempts(run, spec, st)
                st["output"], st["status"] = clip(out, 20000), "success"
                run.log(st, "Output: " + clip(out, 2000))
            except Cancelled:
                st["status"] = "cancelled"
                run.log(st, "Cancelled by user", "warn")
            except Exception as exc:
                st["status"], st["error"] = "failure", f"{type(exc).__name__}: {exc}"
                if isinstance(exc, UntilNotMet):  # keep the last attempt so later steps can still use it
                    st["output"] = clip(run.outputs.get(spec["id"], ""), 20000)
                else:
                    run.outputs[spec["id"]] = ""
                run.log(st, "Error: " + st["error"], "error")
                run.log(st, traceback.format_exc(), "debug")
                if spec["continue_on_error"]:
                    run.log(st, "continue-on-error is set, so the workflow keeps going", "warn")
                else:
                    run.failed = True
                    first_err = first_err or f"step '{spec['id']}' failed: {st['error']}"
            finally:
                st["ended_at"] = time.time()
                run.status_of[spec["id"]] = st["status"]
                st["masked"] = {k: n - before.get(k, 0) for k, n in run.masked.items() if n - before.get(k, 0)}
                if st["masked"]:
                    run.log(st, f"Privacy: masked {privacy.describe(st['masked'])} in this step's data", "warn")
                STEPS.labels(run.agent["name"], spec["kind"], st["status"]).inc()
                lvl = "info" if st["status"] == "success" else "warn" if st["status"] == "cancelled" else "error"
                if spec["continue_on_error"] and st["status"] == "failure":
                    lvl = "warn"
                run.log(st, f"Step {st['status']} in {_fmt_s(st['ended_at'] - st['started_at'])}", lvl)
        if run.masked:
            ph = run.vault.summary() if run.vault else {}
            run.log(run.steps[-1], f"Privacy summary: masked {privacy.describe(run.masked)} in this run"
                    + (f" · {sum(ph.values())} distinct values kept apart by placeholders" if ph else ""), "warn")
        done = [s for s in run.steps if s["status"] == "success"]
        run.output = done[-1]["output"] if done else ""
        if run.cancel.is_set():
            run.status, run.error = "cancelled", "cancelled by user"
        elif run.failed:
            run.status, run.error = "error", first_err
        else:
            run.status = "ok"
    except Exception as exc:
        run.status, run.error = "error", f"{type(exc).__name__}: {exc}"
    finally:
        run.placeholders = run.vault.summary() if run.vault else {}
        run.vault = None  # drop the placeholder mapping as soon as the run ends
        _finish(run)


def _finish(run):
    run.ended = time.time()
    try:
        seconds = run.ended - run.started
        name = run.agent["name"]
        if run.status in ("ok", "error"):
            RUNS.labels(name, run.status).inc()
            LATENCY.labels(name).observe(seconds)
        TOKENS.labels(name, "prompt").inc(run.stats["prompt"])
        TOKENS.labels(name, "completion").inc(run.stats["completion"])
        with db() as c:
            c.execute(
                "UPDATE runs SET output=?,status=?,error=?,latency_ms=?,prompt_tokens=?,completion_tokens=?,"
                "tool_calls=?,steps=?,trace=?,wf_steps=? WHERE id=?",
                (run.output, run.status, run.error, seconds * 1000, run.stats["prompt"], run.stats["completion"],
                 run.stats["tools"], run.stats["steps"], json.dumps(run.red(run.trace)), json.dumps(run.wf_json()), run.id),
            )
        log_event(
            "info" if run.status == "ok" else "warn" if run.status == "cancelled" else "error", "run",
            f"{name} #{run.id} {run.status} {round(seconds * 1000)}ms via {run.source}"
            + (f" ({clip(run.error, 120)})" if run.error else ""),
        )
    finally:
        LIVE.pop(run.id, None)
        ACTIVE.dec()
        _sem.release()


def start_run(agent, text, source="api", debug=False):
    """Validate, reserve a slot and record the run. Raises before anything starts."""
    spec = wf.parse(agent.get("workflow") or "")
    g = effective_guardrails(agent, spec)
    problem = local_only_problem(agent, spec)
    if problem:
        raise Blocked(problem)
    if g["block_secrets"]:
        found = privacy.find_secrets(text)
        if found:
            log_event("warn", "guard", f"{agent['name']}: run blocked, input contains {', '.join(found)}")
            raise Blocked(f"guardrail: the input contains credentials ({', '.join(found)}). Remove them, "
                          "or turn off 'block secrets' to have them masked instead.")
    sc = privacy.scan(text, g)
    if g["block_pii"]:
        personal = [f["type"] for f in sc["findings"] if not f["secret"]]
        if personal:
            log_event("warn", "guard", f"{agent['name']}: run blocked, input contains {', '.join(personal)}")
            raise Blocked(f"guardrail: the input contains personal data ({', '.join(personal)}). Remove it, "
                          "or turn off 'block personal data' to have it masked instead.")
    masked = {}
    vault = privacy.Vault() if g["pseudonymize"] else None
    if g["redact"]:
        text = privacy.redact(text, masked, g, vault)
    for s in spec["steps"]:
        if s["kind"] in ("agent", "llm"):
            check_model(str(s["with"].get("model") or agent["model"]), agent["provider"])
    check_limits(agent)
    if not _sem.acquire(timeout=5):
        raise Limited(f"server busy: {MAX_CONCURRENCY} runs already in flight")
    ACTIVE.inc()
    run = Run(agent, text, source, debug, spec, agent.get("workflow") or wf.DEFAULT_YAML)
    run.scan, run.masked = sc, masked
    if vault is not None:
        run.vault = vault
    try:
        with db() as c:
            run.id = c.execute(
                "INSERT INTO runs(agent,source,input,output,status,error,latency_ms,prompt_tokens,completion_tokens,"
                "tool_calls,steps,started_at,trace,wf_steps,workflow,debug) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (agent["name"], source, text, "", "running", None, 0, 0, 0, 0, 0, run.started, "[]",
                 json.dumps(run.wf_json()), run.yaml, int(debug)),
            ).lastrowid
    except Exception:
        ACTIVE.dec()
        _sem.release()
        raise
    LIVE[run.id] = run
    log_event("info", "run", f"{agent['name']} #{run.id} started via {source}" + (" with debug logging" if debug else ""))
    return run


def run_agent(agent, text, source="api", debug=False):
    run = start_run(agent, text, source, debug)
    _execute(run)
    return run.snapshot()


def run_agent_async(agent, text, source="api", debug=False):
    run = start_run(agent, text, source, debug)
    threading.Thread(target=_execute, args=(run,), daemon=True, name=f"run-{run.id}").start()
    return run.snapshot()


EXPLAIN_SYSTEM = """You troubleshoot failed Agent HQ workflow runs.
A workflow is YAML with steps; each step has uses: agent (tool-calling model loop), llm (one model call),
tool/<name> (built-in tool) or mcp/<connection>/<tool> (MCP server tool), plus optional with:, if:
(success(), failure(), always()) and continue-on-error. Expressions: ${{ input }}, ${{ steps.<id>.output }},
${{ steps.<id>.status }}, ${{ agent.name }}, ${{ agent.model }}, ${{ run.id }}.
Values like [PERSON] or [REDACTED_SECRET] were masked by privacy guardrails; never guess them.
Answer in Markdown with exactly two short sections:
**Cause** - one or two sentences naming the failing step id and the root cause.
**Fix** - up to four bullets with concrete changes (YAML, settings, provider, input). Under 170 words."""


def explain_run(d, agent):
    """Ask the agent's own provider/model why a run failed. Logs are already redacted when stored."""
    steps = d["wf_steps"]
    bad = [s for s in steps if s["status"] == "failure"] or [s for s in steps if s.get("error")] or steps[-1:]
    parts = [f"Run #{d['id']} of agent {d['agent']} ended with status {d['status']}.",
             f"Run error: {d.get('error') or 'none'}",
             f"Step statuses: " + ", ".join(f"{s['id']}={s['status']}" for s in steps)]
    for s in bad:
        lines = [str(ln["msg"]) for ln in s.get("logs", []) if ln["level"] != "debug"][-40:]
        parts.append(f"\n--- failed step {s['id']} ({s['uses']}) ---\nerror: {s.get('error')}\nlog tail:\n"
                     + clip("\n".join(lines), 5000))
    parts.append("\n--- workflow YAML ---\n" + clip(d.get("workflow") or "", 4000))
    g = agent["guardrails"]
    prompt = "\n".join(parts)
    if g["redact"]:
        prompt = privacy.redact(prompt, None, g)
    system = (privacy.PRIVACY_PROMPT + "\n\n" if g["privacy_mode"] else "") + EXPLAIN_SYSTEM
    prov = providers.cfg(agent["provider"])
    model = agent["model"]
    check_model(model, prov["id"])
    # No max_tokens: reasoning models routed by openrouter/free can spend a small cap on hidden
    # reasoning and return an empty answer. Ask for low effort instead.
    body = {"model": model, "temperature": 0.2,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": prompt}]}
    if agent["max_tokens"]:
        body["max_tokens"] = agent["max_tokens"]
    if prov["id"] == "openrouter":
        body["reasoning"] = {"effort": "low", "exclude": True}
        prefs = {}
        if g["deny_data_collection"]:
            prefs["data_collection"] = "deny"
        if g["zdr"]:
            prefs["zdr"] = True
        if prefs:
            body["provider"] = prefs
    t0 = time.time()
    content, data = "", {}
    with httpx.Client(timeout=agent["timeout_s"]) as client:
        for _ in range(2):  # free routing can land on a model that answers with nothing; try once more
            data = _chat(client, body, providers.headers(prov), agent["retries"], base=prov["base"], pid=prov["id"])
            content = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            if content.strip():
                break
    if not content.strip():
        raise RuntimeError(f"the model ({data.get('model') or model}) returned an empty answer twice; try again or pick a named model")
    if g["redact"]:
        content = privacy.redact(content, None, g)
    usage = data.get("usage") or {}
    log_event("info", "run", f"#{d['id']} error explained by {data.get('model') or model}")
    return {"explanation": content.strip(), "model": data.get("model") or model, "provider": prov["label"],
            "private": prov["private"], "ms": round((time.time() - t0) * 1000),
            "tokens": (usage.get("prompt_tokens") or 0) + (usage.get("completion_tokens") or 0)}


BENCH_TOOL = {"type": "function", "function": {
    "name": "get_weather", "description": "Current weather for a city.",
    "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}


def benchmark_model(pid, model):
    """Three small probes, ~3 requests: speed + exact instruction following, tool calling, JSON output.

    Measures this server's real path to the model (network, queueing, provider), so numbers are
    comparable between models here but are not leaderboard scores.
    """
    check_model(model, pid)
    prov = providers.cfg(pid)
    hdr = providers.headers(prov)
    base = {"model": model, "temperature": 0}
    if pid == "openrouter":
        base["provider"] = {"data_collection": "deny"}
        base["reasoning"] = {"effort": "low", "exclude": True}
    res = {"tests": []}

    def probe(name, body, check):
        t0 = time.time()
        try:
            with httpx.Client(timeout=90) as client:
                data = _chat(client, {**base, **body}, hdr, 0, base=prov["base"], pid=pid)
            ms = (time.time() - t0) * 1000
            msg = ((data.get("choices") or [{}])[0].get("message") or {})
            ok, note = check(msg)
            ct = (data.get("usage") or {}).get("completion_tokens") or 0
            res["tests"].append({"name": name, "ok": ok, "ms": round(ms), "tokens": ct, "note": note,
                                 "served_by": data.get("model")})
        except Exception as exc:
            res["tests"].append({"name": name, "ok": False, "ms": round((time.time() - t0) * 1000), "tokens": 0,
                                 "note": clip(f"{type(exc).__name__}: {exc}", 200)})

    def exact(msg):
        txt = (msg.get("content") or "").strip().strip("`\"'. ")
        return txt == "PONG-7319", f"answered {clip(txt, 60)!r}"

    def tools(msg):
        calls = msg.get("tool_calls") or []
        if not calls:
            return False, "answered in text instead of calling the tool"
        fn = calls[0].get("function") or {}
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except Exception:
            return False, "tool arguments were not valid JSON"
        ok = fn.get("name") == "get_weather" and "oslo" in str(args.get("city", "")).lower()
        return ok, f"called {fn.get('name')}({clip(json.dumps(args), 60)})"

    def as_json(msg):
        txt = (msg.get("content") or "").strip()
        txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", txt)
        try:
            d = json.loads(txt)
        except Exception:
            return False, f"not JSON: {clip(txt, 60)!r}"
        ok = isinstance(d, dict) and d.get("sum") == 42 and str(d.get("city", "")).lower() == "paris"
        return ok, "valid JSON" + ("" if ok else f" but wrong values {clip(json.dumps(d), 60)}")

    probe("Instruction following", {"messages": [{"role": "user", "content": "Reply with exactly PONG-7319 and nothing else."}]}, exact)
    probe("Tool calling", {"messages": [{"role": "user", "content": "What is the weather in Oslo right now? Use the tool."}],
                           "tools": [BENCH_TOOL], "tool_choice": "auto"}, tools)
    probe("JSON output", {"messages": [{"role": "user", "content": 'Return only a JSON object with keys "sum" (the number 19+23) and "city" (the capital of France). No prose.'}]}, as_json)
    t = res["tests"]
    done = [x for x in t if x["tokens"] or x["ok"]]
    res["score"] = sum(x["ok"] for x in t)
    res["max_score"] = len(t)
    res["latency_ms"] = round(sorted(x["ms"] for x in t)[len(t) // 2]) if t else None
    toks, ms = sum(x["tokens"] for x in done), sum(x["ms"] for x in done)
    res["tps"] = round(toks / (ms / 1000), 1) if toks and ms else None
    res["served_by"] = next((x.get("served_by") for x in t if x.get("served_by")), None)
    catalog.save_bench(pid, model, res)
    log_event("info", "config", f"benchmarked {pid}/{model}: {res['score']}/{res['max_score']}, median {res['latency_ms']}ms")
    return res
