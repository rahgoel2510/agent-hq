import json
import os
import sqlite3
import time
from contextlib import contextmanager

DB_PATH = os.getenv("HQ_DB", "data/hq.db")


@contextmanager
def db():
    folder = os.path.dirname(DB_PATH)
    if folder:
        os.makedirs(folder, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


SCHEMA = """
CREATE TABLE IF NOT EXISTS agents(name TEXT PRIMARY KEY, config TEXT NOT NULL, updated_at REAL);
CREATE TABLE IF NOT EXISTS runs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT, source TEXT, input TEXT, output TEXT,
  status TEXT, error TEXT, latency_ms REAL, prompt_tokens INTEGER, completion_tokens INTEGER,
  tool_calls INTEGER, steps INTEGER, started_at REAL, trace TEXT);
CREATE INDEX IF NOT EXISTS runs_time ON runs(started_at);
CREATE INDEX IF NOT EXISTS runs_agent_time ON runs(agent, started_at);
CREATE TABLE IF NOT EXISTS rules(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, agent TEXT, metric TEXT, op TEXT,
  threshold REAL, window_s INTEGER, severity TEXT, enabled INTEGER, cooldown_s INTEGER);
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id INTEGER, rule_name TEXT, agent TEXT, severity TEXT,
  state TEXT, value REAL, message TEXT, started_at REAL, resolved_at REAL, last_notified REAL);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, level TEXT, kind TEXT, msg TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS model_stats(
  provider TEXT, model TEXT, calls INTEGER DEFAULT 0, errors INTEGER DEFAULT 0, total_ms REAL DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0, last_at REAL, last_error TEXT, PRIMARY KEY(provider, model));
CREATE TABLE IF NOT EXISTS model_bench(
  provider TEXT, model TEXT, at REAL, result TEXT, PRIMARY KEY(provider, model));
CREATE TABLE IF NOT EXISTS mcp_servers(
  name TEXT PRIMARY KEY, url TEXT NOT NULL, headers TEXT, enabled INTEGER DEFAULT 1, updated_at REAL);
"""

RUN_COLUMNS = [("wf_steps", "TEXT"), ("workflow", "TEXT"), ("debug", "INTEGER DEFAULT 0")]

DEFAULT_RULES = [
    ("LLM endpoint down", "*", "llm_up", "<", 1, 60, "critical", 1, 300),
    ("High error rate", "*", "error_rate", ">", 25, 300, "warning", 1, 600),
    ("Slow p95 latency", "*", "p95_ms", ">", 30000, 300, "warning", 1, 600),
    ("Token burn", "*", "tokens", ">", 200000, 3600, "info", 0, 3600),
    ("No activity", "*", "runs", "<", 1, 900, "info", 0, 1800),
]


def init_db():
    with db() as c:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript(SCHEMA)
        have = {r[1] for r in c.execute("PRAGMA table_info(runs)")}
        for col, typ in RUN_COLUMNS:
            if col not in have:
                c.execute(f"ALTER TABLE runs ADD COLUMN {col} {typ}")
        c.execute("UPDATE runs SET status='error', error='interrupted: server restarted during the run' "
                  "WHERE status='running'")
        if not c.execute("SELECT 1 FROM rules").fetchone():
            c.executemany(
                "INSERT INTO rules(name,agent,metric,op,threshold,window_s,severity,enabled,cooldown_s) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                DEFAULT_RULES,
            )


def log_event(level, kind, msg):
    with db() as c:
        c.execute(
            "INSERT INTO events(ts,level,kind,msg) VALUES(?,?,?,?)",
            (time.time(), level, kind, str(msg)[:500]),
        )


def get_setting(key, default=""):
    with db() as c:
        row = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row else default


def set_setting(key, value):
    with db() as c:
        c.execute(
            "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, str(value)),
        )


# ---------- MCP connections ----------
def _mcp_row(r):
    return {"name": r["name"], "url": r["url"], "headers": json.loads(r["headers"] or "{}"),
            "enabled": bool(r["enabled"]), "updated_at": r["updated_at"]}


def list_mcp():
    with db() as c:
        return [_mcp_row(r) for r in c.execute("SELECT * FROM mcp_servers ORDER BY name")]


def get_mcp(name):
    with db() as c:
        r = c.execute("SELECT * FROM mcp_servers WHERE name=?", (name,)).fetchone()
    return _mcp_row(r) if r else None


def put_mcp(name, url, headers, enabled):
    with db() as c:
        c.execute(
            "INSERT INTO mcp_servers(name,url,headers,enabled,updated_at) VALUES(?,?,?,?,?) "
            "ON CONFLICT(name) DO UPDATE SET url=excluded.url, headers=excluded.headers, "
            "enabled=excluded.enabled, updated_at=excluded.updated_at",
            (name, url, json.dumps(headers or {}), int(enabled), time.time()),
        )


def delete_mcp(name):
    with db() as c:
        c.execute("DELETE FROM mcp_servers WHERE name=?", (name,))
