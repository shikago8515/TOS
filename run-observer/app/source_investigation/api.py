from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError

from ..config import Settings
from ..security import authorization_header, require_token
from .broker import SourceInvestigationBroker, SourceInvestigationError
from .contracts import (
    SourceAgentRegistration,
    SourceInvestigationCompletion,
    SourceInvestigationCreate,
    SourceInvestigationEvidenceFileAccess,
    SourceInvestigationHeartbeat,
    SourceInvestigationQuery,
    SourceInvestigationReview,
)
from .credentials import (
    SourceAgentAuthorization,
    SourceAgentCredentialError,
    authenticate_source_agent,
)


def build_source_investigation_router(
    settings: Settings,
    broker: SourceInvestigationBroker,
    projector: object | None = None,
) -> APIRouter:
    router = APIRouter()

    def require_agent(
        authorization: str | None = Depends(authorization_header),
    ) -> SourceAgentAuthorization:
        if not settings.source_agent_token:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Source investigation channel is disabled",
            )
        try:
            return authenticate_source_agent(
                settings.source_agent_token,
                authorization,
                allow_legacy_local_token=settings.allows_legacy_source_agent_token(),
            )
        except SourceAgentCredentialError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid source agent credential",
                headers={"WWW-Authenticate": "Bearer"},
            ) from exc

    def require_internal(authorization: str | None = Depends(authorization_header)) -> None:
        require_token(settings.internal_token, authorization)

    @router.post("/v1/source-agents/register")
    async def register_agent(
        registration: SourceAgentRegistration,
        request: Request,
        authorization: SourceAgentAuthorization = Depends(require_agent),
    ) -> dict[str, object]:
        _enforce_body_limit(request)
        _require_registration_authorization(authorization, registration)
        if settings.ingest_source_system and any(
            item.sourceSystem != settings.ingest_source_system for item in registration.bindings
        ):
            raise HTTPException(status_code=403, detail="Agent binding is not allowed for this source system")
        return await run_in_threadpool(broker.register, registration)

    @router.get("/v1/source-investigations/poll")
    async def poll_source_investigations(
        agent_id: str = Query(..., alias="agentId", min_length=1, max_length=128),
        wait_seconds: float = Query(20, alias="waitSeconds", ge=0, le=25),
        authorization: SourceAgentAuthorization = Depends(require_agent),
    ) -> dict[str, object]:
        _require_agent_id_authorization(authorization, agent_id)
        try:
            return await run_in_threadpool(broker.poll, agent_id, wait_seconds)
        except SourceInvestigationError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post(
        "/v1/source-investigations/{job_id}/heartbeat",
    )
    async def heartbeat_source_investigation(
        job_id: str,
        heartbeat: SourceInvestigationHeartbeat,
        request: Request,
        authorization: SourceAgentAuthorization = Depends(require_agent),
    ) -> dict[str, object]:
        _enforce_body_limit(request)
        _require_agent_id_authorization(authorization, heartbeat.agentId)
        try:
            return await run_in_threadpool(broker.heartbeat, job_id, heartbeat)
        except SourceInvestigationError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post(
        "/v1/source-investigations/{job_id}/complete",
    )
    async def complete_source_investigation(
        job_id: str,
        completion: SourceInvestigationCompletion,
        request: Request,
        authorization: SourceAgentAuthorization = Depends(require_agent),
    ) -> dict[str, object]:
        _enforce_body_limit(request)
        _require_agent_id_authorization(authorization, completion.agentId)
        try:
            return await run_in_threadpool(broker.complete, job_id, completion)
        except SourceInvestigationError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post(
        "/v1/source-investigations/{job_id}/evidence-files/{file_id}:authorize",
    )
    async def authorize_source_investigation_evidence_file(
        job_id: str,
        file_id: str,
        access: SourceInvestigationEvidenceFileAccess,
        request: Request,
        authorization: SourceAgentAuthorization = Depends(require_agent),
    ) -> dict[str, object]:
        _enforce_body_limit(request, maximum_bytes=16_384)
        _require_agent_id_authorization(authorization, access.agentId)
        try:
            return await run_in_threadpool(
                broker.authorize_evidence_file,
                job_id,
                access.agentId,
                access.leaseId,
                file_id,
            )
        except SourceInvestigationError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post(
        "/internal/v1/source-investigations",
        dependencies=[Depends(require_internal)],
    )
    async def create_source_investigation(
        payload: SourceInvestigationCreate,
        request: Request,
    ) -> dict[str, object]:
        _enforce_body_limit(request)
        return await run_in_threadpool(broker.create, payload)

    @router.post(
        "/internal/v1/source-investigations:project-run",
        dependencies=[Depends(require_internal)],
    )
    async def project_source_investigation_for_run(
        canonical_run_key: str = Query(
            ..., alias="canonicalRunKey", pattern=r"^[a-f0-9]{64}$"
        ),
        analysis_id: str = Query("", alias="analysisId", max_length=128),
    ) -> dict[str, object]:
        if projector is None or not hasattr(projector, "create_for_run"):
            raise HTTPException(status_code=503, detail="Source investigation projector is unavailable")
        result = await run_in_threadpool(
            projector.create_for_run, canonical_run_key, analysis_id
        )
        if not result:
            raise HTTPException(status_code=404, detail="Run analysis not found")
        return result

    @router.post(
        "/internal/v1/source-investigations:project-incident",
        dependencies=[Depends(require_internal)],
    )
    async def project_source_investigation_for_incident(
        source_system: str = Query(..., alias="sourceSystem", min_length=1, max_length=64),
        environment: str = Query(..., min_length=1, max_length=64),
        scope_kind: str = Query(..., alias="scopeKind", pattern=r"^(tenant|owner|instance)$"),
        scope_id: str = Query(..., alias="scopeId", min_length=1, max_length=128),
        fingerprint: str = Query(..., pattern=r"^[a-f0-9]{64}$"),
        analysis_id: str = Query("", alias="analysisId", max_length=128),
    ) -> dict[str, object]:
        if projector is None or not hasattr(projector, "create_for_incident"):
            raise HTTPException(status_code=503, detail="Source investigation projector is unavailable")
        result = await run_in_threadpool(
            projector.create_for_incident,
            source_system,
            environment,
            scope_kind,
            scope_id,
            fingerprint,
            analysis_id,
        )
        if not result:
            raise HTTPException(status_code=404, detail="Incident analysis not found")
        return result

    @router.get(
        "/internal/v1/source-investigations",
        dependencies=[Depends(require_internal)],
    )
    async def list_source_investigations(
        page: int = Query(1, ge=1),
        page_size: int = Query(20, alias="pageSize", ge=1, le=100),
        source_system: str = Query("", alias="sourceSystem", max_length=64),
        environment: str = Query("", max_length=64),
        scope_kind: str = Query("", alias="scopeKind", max_length=16),
        scope_id: str = Query("", alias="scopeId", max_length=128),
        module: str = Query("", max_length=128),
        job_status: str = Query("", alias="status", max_length=32),
        review_status: str = Query("", alias="reviewStatus", max_length=32),
        subject_kind: str = Query("", alias="subjectKind", max_length=16),
        run_id: str = Query("", alias="runId", max_length=128),
        canonical_run_key: str = Query(
            "", alias="canonicalRunKey", pattern=r"^$|^[a-f0-9]{64}$"
        ),
        fingerprint: str = Query("", max_length=256),
        date_from: datetime | None = Query(None, alias="dateFrom"),
        date_to: datetime | None = Query(None, alias="dateTo"),
    ) -> dict[str, object]:
        try:
            query = SourceInvestigationQuery(
                page=page, pageSize=page_size, sourceSystem=source_system,
                environment=environment, scopeKind=scope_kind, scopeId=scope_id,
                module=module, status=job_status, subjectKind=subject_kind,
                reviewStatus=review_status,
                runId=run_id, canonicalRunKey=canonical_run_key,
                fingerprint=fingerprint, dateFrom=date_from, dateTo=date_to,
            )
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail="Invalid source investigation query") from exc
        return await run_in_threadpool(broker.list, query)

    @router.get(
        "/internal/v1/source-investigations/{job_id}",
        dependencies=[Depends(require_internal)],
    )
    async def get_source_investigation(job_id: str) -> dict[str, object]:
        detail = await run_in_threadpool(broker.get, job_id)
        if not detail:
            raise HTTPException(status_code=404, detail="Source investigation not found")
        return detail

    @router.post(
        "/internal/v1/source-investigations/{job_id}/cancel",
        dependencies=[Depends(require_internal)],
    )
    async def cancel_source_investigation(job_id: str) -> dict[str, object]:
        try:
            result = await run_in_threadpool(broker.cancel, job_id)
        except SourceInvestigationError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not result:
            raise HTTPException(status_code=404, detail="Source investigation not found")
        return result

    @router.post(
        "/internal/v1/source-investigations/{job_id}/retry",
        dependencies=[Depends(require_internal)],
    )
    async def retry_source_investigation(job_id: str) -> dict[str, object]:
        try:
            result = await run_in_threadpool(broker.retry, job_id)
        except SourceInvestigationError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not result:
            raise HTTPException(status_code=404, detail="Source investigation not found")
        return result

    @router.post(
        "/internal/v1/source-investigations/{job_id}/review",
        dependencies=[Depends(require_internal)],
    )
    async def review_source_investigation(
        job_id: str, review: SourceInvestigationReview, request: Request
    ) -> dict[str, object]:
        _enforce_body_limit(request, maximum_bytes=16_384)
        try:
            result = await run_in_threadpool(broker.review, job_id, review)
        except SourceInvestigationError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not result:
            raise HTTPException(status_code=404, detail="Source investigation not found")
        return result

    return router


def _enforce_body_limit(request: Request, maximum_bytes: int = 262_144) -> None:
    raw = request.headers.get("content-length") or "0"
    try:
        content_length = int(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid Content-Length") from exc
    if content_length > maximum_bytes:
        raise HTTPException(status_code=413, detail="Source investigation request is too large")


def _require_registration_authorization(
    authorization: SourceAgentAuthorization,
    registration: SourceAgentRegistration,
) -> None:
    try:
        authorization.require_registration(registration)
    except SourceAgentCredentialError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Source agent credential does not authorize this registration",
        ) from exc


def _require_agent_id_authorization(
    authorization: SourceAgentAuthorization,
    agent_id: str,
) -> None:
    try:
        authorization.require_agent_id(agent_id)
    except SourceAgentCredentialError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Source agent credential does not authorize this agent",
        ) from exc
