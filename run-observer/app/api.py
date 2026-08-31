from __future__ import annotations

import asyncio
import hashlib
import json
import queue
import re
from datetime import date, datetime, timezone
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .config import Settings
from .contracts import (
    AssistantQuestion,
    BusinessFollowUpUpdate,
    DiagnosticBundle,
    EventBatch,
    RunQuery,
)
from .evidence_broker import EvidenceBroker, EvidenceBrokerError
from .durable_evidence import (
    DurableEvidenceBroker,
    is_log_file_export_source_id,
    validated_log_file_export_filename,
)
from .evidence_contracts import (
    EVIDENCE_RESPONSE_MAX_BYTES,
    LOG_FILE_ATTACHMENT_MAX_BYTES,
    EvidenceResponseEnvelope,
    HelperRegistration,
)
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
from .global_monitor import GlobalMonitorPermissionError, GlobalMonitorService
from .monitor_conversations import (
    MonitorConversationArchived,
    MonitorConversationEvidencePermissionDenied,
    MonitorConversationNotFound,
    MonitorConversationService,
)
from .monitor_turn_stream import (
    MonitorTurnRunNotFound,
    MonitorTurnRunQueueFull,
    MonitorTurnRunService,
    encode_sse_event,
    parse_last_event_id,
)


_ERROR_LOG_EXPORT_MAX_BYTES = 2 * 1024 * 1024
_AUTOMATION_ERROR_SOURCE = re.compile(
    r"^automation\.([A-Za-z0-9][A-Za-z0-9._-]{0,95})$"
)


