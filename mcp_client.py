"""Minimal MCP client for remote servers over Streamable HTTP (JSON-RPC 2.0).

Supports initialize, tools/list and tools/call, JSON or SSE responses, and
session ids. Sessions are cached per connection and re-opened when they expire.
"""
import itertools
import json
import threading
import time

import httpx

PROTOCOL = "2025-06-18"
CLIENT_INFO = {"name": "agent-hq", "version": "1.1.0"}
TOOLS_TTL = 60


class MCPError(Exception):
    pass


class _Expired(Exception):
    pass


def _clip(s, n=600):
    s = str(s)
    return s if len(s) <= n else s[:n] + "..."


class Session:
    def __init__(self, url, headers, timeout=60):
        self.url, self.headers, self.timeout = url, dict(headers or {}), timeout
        self.sid, self.proto, self.ready = None, PROTOCOL, False
        self.ids = itertools.count(1)
        self.lock = threading.Lock()
        self.server_info = {}

    def _hdrs(self):
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **self.headers}
        if self.sid:
            h["Mcp-Session-Id"] = self.sid
        if self.ready:
            h["MCP-Protocol-Version"] = self.proto
        return h

    @staticmethod
    def _pick(body, mid):
        for m in body if isinstance(body, list) else [body]:
            if isinstance(m, dict) and m.get("id") == mid and ("result" in m or "error" in m):
                return m
        return None

    @staticmethod
    def _result(m):
        if "error" in m:
            e = m["error"] or {}
            raise MCPError(f"server error {e.get('code', '')}: {e.get('message', e)}")
        return m.get("result") or {}

    def _send(self, method, params=None, notify=False, log=None):
        msg = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            msg["params"] = params
        if not notify:
            msg["id"] = next(self.ids)
        if log:
            log(f"mcp → {method} {_clip(json.dumps(params or {}), 1500)}", "debug")
        with httpx.Client(timeout=self.timeout, follow_redirects=True) as c:
            with c.stream("POST", self.url, json=msg, headers=self._hdrs()) as r:
                sid = r.headers.get("mcp-session-id")
                if sid:
                    self.sid = sid
                if r.status_code == 404 and self.ready and method != "initialize":
                    raise _Expired()
                if r.status_code >= 400:
                    body = r.read().decode(errors="replace")
                    raise MCPError(f"HTTP {r.status_code} from MCP server: {_clip(body, 300)}")
                if notify:
                    return None
                if "text/event-stream" in r.headers.get("content-type", ""):
                    data = []
                    for line in r.iter_lines():
                        if line.startswith("data:"):
                            data.append(line[5:].lstrip())
                            continue
                        if line.strip() == "" and data:
                            m = self._pick(json.loads("\n".join(data)), msg["id"])
                            data = []
                            if m is not None:
                                if log:
                                    log(f"mcp ← {method} {_clip(json.dumps(m), 1500)}", "debug")
                                return self._result(m)
                    if data:
                        m = self._pick(json.loads("\n".join(data)), msg["id"])
                        if m is not None:
                            return self._result(m)
                    raise MCPError(f"MCP stream ended without a reply to {method}")
                raw = r.read()
                m = self._pick(json.loads(raw or b"null"), msg["id"])
                if m is None:
                    raise MCPError(f"MCP server sent no reply to {method}")
                if log:
                    log(f"mcp ← {method} {_clip(json.dumps(m), 1500)}", "debug")
                return self._result(m)

    def _init(self, log=None):
        self.sid, self.ready = None, False
        res = self._send("initialize", {"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": CLIENT_INFO}, log=log)
        self.proto = res.get("protocolVersion") or PROTOCOL
        self.server_info = res.get("serverInfo") or {}
        self.ready = True
        self._send("notifications/initialized", notify=True, log=log)

    def request(self, method, params=None, log=None):
        with self.lock:
            if not self.ready:
                self._init(log)
            try:
                return self._send(method, params, log=log)
            except _Expired:
                self._init(log)
                return self._send(method, params, log=log)


_sessions: dict = {}
_tools: dict = {}
STATUS: dict = {}  # name -> {"ok", "tools", "error", "ts", "server"}
_glock = threading.Lock()


def _session(server):
    fp = (server["url"], json.dumps(server.get("headers") or {}, sort_keys=True))
    with _glock:
        cur = _sessions.get(server["name"])
        if not cur or cur[0] != fp:
            cur = (fp, Session(server["url"], server.get("headers")))
            _sessions[server["name"]] = cur
            _tools.pop(server["name"], None)
        return cur[1]


def forget(name):
    with _glock:
        _sessions.pop(name, None)
        _tools.pop(name, None)
        STATUS.pop(name, None)


def list_tools(server, max_age=TOOLS_TTL, log=None):
    name = server["name"]
    hit = _tools.get(name)
    if hit and time.time() - hit[0] < max_age:
        return hit[1]
    s = _session(server)
    try:
        tools, cursor = [], None
        for _ in range(10):
            res = s.request("tools/list", {"cursor": cursor} if cursor else {}, log=log)
            tools += res.get("tools") or []
            cursor = res.get("nextCursor")
            if not cursor:
                break
    except Exception as exc:
        STATUS[name] = {"ok": False, "tools": None, "error": _clip(f"{type(exc).__name__}: {exc}", 300), "ts": time.time()}
        raise
    _tools[name] = (time.time(), tools)
    STATUS[name] = {"ok": True, "tools": len(tools), "error": None, "ts": time.time(),
                    "server": s.server_info.get("name")}
    return tools


def call_tool(server, tool, args, log=None):
    res = _session(server).request("tools/call", {"name": tool, "arguments": args or {}}, log=log)
    parts = []
    for c in res.get("content") or []:
        if c.get("type") == "text":
            parts.append(c.get("text", ""))
        elif c.get("type") == "resource":
            r = c.get("resource") or {}
            parts.append(r.get("text") or f"[resource {r.get('uri', '')}]")
        else:
            parts.append(f"[{c.get('type', 'content')}]")
    text = "\n".join(p for p in parts if p)
    if not text and res.get("structuredContent") is not None:
        text = json.dumps(res["structuredContent"])
    if res.get("isError"):
        raise MCPError(text or f"MCP tool {tool} reported an error")
    return text
