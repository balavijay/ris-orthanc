"""FastAPI application for the Follow-Up & Close Agent microservice (Project 6)."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

from app.confidence_rules import DecisionGateError, load_confidence_rules
from app.config import (
    PORT,
    SERVICE_NAME,
    detect_llm_mode,
    get_cors_origins,
    get_openai_api_key,
    get_openai_model,
)
from app.graph import FollowUpCloseWorkflowService
from app.models import (
    ExtractFollowUpRequest,
    FollowUpDecisionRequest,
    OverdueEvaluateRequest,
    ScoreConfidenceRequest,
)
from app.overdue import evaluate_overdue_batch


def create_app(checkpoint_db_path: str | None = None) -> FastAPI:
    """Create and configure the FastAPI application instance."""

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        service = FollowUpCloseWorkflowService(db_path=checkpoint_db_path)
        application.state.workflow_service = service
        try:
            yield
        finally:
            service.close()

    application = FastAPI(
        title="Follow-Up & Close Agent (Project 6)",
        version="1.0.0",
        description=(
            "LangGraph orchestration for Stage 5 Incidental Finding Follow-up & Close "
            "(Recommendation Extraction, YAML IFU-CONFIDENCE-POC-001 Scoring, Coordinator Handoffs, Overdue Escalation)."
        ),
        lifespan=lifespan,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=get_cors_origins(),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _get_service(request: Request) -> FollowUpCloseWorkflowService:
        svc = getattr(request.app.state, "workflow_service", None)
        if svc is None:
            svc = FollowUpCloseWorkflowService(db_path=checkpoint_db_path)
            request.app.state.workflow_service = svc
        return svc

    @application.get("/health")
    def health(request: Request) -> dict[str, Any]:
        svc = _get_service(request)
        rules = load_confidence_rules()
        ruleset_meta = rules.get("ruleset", {})
        return {
            "status": "ok",
            "service": SERVICE_NAME,
            "port": PORT,
            "llm_mode": detect_llm_mode(),
            "llm_model": get_openai_model(),
            "openai_configured": bool(get_openai_api_key()),
            "checkpointer": "sqlite",
            "ruleset_id": str(ruleset_meta.get("id", "IFU-CONFIDENCE-POC-001")),
            "ruleset_version": str(ruleset_meta.get("version", "1.0.0")),
            "pending_cases": svc.pending_cases_count(),
        }

    @application.get("/api/v1/rules")
    def get_rules() -> dict[str, Any]:
        return load_confidence_rules()

    @application.post("/api/v1/follow-ups/extract")
    def extract_follow_up(
        payload: ExtractFollowUpRequest, request: Request
    ) -> dict[str, Any]:
        svc = _get_service(request)
        return svc.extract_and_start(payload.model_dump(exclude_none=True))

    @application.post("/api/v1/follow-ups/score")
    def score_follow_up(
        payload: ScoreConfidenceRequest, request: Request
    ) -> dict[str, Any]:
        svc = _get_service(request)
        return svc.score_only(payload.model_dump(exclude_none=True))

    @application.post("/api/v1/follow-ups/{thread_id}/decision")
    def decide_follow_up(
        thread_id: str, payload: FollowUpDecisionRequest, request: Request
    ) -> dict[str, Any]:
        svc = _get_service(request)
        try:
            return svc.decide(thread_id, payload.model_dump(exclude_none=True))
        except DecisionGateError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @application.post("/api/v1/overdue/evaluate")
    def evaluate_overdue(payload: OverdueEvaluateRequest) -> dict[str, Any]:
        cases = list(payload.cases)
        if not cases and payload.case is not None:
            cases = [payload.case]
        return evaluate_overdue_batch(cases, as_of_date=payload.as_of_date)

    return application


app = create_app()