class ErrorLogExportAuthorizeRequest(BaseModel):
    """Trusted control-plane scope for one bounded diagnostics export."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    tenant_id: str = Field(alias="tenantId", min_length=1, max_length=128)
    requester_user_id: str = Field(alias="requesterUserId", min_length=1, max_length=128)
    requester_name: str = Field(default="", alias="requesterName", max_length=128)
    subject_user_id: str = Field(alias="subjectUserId", min_length=1, max_length=128)


class LogFileExportAuthorizeRequest(ErrorLogExportAuthorizeRequest):
    """Trusted control-plane scope for one fixed-source complete log file."""


def _error_log_export_http_error(exc: EvidenceBrokerError) -> HTTPException:
    reason = str(exc)
    if reason in {
        "evidence_export_request_id_invalid",
        "evidence_export_tenant_id_invalid",
        "evidence_export_requester_user_id_invalid",
        "evidence_export_requester_name_invalid",
        "evidence_export_subject_user_id_invalid",
    }:
        return HTTPException(status_code=400, detail="Invalid error log export request")
    if reason in {
        "evidence_export_scope_mismatch",
        "evidence_export_source_denied",
        "evidence_export_levels_denied",
        "evidence_export_binding_denied",
    }:
        return HTTPException(status_code=403, detail="Error log export is not allowed")
    if reason == "evidence_export_not_found":
        return HTTPException(status_code=404, detail="Error log evidence not found")
    if reason == "evidence_export_expired":
        return HTTPException(status_code=410, detail="Error log evidence has expired")
    if reason == "evidence_export_not_fulfilled":
        return HTTPException(status_code=409, detail="Error log evidence is not ready")
    if reason in {
        "evidence_export_integrity_mismatch",
        "evidence_export_response_invalid",
    }:
        return HTTPException(status_code=409, detail="Error log evidence is invalid")
    return HTTPException(status_code=409, detail="Error log export could not be authorized")


def _format_error_log_export(
    request_id: str,
    subject_user_id: str,
    exported: dict[str, object],
) -> dict[str, object]:
    """Build the only downloadable representation; never accept a source or path."""

    source = exported.get("source")
    lines = exported.get("lines")
    source_id = source.get("sourceId") if isinstance(source, dict) else None
    source_component = source.get("component") if isinstance(source, dict) else None
    source_kind = source.get("kind") if isinstance(source, dict) else None
    automation_source = (
        _AUTOMATION_ERROR_SOURCE.fullmatch(source_id)
        if isinstance(source_id, str)
        else None
    )
    source_allowed = (
        source_id == "electron.diagnostics"
        and source_component == "electron-main"
        and source_kind == "jsonl"
    ) or (
        automation_source is not None
        and source_id != "automation.launcher"
        and source_component == automation_source.group(1)
        and source_kind == "text"
    )
    if (
        exported.get("requestId") != request_id
        or exported.get("subjectUserId") != subject_user_id
        or not isinstance(source, dict)
        or not source_allowed
        or not isinstance(lines, list)
        or exported.get("lineCount") != len(lines)
    ):
        raise EvidenceBrokerError("evidence_export_response_invalid")

    responded_at = exported.get("respondedAt")
    expires_at = exported.get("responseExpiresAt")
    response_sha256 = exported.get("responseSha256")
    if not all(isinstance(value, str) and value for value in (responded_at, expires_at, response_sha256)):
        raise EvidenceBrokerError("evidence_export_response_invalid")

    audit_header = [
        "# TOS ERROR EVIDENCE EXPORT v1",
        f"# requestId: {request_id}",
        f"# subjectUserId: {subject_user_id}",
        f"# sourceId: {source_id}",
        "# errorOnly: true",
        f"# respondedAt: {responded_at}",
        f"# expiresAt: {expires_at}",
        f"# responseSha256: {response_sha256}",
        f"# lineCount: {len(lines)}",
        "",
    ]
    content_lines = list(audit_header)
    for item in lines:
        if not isinstance(item, dict):
            raise EvidenceBrokerError("evidence_export_response_invalid")
        line_number = item.get("lineNumber")
        message = item.get("message")
        if (
            not isinstance(line_number, int)
            or isinstance(line_number, bool)
            or line_number < 1
            or item.get("level") != "error"
            or item.get("sourceId") != source_id
            or not isinstance(message, str)
            or len(message) > 16_384
            or any(character in message for character in "\r\n\0")
        ):
            raise EvidenceBrokerError("evidence_export_response_invalid")
        content_lines.append(f"[line {line_number}] ERROR {message}")

    content = "\n".join(content_lines) + "\n"
    encoded = content.encode("utf-8")
    if len(encoded) > _ERROR_LOG_EXPORT_MAX_BYTES:
        raise EvidenceBrokerError("evidence_export_response_invalid")
    return {
        "filename": f"tos-error-evidence-{request_id[:8]}.log",
        "content": content,
        "contentType": "text/plain; charset=utf-8",
        "lineCount": len(lines),
        "sha256": hashlib.sha256(encoded).hexdigest(),
        "expiresAt": expires_at,
        "sourceId": source_id,
        "errorOnly": True,
    }


def _log_file_export_http_error(exc: EvidenceBrokerError) -> HTTPException:
    reason = str(exc)
    if reason in {
        "evidence_export_request_id_invalid",
        "evidence_export_tenant_id_invalid",
        "evidence_export_requester_user_id_invalid",
        "evidence_export_requester_name_invalid",
        "evidence_export_subject_user_id_invalid",
    }:
        return HTTPException(status_code=400, detail="Invalid log file export request")
    if reason in {
        "log_file_export_scope_mismatch",
        "log_file_export_source_denied",
        "log_file_export_levels_denied",
        "log_file_export_binding_denied",
        "log_file_export_attachment_denied",
    }:
        return HTTPException(status_code=403, detail="Log file export is not allowed")
    if reason == "log_file_export_not_found":
        return HTTPException(status_code=404, detail="Log file evidence not found")
    if reason == "log_file_export_expired":
        return HTTPException(status_code=410, detail="Log file evidence has expired")
    if reason == "log_file_export_not_fulfilled":
        return HTTPException(status_code=409, detail="Log file evidence is not ready")
    if reason in {
        "log_file_export_integrity_mismatch",
        "log_file_export_response_invalid",
        "log_file_export_attachment_missing",
    }:
        return HTTPException(status_code=409, detail="Log file evidence is invalid")
    return HTTPException(status_code=409, detail="Log file export could not be authorized")


def _format_log_file_export(
    request_id: str,
    subject_user_id: str,
    exported: dict[str, object],
) -> dict[str, object]:
    """Revalidate a complete attachment and expose no filesystem information."""

    source = exported.get("source")
    source_id = source.get("sourceId") if isinstance(source, dict) else None
    expected_component = (
        "automation-launcher"
        if source_id == "automation.launcher"
        else str(source_id or "").removeprefix("automation.")
    )
    content = exported.get("content")
    if (
        exported.get("requestId") != request_id
        or exported.get("subjectUserId") != subject_user_id
        or not is_log_file_export_source_id(source_id)
        or not isinstance(source, dict)
        or source.get("kind") != "text"
        or source.get("component") != expected_component
        or not isinstance(content, str)
        or exported.get("contentType") != "text/plain; charset=utf-8"
        or exported.get("redacted") is not True
    ):
        raise EvidenceBrokerError("log_file_export_response_invalid")
    encoded = content.encode("utf-8")
    size_bytes = exported.get("sizeBytes")
    line_count = exported.get("lineCount")
    sha256 = exported.get("sha256")
    expected_filename = validated_log_file_export_filename(
        exported.get("filename"),
        source_id=str(source_id),
        request_id=request_id,
        allow_legacy=True,
    )
    if (
        not isinstance(size_bytes, int)
        or isinstance(size_bytes, bool)
        or size_bytes != len(encoded)
        or size_bytes > LOG_FILE_ATTACHMENT_MAX_BYTES
        or not isinstance(line_count, int)
        or isinstance(line_count, bool)
        or line_count < 0
        or sha256 != hashlib.sha256(encoded).hexdigest()
        or exported.get("filename") != expected_filename
    ):
        raise EvidenceBrokerError("log_file_export_response_invalid")
    expires_at = exported.get("responseExpiresAt")
    if not isinstance(expires_at, str) or not expires_at:
        raise EvidenceBrokerError("log_file_export_response_invalid")
    return {
        "requestId": request_id,
        "sourceId": source_id,
        "filename": expected_filename,
        "content": content,
        "contentType": "text/plain; charset=utf-8",
        "lineCount": line_count,
        "sizeBytes": size_bytes,
        "sha256": sha256,
        "truncated": exported.get("truncated") is True,
        "redacted": True,
        "expiresAt": expires_at,
    }


def build_router(
    settings: Settings,
    service: ObserverService,
    evidence_broker: EvidenceBroker | DurableEvidenceBroker,
    model_config_service: ModelConfigService,
    global_monitor_service: GlobalMonitorService,
    monitor_conversation_service: MonitorConversationService,
    monitor_turn_run_service: MonitorTurnRunService,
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
            trusted_batch = await run_in_threadpool(
                _bind_registered_event_devices,
                batch,
                evidence_broker,
            )
            return await run_in_threadpool(service.ingest_batch, trusted_batch)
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
        device_id: str = Query("", alias="deviceId", max_length=128),
        tenant_id: str = Query("", alias="tenantId", max_length=128),
        owner_user_id: str = Query("", alias="ownerUserId", max_length=128),
        workspace_id: str = Query("", alias="workspaceId", max_length=128),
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
                device_id=device_id,
                workspace_id=workspace_id,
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
        has_attachment = bool(
            envelope.response.evidence
            and envelope.response.evidence.attachment is not None
        )
        maximum_body_bytes = (
            EVIDENCE_RESPONSE_MAX_BYTES
            if has_attachment
            else settings.incident_evidence_fragment_bytes + 262_144
        )
        if content_length and content_length > maximum_body_bytes:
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
        environment: str = Query(""),
        module_id: str = Query("", alias="moduleId"),
        outcome_category: str = Query("", alias="outcomeCategory"),
        business_status: str = Query("", alias="businessStatus"),
        keyword: str = Query(""),
        tenant_id: str = Query("", alias="tenantId"),
        owner_user_id: str = Query("", alias="ownerUserId", max_length=128),
        owner_name: str = Query("", alias="ownerName", max_length=128),
        instance_id: str = Query("", alias="instanceId", max_length=128),
        device_id: str = Query("", alias="deviceId", max_length=128),
        workspace_id: str = Query("", alias="workspaceId", max_length=128),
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
            environment=environment,
            moduleId=module_id,
            outcomeCategory=outcome_category,
            businessStatus=business_status,
            keyword=keyword,
            tenantId=tenant_id,
            ownerUserId=owner_user_id,
            ownerName=owner_name,
            instanceId=instance_id,
            deviceId=device_id,
            workspaceId=workspace_id,
            canonicalRunKey=canonical_run_key,
            scopeKind=scope_kind,
            scopeId=scope_id,
            dateFrom=date_from,
            dateTo=date_to,
        )
        return await run_in_threadpool(service.list_runs, query)

    @router.get(
        "/internal/v1/monitor/users:resolve",
        dependencies=[Depends(require_internal)],
    )
    async def resolve_monitor_user(
        tenant_id: str = Query(..., alias="tenantId", min_length=1, max_length=128),
        query: str = Query(..., min_length=1, max_length=128),
        limit: int = Query(20, ge=1, le=50),
    ) -> dict[str, object]:
        return await run_in_threadpool(
            global_monitor_service.resolve_user,
            tenant_id=tenant_id,
            query=query,
            limit=limit,
        )

    @router.post(
        "/internal/v1/monitor/assistant:answer",
        dependencies=[Depends(require_internal)],
    )
    async def answer_global_monitor(payload: dict[str, object]) -> dict[str, object]:
        try:
            return await run_in_threadpool(
                global_monitor_service.answer_question,
                tenant_id=str(payload.get("tenantId") or ""),
                requester_user_id=str(payload.get("requesterUserId") or ""),
                requester_name=str(payload.get("requesterName") or ""),
                question=str(payload.get("question") or ""),
                user_id=str(payload.get("userId") or ""),
                device_id=str(payload.get("deviceId") or ""),
                workspace_id=str(payload.get("workspaceId") or ""),
                date_from=_optional_datetime(payload.get("dateFrom")),
                date_to=_optional_datetime(payload.get("dateTo")),
            )
        except GlobalMonitorPermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get(
        "/internal/v1/monitor/analysis",
        dependencies=[Depends(require_internal)],
    )
    async def analyze_monitor_scope(
        tenant_id: str = Query(..., alias="tenantId", min_length=1, max_length=128),
        subject_user_id: str = Query("", alias="subjectUserId", max_length=128),
        device_id: str = Query("", alias="deviceId", max_length=128),
        workspace_id: str = Query("", alias="workspaceId", max_length=128),
        date_from: datetime | None = Query(None, alias="dateFrom"),
        date_to: datetime | None = Query(None, alias="dateTo"),
    ) -> dict[str, object]:
        try:
            return await run_in_threadpool(
                global_monitor_service.aggregate_scope_failures,
                tenant_id=tenant_id,
                user_id=subject_user_id,
                device_id=device_id,
                workspace_id=workspace_id,
                date_from=date_from,
                date_to=date_to,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get(
        "/internal/v1/monitor/conversations",
        dependencies=[Depends(require_internal)],
    )
    async def list_monitor_conversations(
        tenant_id: str = Query(..., alias="tenantId", min_length=1, max_length=128),
        requester_user_id: str = Query(
            ..., alias="requesterUserId", min_length=1, max_length=128
        ),
        subject_user_id: str = Query("", alias="subjectUserId", max_length=128),
        include_archived: bool = Query(False, alias="includeArchived"),
        page: int = Query(1, ge=1),
        page_size: int = Query(50, ge=1, le=100, alias="pageSize"),
    ) -> dict[str, object]:
        return await run_in_threadpool(
            monitor_conversation_service.list,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
            subject_user_id=subject_user_id or None,
            include_archived=include_archived,
            page=page,
            page_size=page_size,
        )

    @router.post(
        "/internal/v1/monitor/conversations",
        dependencies=[Depends(require_internal)],
    )
    async def create_monitor_conversation(
        payload: dict[str, object],
    ) -> dict[str, object]:
        try:
            return await run_in_threadpool(
                monitor_conversation_service.create,
                tenant_id=str(payload.get("tenantId") or ""),
                requester_user_id=str(payload.get("requesterUserId") or ""),
                requester_name=str(payload.get("requesterName") or ""),
                subject_user_id=str(payload.get("subjectUserId") or "") or None,
                title=str(payload.get("title") or ""),
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post(
        "/internal/v1/monitor/conversations/{conversation_id}:archive",
        dependencies=[Depends(require_internal)],
    )
    async def archive_monitor_conversation(
        payload: dict[str, object],
        conversation_id: UUID,
    ) -> dict[str, object]:
        try:
            return await run_in_threadpool(
                monitor_conversation_service.archive,
                str(conversation_id),
                tenant_id=str(payload.get("tenantId") or ""),
                requester_user_id=str(payload.get("requesterUserId") or ""),
            )
        except MonitorConversationNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get(
        "/internal/v1/monitor/conversations/{conversation_id}/turns",
        dependencies=[Depends(require_internal)],
    )
    async def list_monitor_conversation_turns(
        conversation_id: UUID,
        tenant_id: str = Query(..., alias="tenantId", min_length=1, max_length=128),
        requester_user_id: str = Query(
            ..., alias="requesterUserId", min_length=1, max_length=128
        ),
        page: int = Query(1, ge=1),
        page_size: int = Query(100, ge=1, le=200, alias="pageSize"),
    ) -> dict[str, object]:
        try:
            return await run_in_threadpool(
                monitor_conversation_service.turns,
                str(conversation_id),
                tenant_id=tenant_id,
                requester_user_id=requester_user_id,
                page=page,
                page_size=page_size,
            )
        except MonitorConversationNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @router.post(
        "/internal/v1/monitor/conversations/{conversation_id}/turns:ask",
        dependencies=[Depends(require_internal)],
    )
    async def ask_monitor_conversation(
        payload: dict[str, object],
        conversation_id: UUID,
    ) -> dict[str, object]:
        try:
            return await run_in_threadpool(
                monitor_conversation_service.ask,
                str(conversation_id),
                tenant_id=str(payload.get("tenantId") or ""),
                requester_user_id=str(payload.get("requesterUserId") or ""),
                requester_name=str(payload.get("requesterName") or ""),
                question=str(payload.get("question") or ""),
                device_id=str(payload.get("deviceId") or ""),
                workspace_id=str(payload.get("workspaceId") or ""),
                date_from=_optional_datetime(payload.get("dateFrom")),
                date_to=_optional_datetime(payload.get("dateTo")),
                allow_evidence=payload.get("allowEvidence") is True,
            )
        except MonitorConversationEvidencePermissionDenied as exc:
            raise HTTPException(
                status_code=403,
                detail="当前账号无权请求用户本机日志证据。",
            ) from exc
        except MonitorConversationNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except MonitorConversationArchived as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post(
        "/internal/v1/monitor/conversations/{conversation_id}/turn-runs",
        dependencies=[Depends(require_internal)],
        status_code=status.HTTP_202_ACCEPTED,
    )
    async def start_monitor_conversation_turn_run(
        payload: dict[str, object],
        conversation_id: UUID,
    ) -> dict[str, object]:
        """Queue one durable turn; completion is delivered through the SSE ledger."""

        try:
            return await run_in_threadpool(
                monitor_turn_run_service.start,
                str(conversation_id),
                tenant_id=str(payload.get("tenantId") or ""),
                requester_user_id=str(payload.get("requesterUserId") or ""),
                requester_name=str(payload.get("requesterName") or ""),
                question=str(payload.get("question") or ""),
                device_id=str(payload.get("deviceId") or ""),
                workspace_id=str(payload.get("workspaceId") or ""),
                date_from=_optional_datetime(payload.get("dateFrom")),
                date_to=_optional_datetime(payload.get("dateTo")),
                allow_evidence=payload.get("allowEvidence") is True,
            )
        except MonitorTurnRunQueueFull as exc:
            raise HTTPException(status_code=429, detail=str(exc)) from exc
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get(
        "/internal/v1/monitor/conversations/{conversation_id}/turn-runs/{turn_run_id}/events",
        dependencies=[Depends(require_internal)],
        response_class=StreamingResponse,
    )
    async def stream_monitor_conversation_turn_run(
        request: Request,
        conversation_id: UUID,
        turn_run_id: UUID,
        tenant_id: str = Query(..., alias="tenantId", min_length=1, max_length=128),
        requester_user_id: str = Query(
            ..., alias="requesterUserId", min_length=1, max_length=128
        ),
        after_seq: int = Query(0, alias="afterSeq", ge=0),
        heartbeat_seconds: float = Query(
            5.0, alias="heartbeatSeconds", ge=1.0, le=30.0
        ),
    ) -> StreamingResponse:
        conversation = str(conversation_id)
        turn_run = str(turn_run_id)
        replay_after = max(
            after_seq,
            parse_last_event_id(
                request.headers.get("last-event-id"), turn_run_id=turn_run
            ),
        )
        try:
            initial = await run_in_threadpool(
                monitor_turn_run_service.snapshot,
                conversation,
                turn_run,
                tenant_id=tenant_id,
                requester_user_id=requester_user_id,
                after_seq=replay_after,
            )
        except MonitorTurnRunNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        async def event_stream():
            nonlocal replay_after
            snapshot = initial
            loop = asyncio.get_running_loop()
            last_heartbeat = loop.time()
            while True:
                for event in list(snapshot.get("events") or []):
                    replay_after = max(replay_after, int(event.get("seq") or 0))
                    yield encode_sse_event(event)
                if snapshot.get("terminal") is True:
                    return
                if await request.is_disconnected():
                    return
                now = loop.time()
                if now - last_heartbeat >= heartbeat_seconds:
                    yield f": heartbeat {datetime.now(timezone.utc).isoformat()}\n\n"
                    last_heartbeat = now
                await asyncio.sleep(0.25)
                try:
                    snapshot = await run_in_threadpool(
                        monitor_turn_run_service.snapshot,
                        conversation,
                        turn_run,
                        tenant_id=tenant_id,
                        requester_user_id=requester_user_id,
                        after_seq=replay_after,
                    )
                except MonitorTurnRunNotFound:
                    # Ownership was validated before streaming. If the durable
                    # row disappears unexpectedly, end rather than leak a new
                    # error document into the event stream.
                    return

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @router.get(
        "/internal/v1/monitor/runs",
        dependencies=[Depends(require_internal)],
    )
    async def list_monitor_user_runs(
        tenant_id: str = Query(..., alias="tenantId", min_length=1, max_length=128),
        user_id: str = Query(..., alias="userId", min_length=1, max_length=128),
        page: int = Query(1, ge=1),
        page_size: int = Query(20, ge=1, le=100, alias="pageSize"),
        device_id: str = Query("", alias="deviceId", max_length=128),
        workspace_id: str = Query("", alias="workspaceId", max_length=128),
        module_id: str = Query("", alias="moduleId", max_length=128),
        status_filter: str = Query("", alias="status", max_length=128),
        date_from: datetime | None = Query(None, alias="dateFrom"),
        date_to: datetime | None = Query(None, alias="dateTo"),
    ) -> dict[str, object]:
        return await run_in_threadpool(
            global_monitor_service.list_user_runs,
            tenant_id=tenant_id,
            user_id=user_id,
            page=page,
            page_size=page_size,
            device_id=device_id,
            workspace_id=workspace_id,
            module_id=module_id,
            status=status_filter,
            date_from=date_from,
            date_to=date_to,
        )

    @router.get(
        "/internal/v1/monitor/failures",
        dependencies=[Depends(require_internal)],
    )
    async def aggregate_monitor_user_failures(
        tenant_id: str = Query(..., alias="tenantId", min_length=1, max_length=128),
        user_id: str = Query(..., alias="userId", min_length=1, max_length=128),
        device_id: str = Query("", alias="deviceId", max_length=128),
        workspace_id: str = Query("", alias="workspaceId", max_length=128),
        date_from: datetime | None = Query(None, alias="dateFrom"),
        date_to: datetime | None = Query(None, alias="dateTo"),
    ) -> dict[str, object]:
        return await run_in_threadpool(
            global_monitor_service.aggregate_user_failures,
            tenant_id=tenant_id,
            user_id=user_id,
            device_id=device_id,
            workspace_id=workspace_id,
            date_from=date_from,
            date_to=date_to,
        )

    @router.get(
        "/internal/v1/monitor/runs/{canonical_run_key}",
        dependencies=[Depends(require_internal)],
    )
    async def get_monitor_run_detail(
        canonical_run_key: str = Path(pattern=r"^[a-f0-9]{64}$"),
        tenant_id: str = Query(..., alias="tenantId", min_length=1, max_length=128),
        user_id: str = Query("", alias="userId", max_length=128),
    ) -> dict[str, object]:
        try:
            detail = await run_in_threadpool(
                global_monitor_service.get_run_detail,
                tenant_id=tenant_id,
                canonical_run_key=canonical_run_key,
                user_id=user_id,
            )
        except GlobalMonitorPermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        if not detail:
            raise HTTPException(status_code=404, detail="Run not found")
        return detail

    @router.post(
        "/internal/v1/monitor/evidence-requests",
        dependencies=[Depends(require_internal)],
    )
    async def request_monitor_run_evidence(payload: dict[str, object]) -> dict[str, object]:
        try:
            return await run_in_threadpool(
                global_monitor_service.request_run_evidence,
                tenant_id=str(payload.get("tenantId") or ""),
                canonical_run_key=str(payload.get("canonicalRunKey") or ""),
                requester_user_id=str(payload.get("requesterUserId") or ""),
                requester_name=str(payload.get("requesterName") or ""),
                purpose=str(payload.get("purpose") or ""),
                component=str(payload.get("component") or ""),
                subject_user_id=str(payload.get("userId") or ""),
                query=str(payload.get("query") or ""),
                max_lines=int(payload.get("maxLines") or 500),
                max_bytes=int(payload.get("maxBytes") or 262_144),
            )
        except GlobalMonitorPermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except EvidenceBrokerError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post(
        "/internal/v1/monitor/evidence-requests/{request_id}:authorize-error-log-export",
        dependencies=[Depends(require_internal)],
    )
    async def authorize_monitor_error_log_export(
        request_id: str,
        payload: dict[str, object],
    ) -> dict[str, object]:
        try:
            scope = ErrorLogExportAuthorizeRequest.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=400,
                detail="Invalid error log export request",
            ) from exc

        authorize = getattr(evidence_broker, "authorize_error_log_export", None)
        if not callable(authorize):
            raise HTTPException(status_code=503, detail="Error log export unavailable")
        try:
            exported = await run_in_threadpool(
                authorize,
                request_id,
                tenant_id=scope.tenant_id,
                requester_user_id=scope.requester_user_id,
                requester_name=scope.requester_name,
                subject_user_id=scope.subject_user_id,
            )
            if not isinstance(exported, dict):
                raise EvidenceBrokerError("evidence_export_response_invalid")
            formatted = _format_error_log_export(
                request_id,
                scope.subject_user_id,
                exported,
            )
        except EvidenceBrokerError as exc:
            raise _error_log_export_http_error(exc) from exc
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503,
                detail="Error log export unavailable",
            ) from exc
        return {"ok": True, "export": formatted}

    @router.post(
        "/internal/v1/monitor/evidence-requests/{request_id}:authorize-log-file-export",
        dependencies=[Depends(require_internal)],
    )
    async def authorize_monitor_log_file_export(
        request_id: str,
        payload: dict[str, object],
    ) -> dict[str, object]:
        try:
            scope = LogFileExportAuthorizeRequest.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=400,
                detail="Invalid log file export request",
            ) from exc

        authorize = getattr(evidence_broker, "authorize_log_file_export", None)
        if not callable(authorize):
            raise HTTPException(status_code=503, detail="Log file export unavailable")
        try:
            exported = await run_in_threadpool(
                authorize,
                request_id,
                tenant_id=scope.tenant_id,
                requester_user_id=scope.requester_user_id,
                requester_name=scope.requester_name,
                subject_user_id=scope.subject_user_id,
            )
            if not isinstance(exported, dict):
                raise EvidenceBrokerError("log_file_export_response_invalid")
            formatted = _format_log_file_export(
                request_id,
                scope.subject_user_id,
                exported,
            )
        except EvidenceBrokerError as exc:
            raise _log_file_export_http_error(exc) from exc
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=503,
                detail="Log file export unavailable",
            ) from exc
        return {"ok": True, "export": formatted}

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


def _optional_datetime(value: object) -> datetime | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("date range must include a timezone")
    return parsed


def _bind_registered_event_devices(
    batch: EventBatch,
    evidence_broker: EvidenceBroker | DurableEvidenceBroker,
) -> EventBatch:
    """Replace portal device hints with the authenticated Helper registration value.

    The ingest token authenticates the TOS bridge, while tenant/owner scope comes
    from the signed-in portal session. A browser-provided device ID is therefore
    only a hint: an exact active Helper tuple must confirm it. Missing, expired,
    ambiguous, or cross-owner registrations produce an empty device ID and do not
    prevent the original Web run from being recorded.
    """

    resolved_by_tuple: dict[tuple[str, str, str, str, str, str], str] = {}
    trusted_events = []
    for event in batch.events:
        key = (
            event.source.system,
            event.source.environment,
            event.source.instance_id,
            event.scope.tenant_id,
            event.scope.owner_user_id,
            event.scope.device_id,
        )
        if key not in resolved_by_tuple:
            resolved_by_tuple[key] = evidence_broker.resolve_registered_device(
                source_system=event.source.system,
                environment=event.source.environment,
                instance_id=event.source.instance_id,
                tenant_id=event.scope.tenant_id,
                owner_user_id=event.scope.owner_user_id,
                requested_device_id=event.scope.device_id,
            )
        resolved = resolved_by_tuple[key]
        trusted_scope = event.scope.model_copy(update={"device_id": resolved})
        trusted_events.append(event.model_copy(update={"scope": trusted_scope}))
    return batch.model_copy(update={"events": trusted_events})
