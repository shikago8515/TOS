from __future__ import annotations

import asyncio
import json
import queue
from datetime import date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import ValidationError

from .config import Settings
from .contracts import (
    AssistantQuestion,
    BusinessFollowUpUpdate,
    DiagnosticBundle,
    EventBatch,
    RunQuery,
)
from .evidence_broker import EvidenceBroker, EvidenceBrokerError
from .evidence_contracts import EvidenceResponseEnvelope, HelperRegistration
from .incident_contracts import IncidentAssistantQuestion, IncidentBatch, IncidentQuery
from .projection import InvalidStateTransition
from .security import authorization_header, require_token
from .service import (
    BusinessFollowUpNotAllowed,
    IncidentRateLimitExceeded,
    ObserverService,
    RunAnalysisNotAllowed,
)
from .store import AmbiguousRunReference, DuplicateBodyConflict
from .model_config import ModelConfigPatch, ModelConfigService, ModelConfigTestRequest
from .model_config.crypto import ConfigEncryptionError
from .model_config.service import ModelConnectionTestError
from .model_config.validation import ModelConfigValidationError


def build_router(
    settings: Settings,
    service: ObserverService,
    evidence_broker: EvidenceBroker,
    model_config_service: ModelConfigService,
) -> APIRouter:
    router = APIRouter()

    def require_ingest(authorization: str | None = Depends(authorization_header)) -> None:
        require_token(settings.ingest_token, authorization)

    def require_internal(authorization: str | None = Depends(authorization_header)) -> None:
        require_token(settings.internal_token, authorization)

    @router.get("/internal/v1/model-config", dependencies=[Depends(require_internal)])
    async def get_model_config() -> dict[str, object]:
        return model_config_service.get().model_dump()

    @router.put("/internal/v1/model-config", dependencies=[Depends(require_internal)])
    async def put_model_config(payload: dict[str, object]) -> dict[str, object]:
        try:
            patch = ModelConfigPatch.model_validate(payload)
            return (await run_in_threadpool(model_config_service.update, patch)).model_dump()
        except ValidationError as exc:
            raise HTTPException(status_code=400, detail="Invalid model configuration") from exc
        except ModelConfigValidationError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except ConfigEncryptionError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @router.post("/internal/v1/model-config:test", dependencies=[Depends(require_internal)])
    async def test_model_config(payload: dict[str, object]) -> dict[str, object]:
        try:
            request = ModelConfigTestRequest.model_validate(payload)
            return await run_in_threadpool(model_config_service.test, request)
        except ValidationError as exc:
            raise HTTPException(status_code=400, detail="Invalid model configuration") from exc
        except (ModelConfigValidationError, ModelConnectionTestError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post(
        "/internal/v1/model-config/deepseek-balance",
        dependencies=[Depends(require_internal)],
    )
    async def get_deepseek_balance(payload: dict[str, object]) -> dict[str, object]:
        try:
            request = ModelConfigTestRequest.model_validate(payload)
            return await run_in_threadpool(model_config_service.deepseek_balance, request)
        except ValidationError as exc:
            raise HTTPException(status_code=400, detail="Invalid model configuration") from exc
        except (ModelConfigValidationError, ModelConnectionTestError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/healthz")
    async def health() -> dict[str, object]:
        return {"ok": True, "ready": service.ready, "service": "run-observer", "version": "0.1.0"}

    @router.post("/v1/events:batch", dependencies=[Depends(require_ingest)])
    async def ingest_events(batch: EventBatch, request: Request) -> dict[str, object]:
        content_length = int(request.headers.get("content-length") or 0)
        if content_length and content_length > settings.event_batch_bytes:
            raise HTTPException(status_code=413, detail="Event batch exceeds configured byte limit")
        if len(batch.events) > settings.event_batch_limit:
            raise HTTPException(status_code=413, detail="Event batch exceeds configured event limit")
        if settings.ingest_source_system and any(
            event.source.system != settings.ingest_source_system for event in batch.events
        ):
            raise HTTPException(status_code=403, detail="Token is not allowed for this source system")
        try:
            return await run_in_threadpool(service.ingest_batch, batch)
        except DuplicateBodyConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except AmbiguousRunReference as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except InvalidStateTransition as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/v1/diagnostic-bundles", dependencies=[Depends(require_ingest)])
    async def ingest_diagnostic_bundle(bundle: DiagnosticBundle) -> dict[str, object]:
        if settings.ingest_source_system and bundle.source.system != settings.ingest_source_system:
            raise HTTPException(status_code=403, detail="Token is not allowed for this source system")
        try:
            return await run_in_threadpool(service.ingest_diagnostic_bundle, bundle)
        except DuplicateBodyConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except AmbiguousRunReference as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/v1/incidents:batch", dependencies=[Depends(require_ingest)])
    async def ingest_incidents(batch: IncidentBatch, request: Request) -> dict[str, object]:
        content_length = int(request.headers.get("content-length") or 0)
        if content_length and content_length > settings.incident_batch_bytes:
            raise HTTPException(status_code=413, detail="Incident batch exceeds configured byte limit")
        if len(batch.incidents) > settings.incident_batch_limit:
            raise HTTPException(status_code=413, detail="Incident batch exceeds configured incident limit")
        if settings.ingest_source_system and any(
            incident.source.system != settings.ingest_source_system
            for incident in batch.incidents
        ):
            raise HTTPException(status_code=403, detail="Token is not allowed for this source system")
        try:
            return await run_in_threadpool(service.ingest_incident_batch, batch)
        except DuplicateBodyConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except IncidentRateLimitExceeded as exc:
            raise HTTPException(status_code=429, detail=str(exc)) from exc

    @router.post("/v1/helpers/register", dependencies=[Depends(require_ingest)])
    async def register_helper(registration: HelperRegistration) -> dict[str, object]:
        if settings.ingest_source_system and registration.source.system != settings.ingest_source_system:
            raise HTTPException(status_code=403, detail="Token is not allowed for this source system")
        return await run_in_threadpool(evidence_broker.register, registration)

    @router.get("/v1/evidence-requests/poll", dependencies=[Depends(require_ingest)])
    async def poll_evidence_requests(
        source_system: str = Query(..., alias="sourceSystem", min_length=1, max_length=64),
        environment: str = Query(..., min_length=1, max_length=64),
        instance_id: str = Query(..., alias="instanceId", min_length=1, max_length=128),
        tenant_id: str = Query("", alias="tenantId", max_length=128),
        owner_user_id: str = Query("", alias="ownerUserId", max_length=128),
        wait_seconds: float = Query(25.0, alias="waitSeconds", ge=0, le=25),
    ) -> dict[str, object]:
        if settings.ingest_source_system and source_system != settings.ingest_source_system:
            raise HTTPException(status_code=403, detail="Token is not allowed for this source system")
        try:
            requests = await run_in_threadpool(
                evidence_broker.poll,
                source_system=source_system,
                environment=environment,
                instance_id=instance_id,
                tenant_id=tenant_id,
                owner_user_id=owner_user_id,
                wait_seconds=wait_seconds,
            )
        except EvidenceBrokerError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"ok": True, "requests": requests}

    @router.post("/v1/evidence-responses", dependencies=[Depends(require_ingest)])
    async def ingest_evidence_response(
        envelope: EvidenceResponseEnvelope,
        request: Request,
    ) -> dict[str, object]:
        content_length = int(request.headers.get("content-length") or 0)
        if content_length and content_length > settings.incident_evidence_fragment_bytes + 262_144:
            raise HTTPException(status_code=413, detail="Evidence response exceeds configured page limit")
        if settings.ingest_source_system and envelope.source.system != settings.ingest_source_system:
            raise HTTPException(status_code=403, detail="Token is not allowed for this source system")
        try:
            return await run_in_threadpool(evidence_broker.respond, envelope)
        except EvidenceBrokerError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.get("/internal/v1/incidents", dependencies=[Depends(require_internal)])
    async def list_incidents(
        page: int = Query(1, ge=1),
        page_size: int = Query(20, ge=1, le=100, alias="pageSize"),
        status_filter: str = Query(
            "",
            alias="status",
            pattern=r"^$|^(open|investigating|resolved|ignored)(,(open|investigating|resolved|ignored))*$",
        ),
        severity: str = Query(""),
        source_system: str = Query("", alias="sourceSystem"),
        environment: str = Query(""),
        component: str = Query(""),
        kind: str = Query(""),
        tenant_id: str = Query("", alias="tenantId"),
        scope_kind: str = Query("", alias="scopeKind", pattern=r"^$|^(tenant|owner|instance)$"),
        scope_id: str = Query("", alias="scopeId", max_length=128),
        keyword: str = Query(""),
        date_from: datetime | None = Query(None, alias="dateFrom"),
        date_to: datetime | None = Query(None, alias="dateTo"),
    ) -> dict[str, object]:
        query = IncidentQuery(
            page=page,
            pageSize=page_size,
            status=status_filter,
            severity=severity,
            sourceSystem=source_system,
            environment=environment,
            component=component,
            kind=kind,
            tenantId=tenant_id,
            scopeKind=scope_kind,
            scopeId=scope_id,
            keyword=keyword,
            dateFrom=date_from,
            dateTo=date_to,
        )
        return await run_in_threadpool(service.list_incidents, query)

    @router.get(
        "/internal/v1/incidents/{source_system}/{environment}/{scope_kind}/{scope_id}/{fingerprint}",
        dependencies=[Depends(require_internal)],
    )
    async def get_incident(
        source_system: str,
        environment: str,
        scope_id: str,
        fingerprint: str,
        scope_kind: str = Path(pattern=r"^(tenant|owner|instance)$"),
    ) -> dict[str, object]:
        detail = await run_in_threadpool(
            service.get_incident_detail,
            source_system,
            environment,
            scope_kind,
            scope_id,
            fingerprint,
        )
        if not detail:
            raise HTTPException(status_code=404, detail="Incident not found")
        return detail

    @router.post(
        "/internal/v1/incidents/{source_system}/{environment}/{scope_kind}/{scope_id}/{fingerprint}/analysis:retry",
        dependencies=[Depends(require_internal)],
    )
    async def retry_incident_analysis(
        source_system: str,
        environment: str,
        scope_id: str,
        fingerprint: str,
        scope_kind: str = Path(pattern=r"^(tenant|owner|instance)$"),
    ) -> dict[str, object]:
        try:
            analysis = await run_in_threadpool(
                service.analyze_incident,
                source_system,
                environment,
                scope_kind,
                scope_id,
                fingerprint,
            )
        except RunAnalysisNotAllowed as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not analysis:
            raise HTTPException(status_code=404, detail="Incident not found")
        return {"ok": True, "analysis": analysis}

    @router.post(
        "/internal/v1/incidents/{source_system}/{environment}/{scope_kind}/{scope_id}/{fingerprint}/assistant:answer",
        dependencies=[Depends(require_internal)],
    )
    async def answer_incident(
        source_system: str,
        environment: str,
        scope_id: str,
        fingerprint: str,
        request: IncidentAssistantQuestion,
        scope_kind: str = Path(pattern=r"^(tenant|owner|instance)$"),
    ) -> dict[str, object]:
        try:
            answer = await run_in_threadpool(
                service.answer_incident,
                source_system,
                environment,
                scope_kind,
                scope_id,
                fingerprint,
                request.question,
            )
        except RunAnalysisNotAllowed as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not answer:
            raise HTTPException(status_code=404, detail="Incident not found")
        return {"ok": True, "answer": answer}

    @router.get("/internal/v1/runs", dependencies=[Depends(require_internal)])
    async def list_runs(
        page: int = Query(1, ge=1),
        page_size: int = Query(20, ge=1, le=100, alias="pageSize"),
        status_filter: str = Query("", alias="status"),
        source_system: str = Query("", alias="sourceSystem"),
        module_id: str = Query("", alias="moduleId"),
        outcome_category: str = Query("", alias="outcomeCategory"),
        business_status: str = Query("", alias="businessStatus"),
        keyword: str = Query(""),
        tenant_id: str = Query("", alias="tenantId"),
        canonical_run_key: str = Query(
            "", alias="canonicalRunKey", pattern=r"^$|^[a-f0-9]{64}$"
        ),
        scope_kind: str = Query(
            "", alias="scopeKind", pattern=r"^$|^(tenant|owner|instance|legacy)$"
        ),
        scope_id: str = Query("", alias="scopeId", max_length=128),
        date_from: datetime | None = Query(None, alias="dateFrom"),
        date_to: datetime | None = Query(None, alias="dateTo"),
    ) -> dict[str, object]:
        query = RunQuery(
            page=page,
            pageSize=page_size,
            status=status_filter,
            sourceSystem=source_system,
            moduleId=module_id,
            outcomeCategory=outcome_category,
            businessStatus=business_status,
            keyword=keyword,
            tenantId=tenant_id,
            canonicalRunKey=canonical_run_key,
            scopeKind=scope_kind,
            scopeId=scope_id,
            dateFrom=date_from,
            dateTo=date_to,
        )
        return await run_in_threadpool(service.list_runs, query)

    @router.get(
        "/internal/v1/runs/{source_system}/{environment}/{run_id}",
        dependencies=[Depends(require_internal)],
    )
    async def get_run(source_system: str, environment: str, run_id: str) -> dict[str, object]:
        try:
            detail = await run_in_threadpool(
                service.get_run_detail, source_system, environment, run_id
            )
        except AmbiguousRunReference as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not detail:
            raise HTTPException(status_code=404, detail="Run not found")
        return detail

    @router.get(
        "/internal/v1/runs/by-key/{canonical_run_key}",
        dependencies=[Depends(require_internal)],
    )
    async def get_run_by_key(
        canonical_run_key: str = Path(pattern=r"^[a-f0-9]{64}$"),
    ) -> dict[str, object]:
        detail = await run_in_threadpool(
            service.get_run_detail_by_key, canonical_run_key
        )
        if not detail:
            raise HTTPException(status_code=404, detail="Run not found")
        return detail

    @router.post(
        "/internal/v1/runs/by-key/{canonical_run_key}/business-follow-up",
        dependencies=[Depends(require_internal)],
    )
    async def update_business_follow_up(
        payload: BusinessFollowUpUpdate,
        canonical_run_key: str = Path(pattern=r"^[a-f0-9]{64}$"),
    ) -> dict[str, object]:
        try:
            run = await run_in_threadpool(
                service.update_business_follow_up,
                canonical_run_key,
                payload,
            )
        except BusinessFollowUpNotAllowed as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not run:
            raise HTTPException(status_code=404, detail="Run not found")
        return {"ok": True, "run": run}

    @router.post(
        "/internal/v1/runs/{source_system}/{environment}/{run_id}/analysis:retry",
        dependencies=[Depends(require_internal)],
    )
    async def retry_analysis(source_system: str, environment: str, run_id: str) -> dict[str, object]:
        try:
            analysis = await run_in_threadpool(
                service.analyze_run, source_system, environment, run_id
            )
        except AmbiguousRunReference as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except RunAnalysisNotAllowed as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not analysis:
            raise HTTPException(status_code=404, detail="Run not found")
        return {"ok": True, "analysis": analysis}

    @router.post(
        "/internal/v1/runs/by-key/{canonical_run_key}/analysis:retry",
        dependencies=[Depends(require_internal)],
    )
    async def retry_analysis_by_key(
        canonical_run_key: str = Path(pattern=r"^[a-f0-9]{64}$"),
    ) -> dict[str, object]:
        try:
            analysis = await run_in_threadpool(
                service.analyze_run_by_key, canonical_run_key
            )
        except RunAnalysisNotAllowed as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not analysis:
            raise HTTPException(status_code=404, detail="Run not found")
        return {"ok": True, "analysis": analysis}

    @router.post(
        "/internal/v1/runs/{source_system}/{environment}/{run_id}/assistant:answer",
        dependencies=[Depends(require_internal)],
    )
    async def answer_run(
        source_system: str,
        environment: str,
        run_id: str,
        request: AssistantQuestion,
    ) -> dict[str, object]:
        try:
            answer = await run_in_threadpool(
                service.answer_run,
                source_system,
                environment,
                run_id,
                request.question,
            )
        except AmbiguousRunReference as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except RunAnalysisNotAllowed as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not answer:
            raise HTTPException(status_code=404, detail="Run not found")
        return {"ok": True, "answer": answer}

    @router.post(
        "/internal/v1/runs/by-key/{canonical_run_key}/assistant:answer",
        dependencies=[Depends(require_internal)],
    )
    async def answer_run_by_key(
        request: AssistantQuestion,
        canonical_run_key: str = Path(pattern=r"^[a-f0-9]{64}$"),
    ) -> dict[str, object]:
        try:
            answer = await run_in_threadpool(
                service.answer_run_by_key, canonical_run_key, request.question
            )
        except RunAnalysisNotAllowed as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not answer:
            raise HTTPException(status_code=404, detail="Run not found")
        return {"ok": True, "answer": answer}

    @router.get("/internal/v1/daily/{summary_date}", dependencies=[Depends(require_internal)])
    async def get_daily(
        summary_date: date,
        source_system: str = Query("", alias="sourceSystem"),
        tenant_id: str = Query("", alias="tenantId"),
        force: bool = Query(False),
    ) -> dict[str, object]:
        summary = await run_in_threadpool(
            service.build_daily_summary,
            summary_date,
            source_system=source_system,
            tenant_id=tenant_id,
            force=force,
        )
        return {"ok": True, "summary": summary}

    @router.get("/internal/v1/stream", dependencies=[Depends(require_internal)])
    async def stream_runs(
        request: Request,
        source_system: str = Query("", alias="sourceSystem"),
        tenant_id: str = Query("", alias="tenantId"),
    ) -> StreamingResponse:
        subscriber = service.hub.subscribe()

        async def iterator():
            try:
                yield "retry: 5000\n\n"
                while not await request.is_disconnected():
                    try:
                        signal = await asyncio.to_thread(subscriber.get, True, 15)
                    except queue.Empty:
                        yield ": keepalive\n\n"
                        continue
                    if source_system and signal.get("sourceSystem") != source_system:
                        continue
                    if tenant_id and signal.get("tenantId") != tenant_id:
                        continue
                    yield f"event: {signal.get('kind', 'message')}\ndata: {json.dumps(signal, ensure_ascii=False)}\n\n"
            finally:
                service.hub.unsubscribe(subscriber)

        return StreamingResponse(
            iterator(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return router
