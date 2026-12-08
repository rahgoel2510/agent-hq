import time

import httpx

from db import db, get_setting, log_event
from engine import check_llm

MIN_SAMPLES = 3
OPS = {
    ">": lambda a, b: a > b,
    ">=": lambda a, b: a >= b,
    "<": lambda a, b: a < b,
    "<=": lambda a, b: a <= b,
    "==": lambda a, b: a == b,
}


def _p95(vals):
    vals = sorted(vals)
    return vals[min(len(vals) - 1, int(len(vals) * 0.95))]


def compute(metric, agent, window_s):
    if metric == "llm_up":
        return 1.0 if check_llm()[0] else 0.0
    sql = ("SELECT status, latency_ms, prompt_tokens+completion_tokens AS tok FROM runs "
           "WHERE started_at>=? AND status IN ('ok','error')")
    args = [time.time() - window_s]
    if agent != "*":
        sql += " AND agent=?"
        args.append(agent)
    with db() as c:
        rows = c.execute(sql, args).fetchall()
    if metric == "runs":
        return float(len(rows))
    if metric == "tokens":
        return float(sum(r["tok"] or 0 for r in rows))
    if len(rows) < MIN_SAMPLES:
        return None
    if metric == "error_rate":
        return 100.0 * sum(r["status"] != "ok" for r in rows) / len(rows)
    lat = [r["latency_ms"] for r in rows]
    if metric == "avg_ms":
        return sum(lat) / len(lat)
    if metric == "p95_ms":
        return _p95(lat)
    return None


def targets(rule):
    shared = rule["metric"] == "llm_up" or (rule["metric"] in ("runs", "tokens") and rule["agent"] == "*")
    if shared:
        return ["*"]
    if rule["agent"] != "*":
        return [rule["agent"]]
    with db() as c:
        rows = c.execute(
            "SELECT DISTINCT agent FROM runs WHERE started_at>=?", (time.time() - rule["window_s"],)
        ).fetchall()
    return [r[0] for r in rows]


def notify(kind, severity, message):
    text = f"[{severity.upper()}] {kind}: {message}"
    log_event("error" if kind == "FIRING" else "info", "alert", text)
    url = get_setting("webhook_url", "")
    if not url:
        return {"sent": False, "reason": "no webhook configured"}
    try:
        r = httpx.post(
            url,
            json={"text": text, "content": text, "kind": kind, "severity": severity,
                  "message": message, "ts": time.time()},
            timeout=5,
        )
        return {"sent": r.status_code < 300, "status": r.status_code}
    except Exception as exc:
        log_event("error", "alert", f"webhook failed: {type(exc).__name__}")
        return {"sent": False, "reason": type(exc).__name__}


def _resolve(c, alert, note="recovered"):
    now = time.time()
    c.execute("UPDATE alerts SET state='resolved', resolved_at=? WHERE id=?", (now, alert["id"]))
    return alert["severity"], f"{alert['message']} ({note})"


def evaluate_all():
    now = time.time()
    pending = []  # notifications to send after the DB work is done
    with db() as c:
        rules = [dict(r) for r in c.execute("SELECT * FROM rules WHERE enabled=1")]
        live_ids = {r["id"] for r in rules}
        for a in c.execute("SELECT * FROM alerts WHERE state='firing'").fetchall():
            if a["rule_id"] not in live_ids:
                sev, msg = _resolve(c, a, "rule disabled or removed")
                pending.append(("RESOLVED", sev, msg))
    for rule in rules:
        tgts = targets(rule)
        for tgt in tgts:
            value = compute(rule["metric"], tgt, rule["window_s"])
            breach = value is not None and OPS[rule["op"]](value, rule["threshold"])
            scope = "all agents" if tgt == "*" else tgt
            msg = (f"{rule['name']} on {scope}: {rule['metric']} {rule['op']} {rule['threshold']:g}"
                   f" over {rule['window_s']}s (now {value if value is None else round(value, 1)})")
            with db() as c:
                firing = c.execute(
                    "SELECT * FROM alerts WHERE rule_id=? AND agent=? AND state='firing'",
                    (rule["id"], tgt),
                ).fetchone()
                if breach and not firing:
                    c.execute(
                        "INSERT INTO alerts(rule_id,rule_name,agent,severity,state,value,message,"
                        "started_at,last_notified) VALUES(?,?,?,?,?,?,?,?,?)",
                        (rule["id"], rule["name"], tgt, rule["severity"], "firing", value, msg, now, now),
                    )
                    pending.append(("FIRING", rule["severity"], msg))
                elif breach and firing:
                    c.execute("UPDATE alerts SET value=?, message=? WHERE id=?", (value, msg, firing["id"]))
                    if now - (firing["last_notified"] or 0) >= rule["cooldown_s"]:
                        c.execute("UPDATE alerts SET last_notified=? WHERE id=?", (now, firing["id"]))
                        pending.append(("REMINDER", rule["severity"], msg))
                elif not breach and firing:
                    sev, rmsg = _resolve(c, firing)
                    pending.append(("RESOLVED", sev, rmsg))
        with db() as c:  # alerts for targets that dropped out of the window
            for a in c.execute(
                "SELECT * FROM alerts WHERE rule_id=? AND state='firing'", (rule["id"],)
            ).fetchall():
                if a["agent"] not in tgts:
                    sev, rmsg = _resolve(c, a)
                    pending.append(("RESOLVED", sev, rmsg))
    for kind, sev, msg in pending:
        notify(kind, sev, msg)
    return len(pending)
