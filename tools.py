import ast
import datetime
import operator
import os
from pathlib import Path

WORKDIR = Path(os.getenv("HQ_WORKDIR", "./workspace")).resolve()
MAX_READ = 20000


def say_hello(name: str) -> str:
    return f"Hello, {name}!"


def get_time() -> str:
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
}


def _eval(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
        left, right = _eval(node.left), _eval(node.right)
        if isinstance(node.op, ast.Pow) and abs(right) > 1000:
            raise ValueError("exponent too large")
        return _OPS[type(node.op)](left, right)
    if isinstance(node, ast.UnaryOp) and type(node.op) in _OPS:
        return _OPS[type(node.op)](_eval(node.operand))
    raise ValueError("unsupported expression")


def calc(expression: str) -> str:
    return str(_eval(ast.parse(expression, mode="eval").body))


def _safe_path(path: str) -> Path:
    target = (WORKDIR / path).resolve()
    if target != WORKDIR and WORKDIR not in target.parents:
        raise ValueError("path outside workspace")
    return target


def read_file(path: str) -> str:
    return _safe_path(path).read_text(errors="replace")[:MAX_READ]


def list_files(path: str = ".") -> str:
    target = _safe_path(path)
    return "\n".join(sorted(p.name + ("/" if p.is_dir() else "") for p in target.iterdir()))


def _spec(fn, description, props, required):
    return {
        "fn": fn,
        "description": description,
        "parameters": {"type": "object", "properties": props, "required": required},
    }


TOOLS = {
    "say_hello": _spec(say_hello, "Greet a person by name.", {"name": {"type": "string"}}, ["name"]),
    "get_time": _spec(get_time, "Return the current local date and time.", {}, []),
    "calc": _spec(
        calc,
        "Evaluate an arithmetic expression such as 2*(3+4).",
        {"expression": {"type": "string"}},
        ["expression"],
    ),
    "read_file": _spec(
        read_file,
        "Read a text file from the workspace folder.",
        {"path": {"type": "string"}},
        ["path"],
    ),
    "list_files": _spec(
        list_files,
        "List files in a workspace folder.",
        {"path": {"type": "string"}},
        [],
    ),
}


def tool_schemas(names):
    return [
        {
            "type": "function",
            "function": {
                "name": n,
                "description": TOOLS[n]["description"],
                "parameters": TOOLS[n]["parameters"],
            },
        }
        for n in names
        if n in TOOLS
    ]


def run_tool(name, args, allowed):
    if name not in allowed or name not in TOOLS:
        return f"Error: tool '{name}' is not allowed for this agent"
    try:
        return str(TOOLS[name]["fn"](**(args or {})))
    except Exception as exc:
        return f"Error: {exc}"
