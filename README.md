<div align="center">

# Agent HQ

**A self-hosted command center for AI agents: build them, run them, watch them, and keep personal data out of every model.**

[![Website](https://img.shields.io/badge/website-rahgoel2510.github.io%2Fagent--hq-22d3ee?style=flat-square)](https://rahgoel2510.github.io/agent-hq/)
[![License: MIT](https://img.shields.io/badge/license-MIT-a78bfa?style=flat-square)](LICENSE)
![Docker](https://img.shields.io/badge/runs%20on-Docker-2496ed?style=flat-square&logo=docker&logoColor=white)
![Python](https://img.shields.io/badge/backend-FastAPI%20%C2%B7%20Python%203.12-3776ab?style=flat-square&logo=python&logoColor=white)
![React](https://img.shields.io/badge/UI-React%2019%20%C2%B7%20MUI-61dafb?style=flat-square&logo=react&logoColor=black)
![Models](https://img.shields.io/badge/models-OpenRouter%20free%20%C2%B7%20Ollama-10b981?style=flat-square)

[Website](https://rahgoel2510.github.io/agent-hq/) · [Quick start](#quick-start) · [Features](#features) · [Architecture](#architecture) · [Setup SOP](docs/SETUP_SOP.md) · [RAG SOP](docs/RAG_SOP.md)

<img src="docs/assets/screens/overview.png" alt="Agent HQ overview dashboard" width="900">

</div>

---

## Why Agent HQ

Most agent demos stop at a chat box. Running agents for real teams needs more: repeatable workflows, guardrails, a way to see why a run failed, alerts when something drifts, and proof that customer data never reached a model. Agent HQ puts all of that in one container you can run on a laptop or a server, on **free models** (OpenRouter `:free` or local Ollama), at `https://hub.goelagents.in`.

| | |
| --- | --- |
| **Build** | A 5-step wizard (Blueprint, Brain, Workflow, Privacy, Launch) or GitHub-Actions-style YAML: reasoning, JSON output, branches, loops, retries, tools and MCP servers |
| **Protect** | Microsoft Presidio + pattern backstop mask names, emails, phones, cards and secrets at every step, with consistent placeholders like `[PERSON_1]` |
| **Run** | Manual, API or schedule; live step graph, per-step logs with reasoning, cancel and re-run |
| **Know** | A masked RAG chatbot over your documents: 4-layer dedupe, benchmarked embeddings, caching, agent memory, citations |
| **Operate** | Overview dashboard, alert rules, Prometheus metrics and a Grafana dashboard, health checks, 24x7 restart |

## Screenshots

| Workflow editor | Run graph with branches |
| --- | --- |
| <img src="docs/assets/screens/workflow.png" alt="Agent page with workflow graph and YAML editor"> | <img src="docs/assets/screens/run-graph.png" alt="Run detail with a branching job graph and masked input"> |
| **Knowledge (RAG) chatbot** | **Overview** |
| <img src="docs/assets/screens/knowledge.png" alt="Knowledge page with masked chat and ingestion stats"> | <img src="docs/assets/screens/overview.png" alt="Overview dashboard"> |

Note how the run title reads `Hi, I'm [PERSON_1] ([EMAIL_ADDRESS_1], [PHONE_NUMBER_1])`: the model, the logs and the database only ever saw placeholders.

## Features

### Agents and agentic workflows
- **Agent wizard** in five steps: Blueprint (start from a working template), Brain (model, instructions, tools), Workflow (YAML with branches, loops, reasoning), Privacy (masking at every step, with a privacy score) and Launch (review and preview the masking).
- **Workflow YAML** modelled on GitHub Actions: `steps`, `uses: agent | llm | tool`, `if:` expressions (`==`, `&&`, `||`, `contains`), `until` + `max-attempts` loops, `continue-on-error`, `if: always()` / `failure()`, `env` and a `privacy` block.
- **Reasoning controls** per step (`reasoning: low | medium | high`), `format: json` with automatic repair, `temperature`, `max-turns`.
- **Templates** for common patterns: single agent, reasoner, router, self-correcting writer, calculator, private document review, chains and guarded flows.
- **Tools and MCP**: built-in sandboxed tools plus any MCP server over HTTP, with per-agent allow-lists.

### Privacy and safety by default
- **Masking at every boundary**: input, each step's prompt and output, tool results, logs and storage.
- **Pseudonymisation**: the same person or email keeps the same `[PERSON_1]` placeholder across a whole run, so agents can still reason about who is who.
- **Presidio + backstop**: Microsoft Presidio (spaCy) finds names and IDs in 30+ formats; regex rules catch secrets (API keys, tokens, private keys), cards (Luhn-checked), emails and phones it missed.
- **Provider controls**: OpenRouter `deny data collection` and zero-data-retention routing, a local-only mode that refuses any cloud model, and a free-only guard.

### Knowledge (RAG) chatbot
- **Ingestion** of Markdown/text: normalise → mask → heading-aware chunking → **4-layer dedupe** (document hash, chunk hash, MinHash near-duplicates, semantic cosine) → batched, cached embeddings.
- **Embedding model chosen by benchmark**, not by guess: 7 configurations scored on recall@k, MRR, nDCG, paraphrase recall, latency and index size. The winner, free `nvidia/nemotron-3.5-embed-1b`, reaches **96.7% Recall@1 and 100% Recall@3**, matching the 8B model at 4.4x the indexing speed and half the index size ([RAG SOP](docs/RAG_SOP.md)).
- **Dense retrieval by default**, because the benchmark showed hybrid vectors + BM25 scoring lower (Recall@1 0.87). Hybrid (RRF fusion) stays available for ID-heavy corpora, and BM25 (SQLite FTS5) is the fallback if the embedding API is down. A relevance gate answers "not in the knowledge base" without calling a model.
- **Caching**: embedding cache, exact and semantic answer cache keyed to the knowledge-base version.
- **Agent memory**: rolling conversation summary plus deduplicated long-term facts, all stored masked.
- **Grounded answers** with numbered citations; users see their own values unmasked, nothing else does.

### Observability and operations
- **Overview**: health banner, 24-hour KPIs, runs per hour, per-agent status, providers.
- **Run detail**: job graph with branch conditions, step timings, tokens, reasoning, logs, "explain this failure".
- **Alerts**: rules on error rate, p95 latency, token burn, LLM availability, inactivity.
- **Metrics**: Prometheus `/metrics` and a provisioned Grafana dashboard.
- **Model picker**: live free-model catalogue with measured latency, reliability and a quick benchmark.

### Enterprise-style deployment
- **One command** on Windows (`setup.ps1`, with or without admin rights) or macOS/Linux (`setup.sh`).
- **HTTPS gateway** (Caddy) at `https://hub.goelagents.in` with HTTP/2 and HTTP/3, security headers and clean URLs.
- **Hardened containers**: non-root, read-only filesystem, dropped capabilities, memory/CPU/PID limits, health checks, log rotation.
- **Optional API token** for every endpoint; secrets live in the database, never in files.

## Architecture

```mermaid
flowchart LR
  U[Browser<br>hub.goelagents.in] -->|HTTPS| G[Caddy gateway<br>TLS, headers]
  G --> A[FastAPI app<br>agent-hq]
  A --> W[Workflow engine<br>steps, branches, loops]
  A --> R[RAG pipeline<br>ingest, retrieve, memory]
  W --> P[Privacy layer<br>Presidio + vault]
  R --> P
  P -->|masked prompts only| O[OpenRouter<br>free models]
  P -->|masked prompts only| L[Ollama<br>local models]
  W --> T[Tools + MCP servers]
  A --> D[(SQLite<br>runs, agents, vectors)]
  A --> M[/metrics/] --> PR[Prometheus] --> GF[Grafana]
```

| Layer | Technology |
| --- | --- |
| UI | React 19, Material UI, Motion, built into the image (no CDN at runtime) |
| API and engine | Python 3.12, FastAPI, httpx, PyYAML |
| Privacy | Microsoft Presidio + spaCy, custom pattern rules, per-run and per-session vaults |
| Retrieval | numpy exact cosine search (default), SQLite FTS5 BM25 fallback, optional RRF hybrid |
| Models | OpenRouter (free models), Ollama (local) |
| Edge | Caddy 2 with a local CA, or Let's Encrypt when published |
| Monitoring | Prometheus client, Prometheus, Grafana |

## Quick start

Requirements: Docker (Docker Desktop on Windows/macOS) and about 1 GB of free memory.

```bash
git clone https://github.com/rahgoel2510/agent-hq.git
cd agent-hq
```

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1     # Windows, with or without admin rights
```

```bash
./setup.sh                                              # macOS / Linux
```

Then open **https://hub.goelagents.in** (or the **Agent HQ** shortcut in no-admin mode), go to **Settings**, paste a free [OpenRouter key](https://openrouter.ai/keys) and create your first agent with **New agent**. No key? Point an agent at a local Ollama model instead. The full checklist, day-2 operations and troubleshooting are in the [Setup SOP](docs/SETUP_SOP.md).

## Documentation

| Document | What it covers |
| --- | --- |
| [Setup SOP](docs/SETUP_SOP.md) | Install on a new machine, admin and no-admin modes, backup, upgrade, troubleshooting, publishing the domain |
| [RAG SOP](docs/RAG_SOP.md) | The knowledge pipeline end to end, embedding benchmark and model choice, caching, memory, dedupe, prompts |
| [AI agents field guide](docs/ai-agents-field-guide.html) | An illustrated guide to agents and agentic AI, from basics to architecture |
| Reference (below) | Every page, setting and workflow keyword in detail |

## Project layout

```
app.py            FastAPI app: API, scheduler, alert loop, static UI
engine.py         run engine: steps, agents, LLM calls, retries, metrics
workflow.py       workflow YAML parser, expressions, templates, snippets
privacy.py pii.py masking: Presidio, pattern rules, pseudonymising vault
rag.py rag_bench.py  knowledge pipeline and embedding benchmark
providers.py catalog.py  OpenRouter / Ollama config and live model catalogue
alerts.py tools.py mcp_client.py db.py  alert rules, built-in tools, MCP client, SQLite
frontend/         React + Material UI dashboard
gateway/          Caddy HTTPS gateway config
monitoring/       Prometheus and Grafana provisioning
workspace/        sample (fictional) documents and evaluation questions
docs/             SOPs, field guide and the GitHub Pages website (index.html)
setup.ps1 setup.sh   one-command setup
```

## Contributing

Issues and pull requests are welcome. Run the UI with hot reload (`cd frontend && npm install && npm run dev`, proxied to the running container), keep every new model call behind the privacy layer, and add sample data only if it is fictional.

## License

[MIT](LICENSE)

---

# Reference

## Run 24x7 in Docker

```bash
cp .env.example .env      # optional: HQ_PORT, HQ_TOKEN, HQ_FREE_ONLY
docker compose up -d --build
```

Open https://hub.goelagents.in (see Custom domain below), or http://127.0.0.1:8000 (the `HQ_PORT` you set). The container restarts on crash and on reboot, has a health check, runs as a non-root user with a read-only filesystem, and is capped at 768 MB (Presidio uses about 200 MB of it) and half a CPU. Data lives in the `hq-data` volume. The dashboard (React + Material UI + Motion) is built inside the image; no CDN is used at runtime.

## Custom domain: https://hub.goelagents.in

The `gateway` service (Caddy) is the front door: it serves Agent HQ at `https://hub.goelagents.in` with TLS, HTTP/2 and HTTP/3, compression and security headers (`X-Frame-Options`, `nosniff`, referrer and permissions policies, no `Server` header). Page URLs are clean paths such as `/agents/hello` or `/runs/42`; the backend returns the app shell for any page path, and old `#/...` links are rewritten automatically.

Set it up on any machine with one command (details, checks and troubleshooting in [docs/SETUP_SOP.md](docs/SETUP_SOP.md)):

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1      # Windows
./setup.sh                                               # macOS / Linux
```

The script starts the containers, then checks admin rights. With admin (one UAC prompt) it maps the name in the hosts file and trusts the gateway's local root CA machine-wide, so any browser works. Without admin it trusts the CA for your account only and creates an **Agent HQ** shortcut that opens the app at the same address in its own Edge or Chrome window. The name only resolves on that machine. `HQ_DOMAIN` in `.env` changes it. To publish it for real, see section 7 of the SOP. `http://127.0.0.1:<HQ_PORT>` still works for local tools.

## Model providers

Each agent picks its own provider and model:

- **OpenRouter (cloud).** Paste your key in **Settings → Model providers**. The key is write-only: the browser only ever sees its last characters. With `HQ_FREE_ONLY=1`, a model can run only if all three hold:
  - every price OpenRouter lists for it is zero;
  - it is a `:free` variant, or `openrouter/free`;
  - it outputs text only. This rules out models such as music generators, whose token prices are zero but which bill per song.

  `openrouter/free` lets OpenRouter choose an available free model.
- **Local (private).** Ollama or any OpenAI-compatible server on your machine (`http://host.docker.internal:11434/v1` from Docker). Prompts never leave your computer. Install a model with `ollama pull llama3.1`.

### Model picker and benchmarks

The Model tab of each agent shows every model with:
- its description;
- context size and maximum output;
- input types;
- tool, reasoning and JSON support;
- open-weights status.

You can filter the list (tools, images, reasoning, long context, benchmarked) and sort it: recommended, fastest, largest context or newest. The selected model shows two kinds of numbers:

- **Measured in your runs:** calls, success rate, average latency and tokens per second. Every model call Agent HQ makes is recorded in the `model_stats` table.
- **Benchmark:** three probes that are each timed: exact instruction following, tool calling and JSON output. It uses three requests, which are free on OpenRouter's free models and private on Local. The scores reflect this server's own path to the model, so they compare models fairly here. They are not leaderboard scores.

There are two API endpoints:
- `GET /api/providers/{id}/catalog` returns the list.
- `POST /api/models/benchmark` runs the probes.

Agents use hosted models as they are; nothing is fine-tuned per agent. Use the Local provider for data that must stay private.

## Guardrails (per agent)

- **Privacy mode:** adds a data-privacy rule set to every model call (see `privacy.py`).
- **Redact:** masks secrets and personal data before they reach the model, MCP servers, logs or the database.
- **Consistent placeholders** (on by default): the same value gets the same numbered placeholder for the whole run, such as `[PERSON_1]` or `[EMAIL_ADDRESS_2]`. Models can still tell people apart without seeing them. The mapping lives in memory and is dropped when the run ends; it is never logged or stored.
- **Block secrets:** refuses runs whose input contains credentials.
- **Block personal data:** refuses runs whose input contains personal data, instead of masking it.
- **Deny data collection / zero data retention:** OpenRouter only routes to providers that don't store or train on prompts, or only to ZDR endpoints.

### Personal-data detection (Microsoft Presidio)

Each agent picks its detector on the Guardrails tab:

- **Microsoft Presidio** (default): `presidio-analyzer` with the spaCy `en_core_web_sm` model finds names, places and nationalities, plus pattern-and-checksum recognizers for emails, phones, cards, IBANs, IPs, crypto wallets and national IDs (US, UK, India, Australia, Singapore, Spain, Italy, Poland, Finland, Korea). Each hit is replaced with a tag such as `[PERSON_1]` or `[IN_PAN_1]`. After the detector, a pattern pass catches emails on unusual domains and phone formats the model scored low. A lone first or last name of someone already seen in full ("Priya" after "Priya Sharma") gets that person's placeholder.
- **Regex:** the older pattern rules in `privacy.py`.

Secrets (API keys, tokens, private keys, `password=` values) always use the pattern rules, because Presidio has no recognizers for them.

Per agent you can set:
- **Minimum confidence** (default 0.5).
- **Entity types to mask.** Dates and URLs are off by default.

**Test on sample text** shows what is detected and what the model would receive. Nothing is stored.

Every run logs an input scan on its first step, for example `Input scan (presidio): 1 EMAIL_ADDRESS, 1 PERSON (0.85)`. It lists the types and confidence of what was found, never the values.

Everything runs inside the container. The model ships in the image, and Presidio's domain check uses its bundled suffix list instead of downloading one. If Presidio can't load, agents fall back to regex and the startup log says so.

- **More accurate name and place detection:** build with `docker compose build --build-arg SPACY_MODEL=en_core_web_lg`. It costs about 400 MB more image and about 500 MB more RAM; raise `mem_limit` in `docker-compose.yml` to match.
- **API:** `GET /api/privacy/pii` returns the engine status and entity types. `POST /api/privacy/analyze` runs a dry run.

Detection is statistical and can miss unusual formats or flag ordinary words. Free cloud tiers may still log prompts, so use the Local provider for confidential data.

## Creating an agent

**New agent** opens a five-step wizard:

1. **Blueprint:** pick a working workflow to start from:
   - Single agent
   - Reasoning analyst (plan, solve with tools, critic, revise only if needed)
   - Support triage router (JSON classification and branches, pseudonymised)
   - Self-correcting writer (retry until a self-score reaches 8)
   - Extract, compute, explain (the model writes a formula, the `calc` tool computes it)
   - Private document reviewer (local file in, masked summary and risk report out)
   - Tool chain + reply
   - Agent with a safety net
2. **Brain:** name, instructions, provider, model, temperature and the tools that `agent` steps may call.
3. **Workflow:** the YAML editor with live validation, one-click snippets (reasoning step, JSON output, branch, retry until, agent, tool, on failure, privacy block, variables), an expression cheatsheet, the job graph and a plain-language "How it runs" list.
4. **Privacy:** a privacy score, a data-flow map showing where each step sends data (this machine, a local or cloud model, an external MCP server) and whether it is masked, the guardrail switches and the Presidio settings.
5. **Launch:** a summary, limits and schedule, and a test input with **Preview what the model sees**. **Create & run test** creates the agent and opens the run.

The Configure dialog edits existing agents.

## Workflows

Every agent has a GitHub Actions-style workflow, edited on the agent's page with live validation and a graph with two views:

- **Jobs:** a GitHub Actions-style job graph. Steps are placed in columns by the `${{ steps.X }}` values they read. Steps with the same inputs share a box, and `failure()`/`always()` handlers sit under a tab naming their condition. A branch such as `if: steps.triage.json.category == 'refund'` hangs off the step it tests, under a violet tab. Badges mark reasoning (brain), JSON answers (`{}`) and retry loops (↻ with attempts). Hovering a job highlights its connections. Drag to pan; use Ctrl+scroll or the buttons to zoom; full screen is available.
- **Details:** one card per step listing `uses`, `with.*`, `if` and `output`. Edges run from each reference to the step it reads.

The workflow format:

```yaml
name: Support triage router
env:                               # constants, read as env.<name>
  company: Acme
privacy:                           # tightens the agent's guardrails, never loosens them
  mask: true                       # force masking on
  pseudonymize: true               # numbered placeholders
  entities: [PERSON, IBAN_CODE]    # always mask these types
  local-only: false                # true refuses cloud models and MCP steps
steps:
  - id: triage
    uses: llm                      # one model call; `agent` runs the tool-calling loop
    with:
      format: json                 # answer must be a JSON object, read as steps.triage.json.<field>
      reasoning: medium            # none | low | medium | high
      temperature: 0
      prompt: |
        Classify: ${{ input }}
        Return JSON: {"category": "refund" | "other", "score": 0-10}
  - id: refund
    if: ${{ steps.triage.json.category == 'refund' && steps.triage.json.score >= 5 }}
    uses: llm
    with: { prompt: "Write a refund reply from ${{ env.company }}." }
  - id: draft
    uses: llm
    until: ${{ steps.draft.json.score >= 8 }}   # repeat until true…
    max-attempts: 3                             # …at most this many times (1-5)
    continue-on-error: true                     # keep the last attempt if it never gets there
    with:
      format: json
      prompt: "Attempt ${{ attempt }}. Improve: ${{ steps.draft.json.text }}. Return {\"text\": \"...\", \"score\": 1-10}"
  - id: compute
    uses: tool/calc                # built-in tool
    with: { expression: "${{ steps.triage.json.score }} * 10" }
  - id: recover
    if: failure()                  # success() | failure() | always() | cancelled()
    uses: llm
    with: { prompt: "Explain that ${{ input }} failed." }
```

**Values:** `input`, `attempt`, `env.<name>`, `agent.name`, `agent.model`, `run.id`, and `steps.<id>.output`, `.status`, `.attempts` or `.json.<field>` (with nested fields and list indexes, such as `.json.items.0`).

**Expressions** (in `${{ }}`, `if:` and `until:`):
- operators `==`, `!=`, `<`, `>`, `<=`, `>=`, `&&`, `||` and `!`;
- string literals in quotes, numbers, `true` and `false`;
- functions `contains`, `startsWith`, `endsWith`, `lower`, `upper`, `length` and `toJSON`.

As in GitHub Actions, string comparisons ignore case, and an `if:` without a status function also needs the earlier steps to have passed.

**Model steps** (`llm`, `agent`) accept in `with:`:
- `prompt`, `system`, `model`
- `reasoning`, `format`, `temperature`
- `max-turns` (`agent` steps only)

Reasoning uses OpenRouter's reasoning setting. If an endpoint refuses it, the step retries without it. On a local model, the step asks the model to think inside `<think>` tags. The thinking is logged in italics, masked, and kept out of the answer. A step with `format: json` that returns invalid JSON is asked once to fix it.

**Privacy across the workflow** (with redaction on):
- The input is masked before the run starts.
- Every prompt is masked before it is sent.
- Every tool, MCP and step output is masked before any later step, log line or the database sees it.
- MCP arguments are masked before they leave.

Each step records what was masked in its own data, and the run ends with a privacy summary.

MCP servers (Streamable HTTP) are added under **Settings → MCP connections** and attached to agents under **Configure → Instructions & tools**.

## Runs, debugging and logs

- Runs start in the background, and the run page updates live. It is laid out like a GitHub Actions run:
  - **Jobs sidebar** listing every step.
  - **Summary:** trigger, status, duration, tokens and tools.
  - **Job graph.**
  - **Annotations:** errors, warnings and skipped steps, each linked to its step.
  - **Job log:** Set up job, one collapsible group per step, then Complete job. It has line numbers, search and a settings menu.
- **Explain error** on failed runs asks the agent's own model why it failed. The model gets the redacted logs and the workflow, under the same guardrails and free-only rule.
- **Debug logging** (on the run panel, or **Re-run with debug**) adds model requests, tool arguments and tracebacks.
- Cancel a running workflow, re-run any run, or download its raw log (`##[group]`, `##[debug]`, `##[error]` format).
- **Server logs** shows config, run, alert and MCP events with filters and download.

## Knowledge (RAG chatbot)

The **Knowledge** page (`g k`) is a chatbot over the markdown files in `workspace/kb`, with personal data masked at every step. The full SOP (model choice and benchmark, caching, memory, dedupe, privacy, runbook and prompts) is in [docs/RAG_SOP.md](docs/RAG_SOP.md).

- **Ingest folder** masks, chunks, dedupes (document, exact, near-duplicate and semantic) and embeds the files with the free `nvidia/nemotron-3.5-embed-1b:free` model. Unchanged files cost no API calls.
- **Chat:** answers cite their sources; **What the model saw** shows the masked question and passages.
  - Caching: exact and semantic answer caches.
  - Memory: a running summary, plus long-term user facts, de-duplicated.
- **Free tier:** OpenRouter allows 50 free requests a day (1,000 with 10 USD of credits). When the limit is hit, ingestion defers embeddings, chat falls back to keyword search, and an extractive answer is given if the model is down.
- **Re-run the embedding benchmark** after changing documents or models: `docker exec -w /app agent-hq python rag_bench.py`.

## Other pages

- **Overview:** KPI sparklines, provider status, agent fleet cards with mini workflow graphs, recent runs, firing alerts, system health, event stream.
- **Alerts:** rules on error rate (%), p95 and average latency, run count, token use and provider health, per agent or global. Webhook notifications on firing, reminder and recovery.
- **Settings:** providers and keys, MCP connections, webhook, retention, export and import of agents and rules, system telemetry.

Keyboard: `g o`, `g a`, `g r`, `g e`, `g l`, `g s` to navigate, `n` new agent, `?` help.

## Terminal

```bash
python hq.py status | agents | alerts | runs | run hello "Greet Sam" [--debug] | logs <run_id> | eval hello cases.json
```

Set `HQ_URL` and `HQ_TOKEN` when the server is remote or protected.

## Frontend development

```bash
cd frontend && npm install && npm run dev   # proxies /api to 127.0.0.1:8001
```

## Prometheus and Grafana (optional)

```bash
docker compose --profile monitoring up -d
```

Grafana: http://127.0.0.1:3000. Metrics: `/metrics`. If you set `HQ_TOKEN`, add it to `monitoring/prometheus.yml`.

## Try it without a model

```bash
python dev/mock_llm.py     # then point the Local provider at http://host.docker.internal:11500/v1
```

Prompts containing `fail` return an error and `slow` waits two seconds, which lets you watch alerts fire.

## Security

Ports bind to localhost. Set `HQ_TOKEN` before exposing the port anywhere else. The `read_file` and `list_files` tools only see the mounted `workspace` folder. API keys and MCP headers are stored in the data volume and never returned to the browser.
