"""GitHub-Actions-style agent workflows: YAML parsing, validation and ${{ }} expressions.

A workflow is a list of steps run in order. Each step `uses` one of:
  agent                    tool-calling LLM loop with the agent's tools and MCP connections
  llm                      a single model call, no tools
  tool/<name>              a built-in tool, arguments from `with:`
  mcp/<connection>/<tool>  a tool on a connected MCP server, arguments from `with:`

Logic:
  if:            an expression; steps run only when it is true (status functions or data tests)
  until:         re-run the step until the expression is true, at most max-attempts times
  with.format:   json makes the model answer with a JSON object, read as steps.<id>.json.<field>
  with.reasoning: low | medium | high asks the model to think before answering

Top level:
  env:      named constants, read as env.<name>
  privacy:  tightens the agent's guardrails for this workflow (mask, pseudonymize, entities, local-only)
"""
import json
import re

import yaml

from tools import TOOLS

ID_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]{0,39}$")
ENV_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,39}$")
EXPR = re.compile(r"\$\{\{\s*([^{}]*?)\s*\}\}")  # [^{}] so two expressions in one value never merge
REF = re.compile(r"^(input|attempt|agent\.name|agent\.model|run\.id|env\.([A-Za-z_][A-Za-z0-9_]*)|"
                 r"steps\.([A-Za-z_][A-Za-z0-9_-]*)\.(output|status|attempts|json(?:\.[A-Za-z0-9_-]+)*))$")
STEP_KEYS = {"id", "name", "uses", "with", "if", "continue-on-error", "until", "max-attempts", "description"}
TOP_KEYS = {"name", "description", "on", True, "env", "privacy", "steps"}
MODEL_KEYS = {"prompt", "system", "model", "reasoning", "format", "temperature", "max-turns"}
PRIVACY_KEYS = {"mask", "pseudonymize", "entities", "local-only"}
REASONING = ("none", "low", "medium", "high")
FORMATS = ("text", "json")
STATUS_FUNCS = ("success", "failure", "always", "cancelled")
FUNCS = {"success": 0, "failure": 0, "always": 0, "cancelled": 0, "contains": 2, "startsWith": 2,
         "endsWith": 2, "lower": 1, "upper": 1, "length": 1, "toJSON": 1}
MAX_STEPS = 30
MAX_ATTEMPTS = 5


# ---------- expressions ----------
class ExprError(ValueError):
    pass


_TOKEN = re.compile(r"\s*(?:(?P<str>'(?:[^']|'')*'|\"[^\"]*\")|(?P<num>-?\d+(?:\.\d+)?)|"
                    r"(?P<op>==|!=|<=|>=|&&|\|\||[()!<>,])|(?P<id>[A-Za-z_][A-Za-z0-9_.-]*))")


def _tokens(src):
    pos, out = 0, []
    src = src.strip()
    while pos < len(src):
        m = _TOKEN.match(src, pos)
        if not m or m.end() == pos:
            raise ExprError(f"cannot read '{src[pos:pos + 12]}'")
        pos = m.end()
        kind = m.lastgroup
        val = m.group(kind)
        if kind == "str":
            val = val[1:-1].replace("''", "'") if val[0] == "'" else val[1:-1]
        out.append((kind, val))
    return out


def parse_expr(src):
    """Parse an expression into a small tree. Raises ExprError."""
    toks = _tokens(src)
    if not toks:
        raise ExprError("empty expression")
    i = 0

    def peek(v=None):
        return i < len(toks) and (v is None or toks[i][1] == v and toks[i][0] == "op")

    def take(v):
        nonlocal i
        if not peek(v):
            raise ExprError(f"expected '{v}'")
        i += 1

    def or_():
        nonlocal i
        node = and_()
        while peek("||"):
            i += 1
            node = ("or", node, and_())
        return node

    def and_():
        nonlocal i
        node = not_()
        while peek("&&"):
            i += 1
            node = ("and", node, not_())
        return node

    def not_():
        nonlocal i
        if peek("!"):
            i += 1
            return ("not", not_())
        return cmp_()

    def cmp_():
        nonlocal i
        node = atom()
        if i < len(toks) and toks[i][0] == "op" and toks[i][1] in ("==", "!=", "<", ">", "<=", ">="):
            op = toks[i][1]
            i += 1
            node = ("cmp", op, node, atom())
        return node

    def atom():
        nonlocal i
        if i >= len(toks):
            raise ExprError("expression ends too early")
        kind, val = toks[i]
        i += 1
        if kind == "op" and val == "(":
            node = or_()
            take(")")
            return node
        if kind == "str":
            return ("lit", val)
        if kind == "num":
            return ("lit", float(val) if "." in val else int(val))
        if kind == "id":
            if val in ("true", "false"):
                return ("lit", val == "true")
            if val == "null":
                return ("lit", "")
            if peek("("):
                if val not in FUNCS:
                    raise ExprError(f"unknown function {val}() (known: {', '.join(FUNCS)})")
                i += 1
                args = []
                if not peek(")"):
                    args.append(or_())
                    while peek(","):
                        i += 1
                        args.append(or_())
                take(")")
                if len(args) != FUNCS[val]:
                    raise ExprError(f"{val}() takes {FUNCS[val]} argument(s)")
                return ("call", val, args)
            if not REF.match(val):
                raise ExprError(f"unknown name '{val}' (use input, attempt, env.<name>, agent.name, agent.model, "
                                "run.id, steps.<id>.output, .status, .attempts or .json.<field>)")
            return ("ref", val)
        raise ExprError(f"unexpected '{val}'")

    node = or_()
    if i != len(toks):
        raise ExprError(f"unexpected '{toks[i][1]}'")
    return node


