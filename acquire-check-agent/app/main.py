"""FastAPI application for the Acquire & Check Agent microservice (Project 5)."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware

from app.config import (
    PORT,
    SERVICE_NAME,
    detect_llm_mode,
    get_cors_origins,
    get_openai_api_key,
    get_openai_model,
)
from app.graph import AcquireCheckWorkflowService
from app.models import (
    AcquireEvaluateRequest,
    AcquisitionDecisionRequest,
    ProtocolRecommendRequest,
    extract_raw_record,
)
from app.protocols import PROTOCOL_LIBRARY, get_all_protocols, get_drl_count


def create_app(checkpoint_db_path: str | None = None) -> FastAPI:
    """Create and configure the FastAPI application instance."""

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        service = AcquireCheckWorkflowService(db_path=checkpoint_db_path)
        application.state.workflow_service = service
        try:
            yield
        finally:
            service.close()

    application = FastAPI(
        title="Acquire & Check Agent (Project 5)",
        version="1.0.0",
        description="Parallel 3-agent LangGraph orchestration for Stage 2 radiology protocol support, acquisition QC, and dose stewardship.",
        lifespan=lifespan,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=get_cors_origins(),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _get_service(request: Request) -> AcquireCheckWorkflowService:
        svc = getattr(request.app.state, "workflow_service", None)
        if svc is None:
            svc = AcquireCheckWorkflowService(db_path=checkpoint_db_path)
            request.app.state.workflow_service = svc
        return svc

    @application.get("/health")
    def health(request: Request) -> dict[str, Any]:
        svc = _get_service(request)
        return {
            "status": "ok",
            "service": SERVICE_NAME,
            "port": PORT,
            "llm_mode": detect_llm_mode(),
            "llm_model": get_openai_model(),
            "openai_configured": bool(get_openai_api_key()),
            "checkpointer": "sqlite",
            "pending_signoffs": svc.pending_signoffs_count(),
            "protocol_count": len(PROTOCOL_LIBRARY),
            "drl_count": get_drl_count(),
        }

    @application.get("/api/v1/protocols")
    def list_protocols() -> dict[str, Any]:
        return {"protocols": get_all_protocols()}

    @application.post("/api/v1/protocol/recommend")
    def recommend_protocol(
        payload: ProtocolRecommendRequest, request: Request
    ) -> dict[str, Any]:
        svc = _get_service(request)
        raw_record = extract_raw_record(payload)
        return svc.recommend_protocol(
            raw_record=raw_record,
            prior_studies=payload.prior_studies,
        )

    @application.post("/api/v1/acquire/evaluate")
    def evaluate_acquisition(
        payload: AcquireEvaluateRequest, request: Request
    ) -> dict[str, Any]:
        svc = _get_service(request)
        raw_record = extract_raw_record(payload)
        return svc.evaluate(
            raw_record=raw_record,
            prior_studies=payload.prior_studies,
            thread_id=payload.thread_id,
        )

    @application.post("/api/v1/acquisitions/{thread_id}/decision")
    def decide_acquisition(
        thread_id: str, payload: AcquisitionDecisionRequest, request: Request
    ) -> dict[str, Any]:
        svc = _get_service(request)
        try:
            return svc.decide(
                thread_id=thread_id,
                decision=payload.decision,
                actor=payload.actor,
                actor_role=payload.actor_role,
                notes=payload.notes,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    return application


app = create_app()
