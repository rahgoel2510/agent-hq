"""Model providers. Connection details live in the settings table and are edited in the UI.

openrouter  cloud models, key required; free-only mode applies here
local       Ollama on this machine: data never leaves it
"""
import os

from db import get_setting, set_setting

FREE_ONLY = os.getenv("HQ_FREE_ONLY", "0").lower() in ("1", "true", "yes")
PROVIDERS = {
    "openrouter": {"label": "OpenRouter", "private": False, "needs_key": True,
                   "default_base": "https://openrouter.ai/api/v1"},
    "local": {"label": "Local Ollama", "private": True, "needs_key": False,
              "default_base": os.getenv("LOCAL_LLM_BASE_URL", "http://host.docker.internal:11434/v1")},
}
DEFAULT_PROVIDER = os.getenv("HQ_DEFAULT_PROVIDER", "openrouter")


def cfg(pid):
    if pid not in PROVIDERS:
        raise ValueError(f"unknown provider '{pid}'")
    p = PROVIDERS[pid]
    base = (get_setting(f"provider_{pid}_base_url", "") or p["default_base"]).rstrip("/")
    key = get_setting(f"provider_{pid}_api_key", "")
    return {"id": pid, "label": p["label"], "private": p["private"], "base": base, "key": key,
            "free_only": FREE_ONLY and pid == "openrouter"}


def headers(c):
    return {"Authorization": f"Bearer {c['key'] or 'none'}"}


def mask(key):
    return "" if not key else key[:6] + "…" + key[-4:]


def migrate_env():
    """Move a key that was set in .env into the settings table, once."""
    base, key = os.getenv("LLM_BASE_URL", ""), os.getenv("LLM_API_KEY", "")
    if "openrouter.ai" in base and key and key != "none" and not get_setting("provider_openrouter_api_key", ""):
        set_setting("provider_openrouter_api_key", key)
        return True
    return False
