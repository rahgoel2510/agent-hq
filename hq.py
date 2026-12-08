#!/usr/bin/env python3
"""Terminal front end for Agent HQ."""
import argparse
import json
import os
import sys

import httpx

URL = os.getenv("HQ_URL", "http://127.0.0.1:8000")


def call(method, path, **kw):
    try:
        r = httpx.request(method, URL + path, timeout=300,
                          headers={"x-hq-token": os.getenv("HQ_TOKEN", "")}, **kw)
        r.raise_for_status()
    except httpx.HTTPStatusError as exc:
        sys.exit(f"error {exc.response.status_code}: {exc.response.text}")
    except httpx.HTTPError as exc:
        sys.exit(f"cannot reach {URL}: {exc}")
    return r.json()


def table(rows, cols):
    if not rows:
        print("(none)")
        return
    widths = [max(len(c), *(len(str(r.get(c, ""))) for r in rows)) for c in cols]
    print("  ".join(c.ljust(w) for c, w in zip(cols, widths)))
    for r in rows:
        print("  ".join(str(r.get(c, "")).ljust(w) for c, w in zip(cols, widths)))


def main():
    p = argparse.ArgumentParser(prog="hq")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status")
    sub.add_parser("agents")
    sub.add_parser("tools")
    sub.add_parser("alerts")
    runs = sub.add_parser("runs")
    runs.add_argument("-n", type=int, default=10)
    run = sub.add_parser("run")
    run.add_argument("agent")
    run.add_argument("text", nargs="+")
    run.add_argument("--debug", action="store_true", help="record debug logs (LLM payloads, MCP traffic)")
    lg = sub.add_parser("logs", help="print a run's step logs, GitHub Actions style")
    lg.add_argument("run_id", type=int)
    ev = sub.add_parser("eval")
    ev.add_argument("agent")
    ev.add_argument("file", help='JSON list: [{"input": "...", "contains": "..."}]')
    a = p.parse_args()

    if a.cmd == "status":
        h = call("GET", "/api/health")
        s = call("GET", "/api/stats")
        print(f"LLM {'up' if h['llm_up'] else 'DOWN'} at {h['llm_base_url']}")
        print(f"models: {', '.join(h['models']) or 'none reported'}")
        firing = call("GET", "/api/alerts?state=firing")
        print(f"alerts firing: {len(firing)}")
        for a in firing:
            print(f"  [{a['severity']}] {a['message']}")
        table(s["agents"], ["agent", "runs", "errors", "avg_ms", "p95_ms"])
    elif a.cmd == "alerts":
        table(call("GET", "/api/alerts?limit=20"), ["id", "state", "severity", "agent", "message"])
    elif a.cmd == "agents":
        rows = call("GET", "/api/agents")
        for r in rows:
            r["tools"] = ",".join(r["tools"])
        table(rows, ["name", "model", "enabled", "tools"])
    elif a.cmd == "tools":
        table(call("GET", "/api/tools"), ["name", "description"])
    elif a.cmd == "runs":
        table(call("GET", f"/api/runs?limit={a.n}"), ["id", "agent", "status", "latency_ms", "tool_calls"])
    elif a.cmd == "run":
        r = call("POST", f"/api/agents/{a.agent}/run", json={"input": " ".join(a.text), "debug": a.debug})
        for s in r.get("wf_steps", []):
            print(f"  {s['status']:<10} {s['name']}  ({s['uses']})", file=sys.stderr)
        print(r["output"] if r["status"] == "ok" else f"ERROR: {r['error']}")
        print(f"[run #{r['id']}, {r['latency_ms']} ms, {r['steps']} LLM turns, {r['tool_calls']} tool calls; "
              f"logs: python hq.py logs {r['id']}]", file=sys.stderr)
    elif a.cmd == "logs":
        try:
            r = httpx.get(f"{URL}/api/runs/{a.run_id}/logs", timeout=30,
                          headers={"x-hq-token": os.getenv("HQ_TOKEN", "")})
            r.raise_for_status()
        except httpx.HTTPError as exc:
            sys.exit(f"cannot read logs: {exc}")
        print(r.text, end="")
    elif a.cmd == "eval":
        cases = json.load(open(a.file))
        r = call("POST", f"/api/agents/{a.agent}/eval", json={"cases": cases})
        for x in r["results"]:
            print("PASS" if x["passed"] else "FAIL", "-", x["input"])
        print(f"pass ratio: {r['pass_ratio']:.0%}")
        sys.exit(0 if r["pass_ratio"] == 1 else 1)


if __name__ == "__main__":
    main()
