"""Tiny OpenAI-compatible server for trying Agent HQ without a real model.

Prompts containing "greet" trigger a say_hello tool call, "fail" returns HTTP 500,
and "slow" waits two seconds.
"""
import json
import time

import uvicorn
from fastapi import FastAPI
from fastapi.responses import JSONResponse

app = FastAPI()
USAGE = {"prompt_tokens": 10, "completion_tokens": 5}


@app.get("/v1/models")
def models():
    return {"data": [{"id": "mock"}]}


@app.post("/v1/chat/completions")
def chat(body: dict):
    last = body["messages"][-1]
    text = str(last.get("content") or "").lower()
    if "fail" in text:
        return JSONResponse({"error": "boom"}, status_code=500)
    if "slow" in text:
        time.sleep(2)
    if last["role"] == "tool":
        msg = {"role": "assistant", "content": "Tool said: " + last["content"]}
    elif body.get("tools") and "greet" in text:
        call = {
            "id": "c1",
            "type": "function",
            "function": {"name": "say_hello", "arguments": json.dumps({"name": text.split()[-1]})},
        }
        msg = {"role": "assistant", "content": None, "tool_calls": [call]}
    else:
        msg = {"role": "assistant", "content": "echo: " + str(last.get("content"))}
    return {"choices": [{"message": msg}], "usage": USAGE}


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=11500, log_level="warning")