def refs_of(node):
    if node[0] == "ref":
        yield node[1]
    elif node[0] in ("or", "and"):
        yield from refs_of(node[1])
        yield from refs_of(node[2])
    elif node[0] == "not":
        yield from refs_of(node[1])
    elif node[0] == "cmp":
        yield from refs_of(node[2])
        yield from refs_of(node[3])
    elif node[0] == "call":
        for a in node[2]:
            yield from refs_of(a)


def uses_status(node):
    if node[0] == "call":
        return node[1] in STATUS_FUNCS or any(uses_status(a) for a in node[2])
    if node[0] in ("or", "and"):
        return uses_status(node[1]) or uses_status(node[2])
    if node[0] in ("not",):
        return uses_status(node[1])
    if node[0] == "cmp":
        return uses_status(node[2]) or uses_status(node[3])
    return False


def truthy(v):
    if isinstance(v, str):
        return v.strip().lower() not in ("", "false", "0", "null", "none")
    return bool(v)


def _num(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v
    try:
        return float(str(v).strip())
    except ValueError:
        return None


def _text(v):
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return "" if v is None else str(v)


def evaluate(node, ctx):
    t = node[0]
    if t == "lit":
        return node[1]
    if t == "ref":
        return lookup(node[1], ctx)
    if t == "or":
        a = evaluate(node[1], ctx)
        return a if truthy(a) else evaluate(node[2], ctx)
    if t == "and":
        a = evaluate(node[1], ctx)
        return evaluate(node[2], ctx) if truthy(a) else a
    if t == "not":
        return not truthy(evaluate(node[1], ctx))
    if t == "cmp":
        op, a, b = node[1], evaluate(node[2], ctx), evaluate(node[3], ctx)
        na, nb = _num(a), _num(b)
        if na is not None and nb is not None:
            a, b = na, nb
        else:  # like GitHub Actions: strings compare without case
            a, b = _text(a).strip().lower(), _text(b).strip().lower()
        if op in ("<", ">", "<=", ">=") and (na is None or nb is None):
            return False
        return {"==": a == b, "!=": a != b, "<": a < b, ">": a > b, "<=": a <= b, ">=": a >= b}[op]
    if t == "call":
        name = node[1]
        if name == "always":
            return True
        if name == "success":
            return not ctx.get("failed") and not ctx.get("cancelled")
        if name == "failure":
            return bool(ctx.get("failed"))
        if name == "cancelled":
            return bool(ctx.get("cancelled"))
        args = [evaluate(a, ctx) for a in node[2]]
        if name == "contains":
            hay = args[0]
            if isinstance(hay, list):
                return any(_text(x).lower() == _text(args[1]).lower() for x in hay)
            return _text(args[1]).lower() in _text(hay).lower()
        if name == "startsWith":
            return _text(args[0]).lower().startswith(_text(args[1]).lower())
        if name == "endsWith":
            return _text(args[0]).lower().endswith(_text(args[1]).lower())
        if name == "lower":
            return _text(args[0]).lower()
        if name == "upper":
            return _text(args[0]).upper()
        if name == "length":
            v = args[0]
            return len(v) if isinstance(v, (list, dict)) else len(_text(v))
        if name == "toJSON":
            return json.dumps(args[0], ensure_ascii=False)
    raise ExprError(f"cannot evaluate {t}")


def condition(src):
    """Normalise an if:/until: value to expression source. Bare text and ${{ }} are both accepted."""
    if src is None:
        return "success()"
    if isinstance(src, bool):
        return "always()" if src else "false"
    v = str(src).strip()
    m = EXPR.fullmatch(v)
    return m.group(1).strip() if m else v


def should_run(cond, ctx):
    """Like GitHub Actions: an if: without a status function also needs the earlier steps to have passed."""
    node = parse_expr(cond)
    if not uses_status(node):
        node = ("and", ("call", "success", []), node)
    return truthy(evaluate(node, ctx))


# ---------- templates and snippets ----------
DEFAULT_YAML = """name: Default agent workflow
on: manual
steps:
  - id: agent
    name: Solve the task with tools
    uses: agent
    with:
      prompt: ${{ input }}
"""

TEMPLATES = [
    {"id": "agent", "name": "Single agent", "category": "Starter", "icon": "bolt",
     "description": "One tool-calling agent step. The simplest place to start.",
     "features": ["tools"], "tools": ["get_time", "calc"],
     "sample": "What is 17% of 2,340? Also tell me the current time.",
     "yaml": DEFAULT_YAML},

    {"id": "reasoner", "name": "Reasoning analyst", "category": "Reasoning", "icon": "psychology",
     "description": "Plans first, solves with tools while thinking step by step, then a critic checks the answer "
                    "and a reviser fixes it only if the critic found problems.",
     "features": ["reasoning", "json", "branching", "tools"], "tools": ["calc", "get_time"],
     "system": "You are a careful analyst. Separate facts from assumptions. Show numbers you computed.",
     "sample": "A team of 7 ships 3 features a week. Each feature needs 2 reviews of 45 minutes. "
               "How many review hours per person per month (4.3 weeks)? Is that sustainable?",
     "yaml": """name: Reasoning analyst
description: Plan, solve with tools, self-check, revise only when needed.
on: manual
env:
  audience: an engineering manager
steps:
  - id: plan
    name: Break the problem down
    uses: llm
    with:
      reasoning: high
      format: json
      prompt: |
        Problem: ${{ input }}
        Return JSON: {"goal": "...", "steps": ["..."], "needs_math": true|false, "assumptions": ["..."]}

  - id: solve
    name: Solve with tools
    uses: agent
    with:
      reasoning: medium
      max-turns: 6
      prompt: |
        Solve this problem for ${{ env.audience }}.
        Problem: ${{ input }}
        Plan to follow: ${{ steps.plan.json.steps }}
        Assumptions: ${{ steps.plan.json.assumptions }}
        Use the calc tool for every calculation.

  - id: critic
    name: Check the answer
    uses: llm
    with:
      reasoning: high
      format: json
      prompt: |
        Check this answer for maths errors, missing steps and unsupported claims.
        Problem: ${{ input }}
        Answer: ${{ steps.solve.output }}
        Return JSON: {"verdict": "pass" or "fix", "issues": ["..."], "confidence": 0-100}

  - id: revise
    name: Fix the issues the critic found
    if: ${{ steps.critic.json.verdict == 'fix' }}
    uses: llm
    with:
      reasoning: medium
      prompt: |
        Rewrite the answer and fix exactly these issues: ${{ steps.critic.json.issues }}
        Original answer: ${{ steps.solve.output }}

  - id: final
    name: Approved answer
    if: ${{ steps.critic.json.verdict == 'pass' }}
    uses: llm
    with:
      prompt: |
        Format this approved answer for ${{ env.audience }} in at most 6 lines.
        End with "Confidence: ${{ steps.critic.json.confidence }}%".
        ${{ steps.solve.output }}
"""},

    {"id": "router", "name": "Support triage router", "category": "Logic", "icon": "alt_route",
     "description": "Classifies a customer message into JSON, then branches: refunds, technical help or general "
                    "replies, with an escalation path for urgent cases. Names, emails and order data are "
                    "pseudonymised before any model sees them.",
     "features": ["json", "branching", "privacy"], "tools": [],
     "system": "You are a friendly, precise customer support agent. Never invent order details or policies.",
     "sample": "Hi, I'm Priya Sharma (priya.sharma@example.com, +44 7700 900123). My order #48213 arrived broken "
               "and I need a refund today, this is the second time!",
     "yaml": """name: Support triage router
description: Classify, branch by category and urgency, reply without exposing personal data.
on: manual
env:
  company: Acme
  refund_window_days: 30
privacy:
  mask: true
  pseudonymize: true
steps:
  - id: triage
    name: Classify the message
    uses: llm
    with:
      format: json
      temperature: 0
      prompt: |
        Classify this customer message.
        Message: ${{ input }}
        Return JSON: {"category": "refund" | "technical" | "general",
                      "urgency": "low" | "normal" | "high",
                      "sentiment": "positive" | "neutral" | "negative",
                      "summary": "one sentence"}

  - id: escalate
    name: Flag for a human
    if: ${{ steps.triage.json.urgency == 'high' || steps.triage.json.sentiment == 'negative' }}
    uses: llm
    with:
      prompt: |
        Write a two-line internal note for the on-call lead about this case.
        Summary: ${{ steps.triage.json.summary }}

  - id: refund
    name: Refund reply
    if: ${{ steps.triage.json.category == 'refund' }}
    uses: llm
    with:
      prompt: |
        Write a short, empathetic reply from ${{ env.company }} support.
        Our refund window is ${{ env.refund_window_days }} days. Ask for a photo of the damage.
        Keep placeholders such as [PERSON_1] exactly as they are.
        Customer message: ${{ input }}

  - id: technical
    name: Technical help reply
    if: ${{ steps.triage.json.category == 'technical' }}
    uses: llm
    with:
      reasoning: medium
      prompt: |
        Give numbered troubleshooting steps for: ${{ steps.triage.json.summary }}

  - id: general
    name: General reply
    if: ${{ steps.triage.json.category == 'general' }}
    uses: llm
    with:
      prompt: |
        Reply helpfully and briefly to: ${{ input }}
"""},

    {"id": "self_correct", "name": "Self-correcting writer", "category": "Agentic", "icon": "autorenew",
     "description": "Drafts, scores its own draft against a rubric and tries again until the score reaches 8/10 "
                    "(up to 3 attempts). Each attempt sees the previous one.",
     "features": ["loop", "json", "reasoning"], "tools": [],
     "system": "You are a sharp copywriter. You are honest when scoring your own work.",
     "sample": "Announce our new offline mode for the mobile app to existing customers.",
     "yaml": """name: Self-correcting writer
description: Draft, self-score, retry until good enough.
on: manual
env:
  rubric: clear benefit in the first line, under 80 words, one call to action, no jargon
steps:
  - id: write
    name: Draft and self-score
    uses: llm
    until: ${{ steps.write.json.score >= 8 }}
    max-attempts: 3
    continue-on-error: true   # after 3 attempts keep the best draft and polish it anyway
    with:
      reasoning: medium
      format: json
      prompt: |
        Task: ${{ input }}
        Rubric: ${{ env.rubric }}
        This is attempt ${{ attempt }}.
        Previous attempt (improve on it if present): ${{ steps.write.json.draft }}
        Previous critique: ${{ steps.write.json.critique }}
        Return JSON: {"draft": "...", "score": 1-10, "critique": "what still misses the rubric"}

  - id: polish
    name: Final polish
    if: always()
    uses: llm
    with:
      prompt: |
        Polish this text without changing its meaning. Return only the text.
        ${{ steps.write.json.draft }}
"""},

    {"id": "calculator", "name": "Extract, compute, explain", "category": "Logic", "icon": "functions",
     "description": "A model turns a word problem into a formula as JSON, the calc tool computes it exactly, "
                    "and a final step explains the result. Models never do the arithmetic.",
     "features": ["json", "tools"], "tools": ["calc"],
     "sample": "We pay 1,250 a month for 14 seats and add 6 seats at the same per-seat price. What is the new monthly cost?",
     "yaml": """name: Extract, compute, explain
on: manual
steps:
  - id: extract
    name: Turn the question into a formula
    uses: llm
    with:
      format: json
      temperature: 0
      prompt: |
        Question: ${{ input }}
        Return JSON: {"expression": "an arithmetic expression using + - * / ( ) and numbers only",
                      "meaning": "what the result represents"}

  - id: compute
    name: Compute exactly
    uses: tool/calc
    with:
      expression: ${{ steps.extract.json.expression }}

  - id: explain
    name: Explain the result
    uses: llm
    with:
      prompt: |
        Question: ${{ input }}
        Formula: ${{ steps.extract.json.expression }} = ${{ steps.compute.output }}
        It means: ${{ steps.extract.json.meaning }}
        Answer in two sentences.
"""},

    {"id": "private_docs", "name": "Private document reviewer", "category": "Privacy", "icon": "policy",
     "description": "Reads a file from the workspace on this machine, pseudonymises everything personal before "
                    "a model sees it, then writes a summary and a JSON risk report. Raw contents never leave "
                    "the machine.",
     "features": ["privacy", "tools", "json", "branching"], "tools": ["list_files", "read_file"],
     "system": "You review documents for a privacy team. Refer to people only by their placeholders.",
     "sample": "notes.txt",
     "yaml": """name: Private document reviewer
description: Local file in, pseudonymised summary and risk report out.
on: manual
privacy:
  mask: true
  pseudonymize: true
  entities: [PERSON, EMAIL_ADDRESS, PHONE_NUMBER, CREDIT_CARD, IBAN_CODE, IP_ADDRESS, LOCATION, US_SSN]
steps:
  - id: files
    name: List the workspace
    uses: tool/list_files
    with:
      path: .

  - id: read
    name: Read the document locally
    uses: tool/read_file
    with:
      path: ${{ input }}

  - id: summary
    name: Summarise (masked)
    uses: llm
    with:
      prompt: |
        Summarise this document in five bullet points. Keep placeholders such as [PERSON_1] as they are.
        ${{ steps.read.output }}

  - id: risk
    name: Risk report
    uses: llm
    with:
      format: json
      reasoning: medium
      prompt: |
        Which kinds of personal or confidential data does this document hold, and how risky is sharing it?
        ${{ steps.read.output }}
        Return JSON: {"risk": "low" | "medium" | "high", "data_types": ["..."], "advice": "one sentence"}

  - id: alert
    name: High-risk warning
    if: ${{ steps.risk.json.risk == 'high' }}
    uses: llm
    with:
      prompt: Write one sentence warning that this document must not be shared. Reason - ${{ steps.risk.json.advice }}

  - id: missing
    name: Explain a missing file
    if: failure()
    uses: llm
    with:
      prompt: |
        The file "${{ input }}" could not be read. These files exist: ${{ steps.files.output }}
        Suggest the closest match in one sentence.
"""},

    {"id": "chain", "name": "Tool chain + reply", "category": "Starter", "icon": "link",
     "description": "Runs two built-in tools in order and lets a model write the reply from their outputs.",
     "features": ["tools"], "tools": ["say_hello", "get_time"], "sample": "Ada",
     "yaml": """name: Greet, check the time, reply
on: manual
steps:
  - id: greet
    name: Greet the requester
    uses: tool/say_hello
    with:
      name: ${{ input }}
  - id: clock
    name: Check the clock
    uses: tool/get_time
  - id: reply
    name: Write a friendly reply
    uses: llm
    with:
      prompt: |
        Greeting: ${{ steps.greet.output }}
        Current time: ${{ steps.clock.output }}
        Write one short, friendly sentence for ${{ input }} that mentions the time.
"""},

    {"id": "guarded", "name": "Agent with a safety net", "category": "Starter", "icon": "health_and_safety",
     "description": "If the agent fails, the workflow keeps going and a final step always writes a report.",
     "features": ["tools", "branching"], "tools": ["get_time", "calc"],
     "sample": "How many seconds are left until midnight?",
     "yaml": """name: Agent with a safety net
on: manual
steps:
  - id: work
    name: Solve the task with tools
    uses: agent
    continue-on-error: true
    with:
      prompt: ${{ input }}
  - id: report
    name: Write the final report
    if: always()
    uses: llm
    with:
      prompt: |
        Task: ${{ input }}
        Agent status: ${{ steps.work.status }}
        Agent answer: ${{ steps.work.output }}
        Write a two-line report.
"""},
]

SNIPPETS = [
    {"id": "reasoning", "name": "Reasoning step", "description": "A model call that thinks before it answers.",
     "yaml": """  - id: think
    name: Reason it through
    uses: llm
    with:
      reasoning: high
      prompt: |
        ${{ input }}
"""},
    {"id": "json", "name": "JSON output", "description": "Structured output you can branch on with steps.<id>.json.<field>.",
     "yaml": """  - id: classify
    name: Classify as JSON
    uses: llm
    with:
      format: json
      temperature: 0
      prompt: |
        ${{ input }}
        Return JSON: {"label": "a" | "b", "confidence": 0-100}
"""},
    {"id": "branch", "name": "Branch on a value", "description": "Run a step only when an earlier result matches.",
     "yaml": """  - id: when_a
    name: Only for label a
    if: ${{ steps.classify.json.label == 'a' && steps.classify.json.confidence >= 70 }}
    uses: llm
    with:
      prompt: Handle case a for ${{ input }}
"""},
    {"id": "loop", "name": "Retry until good", "description": "Repeat a step until a condition holds (self-correction).",
     "yaml": """  - id: draft
    name: Draft until it scores 8+
    uses: llm
    until: ${{ steps.draft.json.score >= 8 }}
    max-attempts: 3
    with:
      format: json
      prompt: |
        ${{ input }}
        Attempt ${{ attempt }}. Previous: ${{ steps.draft.json.text }}
        Return JSON: {"text": "...", "score": 1-10}
"""},
    {"id": "agent", "name": "Agent with tools", "description": "A tool-calling loop with the agent's tools and MCP servers.",
     "yaml": """  - id: act
    name: Use tools
    uses: agent
    with:
      reasoning: medium
      max-turns: 6
      prompt: ${{ input }}
"""},
    {"id": "tool", "name": "Built-in tool", "description": "Call one tool directly with fixed arguments.",
     "yaml": """  - id: compute
    name: Calculate
    uses: tool/calc
    with:
      expression: 2 * (3 + 4)
"""},
    {"id": "fallback", "name": "On failure", "description": "Runs only when an earlier step failed.",
     "yaml": """  - id: recover
    name: Explain what went wrong
    if: failure()
    uses: llm
    with:
      prompt: Explain in one sentence that the task "${{ input }}" failed.
"""},
    {"id": "privacy", "name": "Privacy block", "top": True,
     "description": "Top level: mask and pseudonymise everything in this workflow.",
     "yaml": """privacy:
  mask: true
  pseudonymize: true
  entities: [PERSON, EMAIL_ADDRESS, PHONE_NUMBER, CREDIT_CARD, IBAN_CODE]
"""},
    {"id": "env", "name": "Variables", "top": True, "description": "Top level: constants read as env.<name>.",
     "yaml": """env:
  tone: friendly
  max_words: 80
"""},
]


# ---------- parsing ----------
class WorkflowError(ValueError):
    def __init__(self, errors):
        self.errors = errors
        super().__init__("; ".join((f"line {e['line']}: " if e.get("line") else "") + e["msg"] for e in errors))


def _lines(text):
    """(top-level key -> line, [line of each step])"""
    top, steps = {}, []
    try:
        node = yaml.compose(text)
        for k, v in node.value:
            top[k.value] = k.start_mark.line + 1
            if k.value == "steps" and isinstance(v, yaml.SequenceNode):
                steps = [n.start_mark.line + 1 for n in v.value]
    except Exception:
        pass
    return top, steps


def _strings(v):
    if isinstance(v, str):
        yield v
    elif isinstance(v, dict):
        for x in v.values():
            yield from _strings(x)
    elif isinstance(v, list):
        for x in v:
            yield from _strings(x)


def _check_refs(node, seen, own, env, err, where):
    for r in refs_of(node):
        m = REF.match(r)
        if m.group(2) and m.group(2) not in env:
            err(f"{where}: env.{m.group(2)} is not defined under env:")
        sid = m.group(3)
        if sid and sid not in seen and sid != own:
            err(f"{where}: steps.{sid} is not an earlier step")


def _privacy(v, err):
    out = {"mask": False, "pseudonymize": None, "entities": [], "local_only": False}
    if v is None:
        return out
    if not isinstance(v, dict):
        err("privacy: must be a mapping")
        return out
    bad = set(v) - PRIVACY_KEYS
    if bad:
        err(f"privacy: unknown keys {sorted(map(str, bad))} (allowed: {', '.join(sorted(PRIVACY_KEYS))})")
    for k in ("mask", "pseudonymize", "local-only"):
        if k in v and not isinstance(v[k], bool):
            err(f"privacy.{k} must be true or false")
    out["mask"] = v.get("mask") is True
    out["pseudonymize"] = v.get("pseudonymize") if isinstance(v.get("pseudonymize"), bool) else None
    out["local_only"] = v.get("local-only") is True
    ents = v.get("entities") or []
    if not isinstance(ents, list) or not all(isinstance(e, str) and re.fullmatch(r"[A-Z][A-Z0-9_]{1,40}", e) for e in ents):
        err("privacy.entities must be a list of entity types such as PERSON or EMAIL_ADDRESS")
    else:
        out["entities"] = sorted(set(ents))[:60]
    return out


def parse(text, mcp_names=None, check_model=None):
    """Return {"name", "description", "on", "env", "privacy", "steps"} or raise WorkflowError with line numbers."""
    text = text if text and text.strip() else DEFAULT_YAML
    try:
        doc = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        raise WorkflowError([{"msg": f"YAML: {getattr(exc, 'problem', None) or exc}",
                              "line": mark.line + 1 if mark else None}])
    if not isinstance(doc, dict):
        raise WorkflowError([{"msg": "the workflow must be a mapping with a steps: list", "line": 1}])
    top, lines = _lines(text)
    errors = []

    def top_err(key, m):
        errors.append({"msg": m, "line": top.get(key)})

    unknown = set(doc) - TOP_KEYS
    if unknown:
        top_err(sorted(map(str, unknown))[0], f"unknown top-level keys {sorted(map(str, unknown))} "
                                              "(allowed: name, description, on, env, privacy, steps)")
    env = doc.get("env") or {}
    if not isinstance(env, dict):
        top_err("env", "env: must be a mapping of names to values")
        env = {}
    for k, v in env.items():
        if not isinstance(k, str) or not ENV_RE.match(k):
            top_err("env", f"env name '{k}' must use letters, digits and _")
        elif isinstance(v, (dict, list)):
            top_err("env", f"env.{k} must be a single value, not a list or mapping")
        elif isinstance(v, str) and EXPR.search(v):
            top_err("env", f"env.{k} is a constant: ${{{{ }}}} expressions are not allowed in env")
    env = {str(k): _text(v) for k, v in env.items()}
    priv = _privacy(doc.get("privacy"), lambda m: top_err("privacy", m))

    steps = doc.get("steps")
    if not isinstance(steps, list) or not steps:
        raise WorkflowError(errors + [{"msg": "steps: must be a non-empty list", "line": top.get("steps")}])
    if len(steps) > MAX_STEPS:
        raise WorkflowError([{"msg": f"at most {MAX_STEPS} steps", "line": top.get("steps")}])
    seen, out = [], []
    for i, s in enumerate(steps):
        ln = lines[i] if i < len(lines) else None

        def err(m, ln=ln, i=i):
            errors.append({"msg": f"step {i + 1}: {m}", "line": ln})

        if not isinstance(s, dict):
            err("must be a mapping with uses:")
            continue
        unknown = set(s) - STEP_KEYS
        if unknown:
            err(f"unknown keys {sorted(map(str, unknown))} (allowed: {', '.join(sorted(STEP_KEYS))})")
        sid = str(s.get("id") or f"step{i + 1}")
        if not ID_RE.match(sid):
            err(f"id '{sid}' must start with a letter or _ and use letters, digits, _ or -")
        elif sid in seen:
            err(f"duplicate id '{sid}'")
        uses = s.get("uses")
        kind = None
        if not isinstance(uses, str) or not uses.strip():
            err("uses: is required")
            uses = ""
        uses = uses.strip()
        if uses in ("agent", "llm"):
            kind = uses
        elif uses.startswith("tool/"):
            kind = "tool"
            if uses[5:] not in TOOLS:
                err(f"unknown tool '{uses[5:]}' (built-in tools: {', '.join(TOOLS)})")
        elif uses.startswith("mcp/"):
            kind = "mcp"
            parts = uses.split("/", 2)
            if len(parts) != 3 or not parts[1] or not parts[2]:
                err("write MCP steps as mcp/<connection>/<tool>")
            elif mcp_names is not None and parts[1] not in mcp_names:
                err(f"no MCP connection named '{parts[1]}' (add it in Settings)")
        elif uses:
            err("uses: must be agent, llm, tool/<name> or mcp/<connection>/<tool>")
        w = s.get("with")
        if w is None:
            w = {}
        if not isinstance(w, dict):
            err("with: must be a mapping")
            w = {}
        if kind in ("agent", "llm"):
            extra = set(w) - MODEL_KEYS
            if extra:
                err(f"{kind} steps accept {', '.join(sorted(MODEL_KEYS))} in with:, not {sorted(map(str, extra))}")
            if kind == "llm" and not str(w.get("prompt") or "").strip():
                err("llm steps need with.prompt")
            if w.get("model") and check_model:
                try:
                    check_model(str(w["model"]))
                except Exception as exc:
                    err(str(exc))
            if "reasoning" in w and str(w["reasoning"]).lower() not in REASONING:
                err(f"with.reasoning must be one of {', '.join(REASONING)}")
            if "format" in w and str(w["format"]).lower() not in FORMATS:
                err("with.format must be text or json")
            if "temperature" in w and (_num(w["temperature"]) is None or not 0 <= _num(w["temperature"]) <= 2):
                err("with.temperature must be a number from 0 to 2")
            if "max-turns" in w:
                if kind != "agent":
                    err("with.max-turns only applies to agent steps")
                elif not isinstance(w["max-turns"], int) or not 1 <= w["max-turns"] <= 20:
                    err("with.max-turns must be a whole number from 1 to 20")
        until = s.get("until")
        attempts = s.get("max-attempts")
        if attempts is not None and (not isinstance(attempts, int) or isinstance(attempts, bool) or not 1 <= attempts <= MAX_ATTEMPTS):
            err(f"max-attempts must be a whole number from 1 to {MAX_ATTEMPTS}")
            attempts = None
        if until is not None:
            until = condition(until)
            try:
                _check_refs(parse_expr(until), seen, sid, env, err, "until")
            except ExprError as exc:
                err(f"until: {exc}")
        elif attempts:
            err("max-attempts needs until: (the condition that ends the retries)")
        own = sid if until else None
        cond = condition(s.get("if"))
        try:
            _check_refs(parse_expr(cond), seen, None, env, err, "if")
        except ExprError as exc:
            err(f"if: {exc}")
        coe = s.get("continue-on-error", False)
        if not isinstance(coe, bool):
            err("continue-on-error: must be true or false")
            coe = False
        for txt in _strings(w):
            for m in EXPR.finditer(txt):
                try:
                    node = parse_expr(m.group(1))
                except ExprError as exc:
                    err(f"${{{{ {m.group(1)} }}}}: {exc}")
                    continue
                _check_refs(node, seen, own, env, err, "with")
                if not until and any(r == "attempt" for r in refs_of(node)):
                    err("attempt is only set in steps with until:")
        seen.append(sid)
        out.append({"id": sid, "name": str(s.get("name") or uses or sid), "uses": uses, "kind": kind,
                    "with": w, "if": cond, "continue_on_error": bool(coe), "until": until,
                    "max_attempts": (attempts or 3) if until else 1,
                    "reasoning": str(w.get("reasoning") or "none").lower() if kind in ("agent", "llm") else "none",
                    "format": str(w.get("format") or "text").lower() if kind in ("agent", "llm") else "text"})
    if errors:
        raise WorkflowError(errors)
    return {"name": str(doc.get("name") or "workflow"), "description": str(doc.get("description") or ""),
            "on": _on(doc.get("on", doc.get(True))), "env": env, "privacy": priv, "steps": out}


def _on(v):
    """Triggers as a list of strings. YAML 1.1 reads a bare `on:` key as True, hence the caller's lookup."""
    if v is None:
        return ["manual"]
    if isinstance(v, str):
        return [v]
    if isinstance(v, list):
        return [str(x) for x in v][:10]
    if isinstance(v, dict):
        return [str(k) for k in v][:10]
    return [str(v)]


STEP_FIELDS = ("id", "name", "uses", "kind", "with", "if", "continue_on_error", "until", "max_attempts",
               "reasoning", "format")


def public_steps(spec):
    return [{k: s[k] for k in STEP_FIELDS} for s in spec["steps"]]


def summary(text):
    try:
        w = parse(text)
        return {"name": w["name"], "on": w["on"], "steps": public_steps(w), "privacy": w["privacy"], "error": None}
    except WorkflowError as exc:
        return {"name": "invalid workflow", "on": [], "steps": [], "privacy": None, "error": str(exc)}


# ---------- runtime ----------
_FENCE = re.compile(r"```(?:json)?\s*([\s\S]*?)```")


def as_json(text):
    """The JSON value in a model answer, or None. Accepts fenced blocks and surrounding prose."""
    if isinstance(text, (dict, list)):
        return text
    s = str(text or "").strip()
    if not s:
        return None
    cands = [s] + [m.group(1).strip() for m in _FENCE.finditer(s)]
    a, b = s.find("{"), s.rfind("}")
    if 0 <= a < b:
        cands.append(s[a:b + 1])
    for c in cands:
        try:
            return json.loads(c)
        except ValueError:
            continue
    return None


def lookup(ref, ctx):
    m = REF.match(ref)
    if not m:
        raise ExprError(f"unknown name '{ref}'")
    if ref == "input":
        return ctx["input"]
    if ref == "attempt":
        return ctx.get("attempt", 1)
    if ref == "agent.name":
        return ctx["agent"]["name"]
    if ref == "agent.model":
        return ctx["agent"]["model"]
    if ref == "run.id":
        return ctx["run_id"]
    if m.group(2):
        return ctx.get("env", {}).get(m.group(2), "")
    sid, field = m.group(3), m.group(4)
    if field == "status":
        return ctx["status"].get(sid, "skipped")
    if field == "attempts":
        return ctx.get("attempts", {}).get(sid, 0)
    if field == "output":
        return ctx["outputs"].get(sid, "")
    val = as_json(ctx["outputs"].get(sid, ""))
    for part in field.split(".")[1:]:
        if isinstance(val, dict):
            val = val.get(part, "")
        elif isinstance(val, list) and part.isdigit() and int(part) < len(val):
            val = val[int(part)]
        else:
            return ""
    return "" if val is None else val


def resolve(value, ctx):
    """Substitute ${{ }} expressions in strings, recursively through dicts and lists."""
    if isinstance(value, str):
        whole = EXPR.fullmatch(value.strip())
        if whole:
            return evaluate(parse_expr(whole.group(1)), ctx)
        return EXPR.sub(lambda m: _text(evaluate(parse_expr(m.group(1)), ctx)), value)
    if isinstance(value, dict):
        return {k: resolve(v, ctx) for k, v in value.items()}
    if isinstance(value, list):
        return [resolve(v, ctx) for v in value]
    return value
