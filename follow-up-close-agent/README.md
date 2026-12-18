# Project 6 — Follow-Up & Close Agent (`follow-up-close-agent/`)

Standalone Python 3.12 + FastAPI + LangGraph microservice (running on `http://127.0.0.1:8092`) that orchestrates **Stage 5 Incidental Finding Follow-up & Close (IFFA)** workflows:

1. **Recommendation Extraction (`recommendation_extraction`, Agent 2A)** — extracts the 6 structured follow-up fields (`finding`, `location`, `size`, `next_exam`, `interval`, `action`), character-indexed `evidence_span`, clinical guideline (`Fleischner 2017`, `Lung-RADS`, `BI-RADS`, `ACR Incidental` for thyroid/adrenal/renal/pancreatic/liver/vascular), comparison status, and safety flags (negation detection → `DO_NOT_CREATE_CASE`, duplicate linking → `LINK_TO_EXISTING_CASE`, missing interval / conflicting sections → `needs_human_review=True`).
2. **Confidence Scoring (`confidence_scoring`)** — dynamically loads [`incidental_followup_confidence_rules.yaml`](config/incidental_followup_confidence_rules.yaml) (`IFU-CONFIDENCE-POC-001` v`1.0.0`) via `yaml.safe_load()` and deterministically evaluates all 7 weighted components, 5 penalties, 5 hard-stops, and 4 routing bands (`HIGH`/GREEN, `MEDIUM`/AMBER, `LOW`/ORANGE, `VERY_LOW`/RED).
3. **Human Review Gate (`human_review`)** — pauses at `langgraph.types.interrupt()` (`PENDING_REVIEW`) persisted in SQLite (`data/checkpoints.db`) until resumed via `Command(resume=...)` enforcing YAML `admin_decision_rules` (`approve`, `reject`, `escalate`) plus `clinical_resolve` RBAC (`RADIOLOGIST` / `DOCTOR`), optimistic concurrency (`row_version`), and `evidence_reviewed` checks.
4. **Follow-up Coordinator (`followup_coordinator`, Agent 2B)** — generates Stage 5 → 1 order pre-fills (`Plan next visit`), Stage 5 → 4 addendum requests (`Return to radiology`), escalation tasks (`Escalate`), or closure notes (`No further action`).
5. **Overdue Escalation Evaluator (Agent 2C, `POST /api/v1/overdue/evaluate`)** — applies standard 3-day grace period, reminder windows (`due_date`, `+7d`, `+14d`; urgent `due_date`, `+1d`, `+2d`), and 3-tier escalation chain (`Coordinator` → `Referring Provider` → `Department Lead / Quality Team`).

---

## Workflow Graph

```mermaid
flowchart LR
    Start([START]) --> RE["1. recommendation_extraction (2A)"]
    RE -->|"DO_NOT_CREATE_CASE"| End([END])
    RE -->|"CREATE_CASE / LINK_TO_EXISTING_CASE"| CS["2. confidence_scoring (IFU-CONFIDENCE-POC-001)"]
    CS --> HR["3. human_review (interrupt)"]
    HR -->|"Command(resume=...)"| FC["4. followup_coordinator (2B)"]
    FC --> End
```

- **OpenAI Structured Reasoning + Deterministic Guardrails:** When `OPENAI_API_KEY` is configured, [`app/llm.py`](app/llm.py) uses `ChatOpenAI.with_structured_output(...)` (default `gpt-5`) only to enrich clinical wording and summaries; it never alters numeric confidence scores, bands, hard-stops, or `approval_enabled`. Without a key (or on error), it falls back to `llm_mode: "rules_fallback"`.
- **SQLite Persistence:** `langgraph-checkpoint-sqlite` (`SqliteSaver`) persists checkpoint state in `data/checkpoints.db`.

---

## Setup & Run Individually

From `follow-up-close-agent/`:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8092
```

Run tests:

```powershell
.\.venv\Scripts\pytest.exe -v
```

---

## API Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Service status, `llm_mode`, `ruleset_id`, `ruleset_version`, `pending_cases` |
| `GET` | `/api/v1/rules` | Returns dynamically loaded `IFU-CONFIDENCE-POC-001` YAML configuration |
| `POST` | `/api/v1/follow-ups/extract` | Runs extraction + scoring graph (`END` on negation or `interrupt()` at `PENDING_REVIEW`) |
| `POST` | `/api/v1/follow-ups/score` | Stateless deterministic scoring / signal simulation |
| `POST` | `/api/v1/follow-ups/{thread_id}/decision` | Resumes paused thread (`409` version mismatch, `403` blocked/RBAC, `422` missing required fields) |
| `POST` | `/api/v1/overdue/evaluate` | Batch Agent 2C overdue & 3-tier escalation evaluator |
