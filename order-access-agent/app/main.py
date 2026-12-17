"""FastAPI application for the Order & Access Agent microservice (Project 4)."""

from __future__ import annotations

import calendar
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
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
from app.graph import OrderAccessWorkflowService
from app.models import (
    DecisionRequest,
    IffaIntakeRequest,
    ProposeBatchRequest,
    ProposeRequest,
)
from app.resources import RESOURCE_MASTER, get_all_resources


def _add_months(base: date, months: int) -> date:
    month_idx = base.month - 1 + max(0, months)
    year = base.year + month_idx // 12
    month = month_idx % 12 + 1
    day = min(base.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def create_app(checkpoint_db_path: str | None = None) -> FastAPI:
    """Create and configure the FastAPI application instance."""

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        service = OrderAccessWorkflowService(db_path=checkpoint_db_path)
        application.state.workflow_service = service
        try:
            yield
        finally:
            service.close()

    application = FastAPI(
        title="Order & Access Agent (Project 4)",
        version="1.0.0",
        description="LangGraph 3-agent orchestration for radiology referral completeness, capacity scheduling, and patient preparation.",
        lifespan=lifespan,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=get_cors_origins(),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _get_service(request: Request) -> OrderAccessWorkflowService:
        svc = getattr(request.app.state, "workflow_service", None)
        if svc is None:
            svc = OrderAccessWorkflowService(db_path=checkpoint_db_path)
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
            "pending_proposals": svc.pending_proposals_count(),
            "resource_count": len(RESOURCE_MASTER),
        }

    @application.get("/api/v1/resources")
    def list_resources() -> dict[str, Any]:
        return {"resources": get_all_resources()}

    @application.post("/api/v1/schedule/propose")
    def propose_schedule(payload: ProposeRequest, request: Request) -> dict[str, Any]:
        svc = _get_service(request)
        occupied = [
            s.model_dump(exclude_none=True) if hasattr(s, "model_dump") else dict(s)
            for s in payload.occupied_slots
        ]
        return svc.propose(
            raw_order=payload.order,
            target_date=payload.target_date,
            occupied_slots=occupied,
            patient_recent_orders=payload.patient_recent_orders,
            available_rooms=payload.available_rooms,
        )

    @application.post("/api/v1/schedule/propose-batch")
    def propose_schedule_batch(
        payload: ProposeBatchRequest, request: Request
    ) -> dict[str, Any]:
        svc = _get_service(request)
        proposals: list[dict[str, Any]] = []

        shared_occupied = [
            s.model_dump(exclude_none=True) if hasattr(s, "model_dump") else dict(s)
            for s in payload.occupied_slots
        ]

        if payload.items:
            for item in payload.items:
                item_occupied = [
                    s.model_dump(exclude_none=True) if hasattr(s, "model_dump") else dict(s)
                    for s in item.occupied_slots
                ]
                combined_occupied = shared_occupied + item_occupied
                prop = svc.propose(
                    raw_order=item.order,
                    target_date=item.target_date or payload.target_date,
                    occupied_slots=combined_occupied,
                    patient_recent_orders=item.patient_recent_orders
                    or payload.patient_recent_orders,
                    available_rooms=item.available_rooms or payload.available_rooms,
                )
                proposals.append(prop)
                slot = prop["proposed_slot"]
                shared_occupied.append(
                    {
                        "date": slot["date"],
                        "time": slot["time"],
                        "room": slot["room"],
                        "ae_title": slot["ae_title"],
                    }
                )
        elif payload.orders:
            for order in payload.orders:
                prop = svc.propose(
                    raw_order=order,
                    target_date=payload.target_date,
                    occupied_slots=list(shared_occupied),
                    patient_recent_orders=payload.patient_recent_orders,
                    available_rooms=payload.available_rooms,
                )
                proposals.append(prop)
                slot = prop["proposed_slot"]
                shared_occupied.append(
                    {
                        "date": slot["date"],
                        "time": slot["time"],
                        "room": slot["room"],
                        "ae_title": slot["ae_title"],
                    }
                )

        return {"proposals": proposals}

    @application.post("/api/v1/proposals/{thread_id}/decision")
    def decide_proposal(
        thread_id: str, payload: DecisionRequest, request: Request
    ) -> dict[str, Any]:
        svc = _get_service(request)
        if payload.decision == "modify" and payload.modified_slot is None:
            raise HTTPException(
                status_code=400,
                detail="modified_slot is required when decision is 'modify'",
            )
        try:
            return svc.decide(
                thread_id=thread_id,
                decision=payload.decision,
                actor=payload.actor,
                modified_slot=(
                    payload.modified_slot.model_dump()
                    if payload.modified_slot is not None
                    else None
                ),
                notes=payload.notes,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @application.post("/api/v1/intake/iffa")
    def intake_iffa(payload: IffaIntakeRequest, request: Request) -> dict[str, Any]:
        svc = _get_service(request)
        try:
            rep_date = (
                date.fromisoformat(payload.report_date[:10])
                if payload.report_date
                else date.today()
            )
        except ValueError:
            rep_date = date.today()

        due_by_date = _add_months(rep_date, payload.interval_months).isoformat()
        ts_suffix = datetime.now(timezone.utc).strftime("%H%M%S")
        safe_case = payload.source_case_id.replace(" ", "-")
        record_id = f"ORD-IFFA-{safe_case}"
        accession_number = f"ACC-IFFA-{ts_suffix}"

        prefilled_order: dict[str, Any] = {
            "record_id": record_id,
            "accession_number": accession_number,
            "mrn": payload.mrn,
            "patient_name": payload.patient_name,
            "dob": payload.dob or "",
            "sex": payload.sex or "",
            "modality": payload.modality.upper(),
            "procedure_description": payload.recommended_exam,
            "body_site": payload.body_site,
            "contrast_planned": "Y" if payload.contrast else "N",
            "clinical_indication": (
                f"Follow-up ({payload.interval_months}m) for {payload.source_finding} "
                f"[Source: {payload.source_case_id}]"
            ),
            "follow_up_source": payload.source_case_id,
            "referring_physician": payload.referring_physician
            or "IFFA Follow-Up Orchestrator",
            "priority": payload.priority or "Routine",
            "allergy_status": "NKDA" if not payload.contrast else "",
            "facility": payload.facility or "Dallas Main",
            "due_by": due_by_date,
        }

        occupied = [
            s.model_dump(exclude_none=True) if hasattr(s, "model_dump") else dict(s)
            for s in payload.occupied_slots
        ]

        proposal = svc.propose(
            raw_order=prefilled_order,
            target_date=due_by_date,
            occupied_slots=occupied,
            patient_recent_orders=payload.patient_recent_orders,
            available_rooms=payload.available_rooms,
        )

        return {
            **proposal,
            "source_case_id": payload.source_case_id,
            "due_by_date": due_by_date,
            "prefilled_order": prefilled_order,
        }

    return application


app = create_app()
