# Project 4 — Order & Access Agent (`order-access-agent/`)

Standalone Python 3.12 + FastAPI + LangGraph microservice (running on `http://127.0.0.1:8090`) that orchestrates **Stage 1 Radiology Order & Access** workflows:

1. **Referral Completeness** — validates mandatory clinical fields, ACR appropriateness scoring, prior authorization status, and duplicate order detection.
2. **Scheduling & Capacity Optimization** — matches modality/capabilities against the 19 canonical floor-tagged rooms in [`app/resources.py`](app/resources.py), avoids 30-minute occupied slot conflicts, and prioritizes ground/1st-floor suites for ED/STAT/mobility-impaired patients.
3. **Patient Preparation** — evaluates contrast/allergy/eGFR risk, MRI safety screening, fasting prep instructions, and 72h/24h patient reminders.
4. **Human-in-the-Loop Approval** — pauses at `langgraph.types.interrupt()` (`PENDING_CONFIRMATION`) persisted in SQLite (`data/checkpoints.db`) until a coordinator resumes via `Command(resume=...)` (`confirm`, `modify`, or `reject`).

---

## Workflow Graph

```mermaid
flowchart LR
    Start([START]) --> RC["1. referral_completeness"]
    RC --> SC["2. scheduling_capacity"]
    SC --> PP["3. patient_preparation"]
    PP --> HA["4. human_approval (interrupt)"]
    HA -->|"Command(resume=...)"| End([END])
```

- **OpenAI Structured Reasoning + Rules Fallback:** When `OPENAI_API_KEY` is configured, [`app/llm.py`](app/llm.py) uses `ChatOpenAI.with_structured_output(...)` (default `gpt-5`) while preserving deterministic safety and slot-conflict guardrails. Without an API key (or if OpenAI is unreachable), it automatically falls back to `llm_mode: "rules_fallback"`.
- **SQLite Persistence:** `langgraph-checkpoint-sqlite` (`SqliteSaver`) persists checkpoint state in `data/checkpoints.db` across restarts.

---

## Prerequisites

- **Python** `3.12+` (with `pip` and `venv`)
- **Optional:** An OpenAI API key (if omitted, the service runs in `rules_fallback` mode with full functionality)

---

## Setup & Run Individually

### 1. Create a Virtual Environment & Install Dependencies

From the `order-access-agent/` directory:

**Windows (PowerShell):**
```powershell
cd order-access-agent
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

**macOS / Linux (bash/zsh):**
```bash
cd order-access-agent
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt
```

### 2. Configure Environment (`.env`)

Copy [`.env.example`](.env.example) to `.env`:

**Windows (PowerShell):**
```powershell
Copy-Item .env.example .env
```

**macOS / Linux:**
```bash
cp .env.example .env
```

Supported environment variables (see [`app/config.py`](app/config.py)):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `OPENAI_API_KEY` | `""` | Optional OpenAI API key; leave blank to run in `rules_fallback` mode |
| `OPENAI_MODEL` | `gpt-5` | OpenAI model name |
| `OPENAI_REASONING_EFFORT` | `minimal` | Reasoning effort (`minimal`, `low`, `medium`, `high`) for reasoning models |
| `OPENAI_BASE_URL` | `""` | Optional custom OpenAI-compatible base URL |
| `OPENAI_TIMEOUT_SECONDS` | `45` | Request timeout in seconds for LLM calls |
| `ORDER_ACCESS_HOST` | `127.0.0.1` | Service host metadata |
| `ORDER_ACCESS_PORT` | `8090` | Service port metadata |
| `ORDER_ACCESS_CHECKPOINT_DB` | `./data/checkpoints.db` | Path to SQLite LangGraph checkpoint database |
| `CORS_ORIGINS` | `http://localhost:3006,http://127.0.0.1:3006` | Comma-separated additional allowed CORS origins |

### 3. Start the Standalone Server

**Windows (PowerShell):**
```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8090
```

**macOS / Linux:**
```bash
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8090
```

For development auto-reload on file changes, append `--reload`:
```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8090 --reload
```

