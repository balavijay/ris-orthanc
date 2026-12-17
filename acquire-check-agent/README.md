# Project 5 — Acquire & Check Agent (`acquire-check-agent/`)

Standalone Python 3.12 + FastAPI + LangGraph microservice (running on `http://127.0.0.1:8091`) that orchestrates **Stage 2 Radiology Acquisition & Safety** workflows with a parallel fan-out/fan-in graph:

1. **Protocol Support (`protocol_support`)** — selects the optimal protocol from the 12-protocol library in [`app/protocols.py`](app/protocols.py), computes patient-specific adjustments (weight, eGFR, contrast allergy, MRI implant/pacemaker, pregnancy, pediatric), checks scanner compatibility, and gates deviated protocols with `radiologist_approval_required`.
2. **Acquisition QC (`acquisition_qc`, parallel)** — checks acquired image/series completeness, DICOM header consistency, motion/artifact indicators, assigns `PASS` / `WARN` / `FAIL`, and flags suspected scanner hardware faults (Stage 2 → 6).
3. **Dose Stewardship (`dose_stewardship`, parallel)** — compares `CTDIvol` / `DLP` / `DAP` against the 8 Diagnostic Reference Levels (DRLs), tracks cumulative patient DLP across prior exams, and triggers deterministic dose alerts (`% DRL > 100`, cumulative DLP ≥ `2000`, pregnancy + ionizing radiation, or high pediatric dose).
4. **Human Sign-Off (`human_signoff`)** — pauses at `langgraph.types.interrupt()` (`PENDING_SIGNOFF`) persisted in SQLite (`data/checkpoints.db`) until resumed via `Command(resume=...)` (`sign_off`, `request_repeat`, `approve_protocol`, or `escalate`), enforcing RBAC (`RADIOLOGIST` or `ADMIN` required for `approve_protocol` when `radiologist_approval_required` is true).

---

## Workflow Graph

```mermaid
flowchart LR
    Start([START]) --> PS["1. protocol_support"]
    PS --> QC["2a. acquisition_qc (Parallel)"]
    PS --> DS["2b. dose_stewardship (Parallel)"]
    QC --> HS["3. human_signoff (interrupt)"]
    DS --> HS
    HS -->|"Command(resume=...)"| End([END])
```

- **OpenAI Structured Reasoning + Deterministic Guardrails:** When `OPENAI_API_KEY` is configured, [`app/llm.py`](app/llm.py) uses `ChatOpenAI.with_structured_output(...)` (default `gpt-5`) while deterministic guardrails ensure the LLM cannot suppress `radiologist_approval_required`, downgrade `FAIL`/`WARN` QC results, or clear dose alerts. Without a key (or on OpenAI error), it falls back to `llm_mode: "rules_fallback"`.
- **SQLite Persistence:** `langgraph-checkpoint-sqlite` (`SqliteSaver`) persists checkpoint state in `data/checkpoints.db` across restarts.

---

## Prerequisites

- **Python** `3.12+` (with `pip` and `venv`)
- **Optional:** An OpenAI API key (if omitted, the service runs in `rules_fallback` mode with full functionality)

---

## Setup & Run Individually

### 1. Create a Virtual Environment & Install Dependencies

From the `acquire-check-agent/` directory:

**Windows (PowerShell):**
```powershell
cd acquire-check-agent
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

**macOS / Linux (bash/zsh):**
```bash
cd acquire-check-agent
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

> **Note:** [`app/config.py`](app/config.py) loads `acquire-check-agent/.env` first and falls back to `../order-access-agent/.env` without overriding explicitly exported environment variables.

Supported environment variables:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `OPENAI_API_KEY` | `""` | Optional OpenAI API key; leave blank to run in `rules_fallback` mode |
| `OPENAI_MODEL` | `gpt-5` | OpenAI model name |
| `OPENAI_REASONING_EFFORT` | `minimal` | Reasoning effort (`minimal`, `low`, `medium`, `high`) for reasoning models |
| `OPENAI_BASE_URL` | `""` | Optional custom OpenAI-compatible base URL |
| `OPENAI_TIMEOUT_SECONDS` | `45` | Request timeout in seconds for LLM calls |
| `ACQUIRE_CHECK_HOST` | `127.0.0.1` | Service host metadata |
| `ACQUIRE_CHECK_PORT` | `8091` | Service port metadata |
| `ACQUIRE_CHECK_CHECKPOINT_DB` | `./data/checkpoints.db` | Path to SQLite LangGraph checkpoint database |
| `CORS_ORIGINS` | `http://localhost:3006,http://127.0.0.1:3006` | Comma-separated additional allowed CORS origins |

### 3. Start the Standalone Server

**Windows (PowerShell):**
```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8091
```

**macOS / Linux:**
```bash
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8091
```

For development auto-reload on file changes, append `--reload`:
```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8091 --reload
```

Interactive OpenAPI / Swagger docs are available at **`http://127.0.0.1:8091/docs`**.

---