Interactive OpenAPI / Swagger docs are available at **`http://127.0.0.1:8090/docs`**.

---

## API Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Service status, `llm_mode` (`openai` \| `rules_fallback`), `llm_model`, `openai_configured`, `pending_proposals`, and `resource_count` (`19`) |
| `GET` | `/api/v1/resources` | Returns the 19 canonical floor-tagged rooms and scanner capabilities |
| `POST` | `/api/v1/schedule/propose` | Evaluates one unscheduled order and pauses at `interrupt()` (`PENDING_CONFIRMATION`) |
| `POST` | `/api/v1/schedule/propose-batch` | Batch scheduling across multiple orders while tracking newly proposed slots to avoid intra-batch conflicts |
| `POST` | `/api/v1/proposals/{thread_id}/decision` | Resumes a paused thread (`confirm`, `modify` with `modified_slot`, or `reject`) |
| `POST` | `/api/v1/intake/iffa` | Converts an incidental-finding follow-up (IFFA) trigger into a pre-filled order + proposed follow-up slot |

---

## Standalone Verification

1. **Check `/health` and `/api/v1/resources` (PowerShell):**
   ```powershell
   Invoke-RestMethod http://127.0.0.1:8090/health
   Invoke-RestMethod http://127.0.0.1:8090/api/v1/resources
   ```

2. **Propose a schedule slot and confirm it (`POST /api/v1/schedule/propose` → `POST /api/v1/proposals/{thread_id}/decision`):**
   ```powershell
   $proposal = Invoke-RestMethod -Uri http://127.0.0.1:8090/api/v1/schedule/propose `
     -Method Post `
     -ContentType "application/json" `
     -Body (@{
       order = @{
         record_id = "REC-DEMO-101"
         accession_number = "ACC-DEMO-101"
         mrn = "MRN-1001"
         patient_name = "Jane Doe"
         modality = "CT"
         procedure_description = "CT Chest w/ Contrast"
         clinical_indication = "Suspected pulmonary embolism"
         priority = "STAT"
         contrast_planned = "Y"
         allergy_status = "NKDA"
       }
     } | ConvertTo-Json -Depth 5)

   $proposal | ConvertTo-Json -Depth 6

   # Resume the LangGraph thread as Scheduling Coordinator (sofia)
   Invoke-RestMethod -Uri "http://127.0.0.1:8090/api/v1/proposals/$($proposal.thread_id)/decision" `
     -Method Post `
     -ContentType "application/json" `
     -Body (@{
       decision = "confirm"
       actor = "sofia"
       notes = "Confirmed ED CT slot"
     } | ConvertTo-Json)
   ```

---

## Running Tests

Run the unit test suite (`11` tests covering graph execution, conflict avoidance, batch proposals, IFFA intake, and SQLite checkpoint resume):

```powershell
.\.venv\Scripts\python.exe -m pytest
```

*(macOS/Linux: `.venv/bin/python -m pytest`)*

---

## Optional RIS Portal Integration

When running alongside the RIS Portal (`http://localhost:3006`), RIS connects to `http://127.0.0.1:8090` by default via `ORDER_ACCESS_AGENT_URL` (or the `order_access_agent_url` setting in `/admin`). When started with the root [`../start-all.ps1`](../start-all.ps1), all 5 local services launch together automatically.

---

## Directory Structure

```text
order-access-agent/
├── app/
│   ├── __init__.py
│   ├── config.py        # Env configuration, OpenAI settings & CORS
│   ├── graph.py         # 4-node LangGraph StateGraph + SqliteSaver
│   ├── llm.py           # OpenAI structured reasoning + fallback helpers
│   ├── main.py          # FastAPI app & HTTP endpoints (:8090)
│   ├── models.py        # Pydantic request/response schemas & normalizers
│   └── resources.py     # 19-room canonical floor-tagged Resource Master
├── data/
│   └── checkpoints.db   # SQLite LangGraph checkpoints (created at runtime)
├── tests/
│   ├── conftest.py
│   └── test_agent.py    # Pytest suite (11 tests)
├── .env.example
├── requirements.txt
└── README.md
```