## API Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Service status, `llm_mode` (`openai` \| `rules_fallback`), `llm_model`, `openai_configured`, `pending_signoffs`, `protocol_count` (`12`), and `drl_count` (`8`) |
| `GET` | `/api/v1/protocols` | Lists the 12 standardized imaging protocols and DRL catalog |
| `POST` | `/api/v1/protocol/recommend` | Fast pre-scan protocol selection, patient adjustment flags, and radiologist approval check |
| `POST` | `/api/v1/acquire/evaluate` | Executes the parallel LangGraph workflow (`protocol_support` → `[acquisition_qc, dose_stewardship]` → `human_signoff`), pausing at `interrupt()` (`PENDING_SIGNOFF`) |
| `POST` | `/api/v1/acquisitions/{thread_id}/decision` | Resumes a paused thread (`sign_off`, `request_repeat`, `approve_protocol`, or `escalate`); enforces HTTP `403` if `approve_protocol` is called by non-`RADIOLOGIST`/`ADMIN` when required |

---

## Standalone Verification

1. **Check `/health` and `/api/v1/protocols` (PowerShell):**
   ```powershell
   Invoke-RestMethod http://127.0.0.1:8091/health
   Invoke-RestMethod http://127.0.0.1:8091/api/v1/protocols
   ```

2. **Pre-scan protocol recommendation (`POST /api/v1/protocol/recommend`):**
   ```powershell
   Invoke-RestMethod -Uri http://127.0.0.1:8091/api/v1/protocol/recommend `
     -Method Post `
     -ContentType "application/json" `
     -Body (@{
       order = @{
         record_id = "REC-DEMO-201"
         accession_number = "ACC-DEMO-201"
         mrn = "MRN-2001"
         modality = "CT"
         body_site = "Chest"
         procedure_description = "CT Pulmonary Angiography"
         clinical_indication = "Acute chest pain, rule out PE"
         contrast_planned = "Y"
         allergy_status = "NKDA"
         egfr = 72
       }
       station_ae = "DAL_CT_ED1"
     } | ConvertTo-Json -Depth 5)
   ```

3. **Run post-acquisition QC & dose evaluation, then sign off (`POST /api/v1/acquire/evaluate` → `POST /api/v1/acquisitions/{thread_id}/decision`):**
   ```powershell
   $eval = Invoke-RestMethod -Uri http://127.0.0.1:8091/api/v1/acquire/evaluate `
     -Method Post `
     -ContentType "application/json" `
     -Body (@{
       order = @{
         record_id = "REC-DEMO-201"
         accession_number = "ACC-DEMO-201"
         mrn = "MRN-2001"
         modality = "CT"
         body_site = "Chest"
         procedure_description = "CT Pulmonary Angiography"
         contrast_planned = "Y"
         allergy_status = "NKDA"
         egfr = 72
       }
       protocol_used = "CT-CHEST-PE-v2"
       station_ae = "DAL_CT_ED1"
       series_count = 3
       images_acquired = 120
       contrast_used = $true
       dlp_mgycm = 420
       ctdivol_mgy = 11.5
     } | ConvertTo-Json -Depth 5)

   $eval | ConvertTo-Json -Depth 6

   # Sign off as Technologist (ravi)
   Invoke-RestMethod -Uri "http://127.0.0.1:8091/api/v1/acquisitions/$($eval.thread_id)/decision" `
     -Method Post `
     -ContentType "application/json" `
     -Body (@{
       decision = "sign_off"
       actor = "ravi"
       actor_role = "TECHNOLOGIST"
       notes = "All series complete and DRL within limits"
     } | ConvertTo-Json)
   ```

---

## Running Tests

Run the unit test suite (`8` tests covering parallel graph execution, safety guardrails, RBAC `403` enforcement for `approve_protocol`, repeat/escalation flows, and SQLite checkpointing):

```powershell
.\.venv\Scripts\python.exe -m pytest
```

*(macOS/Linux: `.venv/bin/python -m pytest`)*

---

## Optional RIS Portal Integration

When running alongside the RIS Portal (`http://localhost:3006`), RIS connects to `http://127.0.0.1:8091` by default via `ACQUIRE_CHECK_AGENT_URL` (or the `acquire_check_agent_url` setting in `/admin`). When started with the root [`../start-all.ps1`](../start-all.ps1), all 5 local services launch together automatically.

---

## Directory Structure

```text
acquire-check-agent/
├── app/
│   ├── __init__.py
│   ├── config.py        # Env configuration, OpenAI settings & CORS
│   ├── graph.py         # Parallel 3-agent LangGraph StateGraph + SqliteSaver
│   ├── llm.py           # OpenAI structured reasoning + deterministic guardrails
│   ├── main.py          # FastAPI app & HTTP endpoints (:8091)
│   ├── models.py        # Pydantic request/response schemas & normalizers
│   └── protocols.py     # 12 standardized protocols & 8 DRL reference levels
├── data/
│   └── checkpoints.db   # SQLite LangGraph checkpoints (created at runtime)
├── tests/
│   ├── conftest.py
│   └── test_agent.py    # Pytest suite (8 tests)
├── .env.example
├── requirements.txt
└── README.md
```
