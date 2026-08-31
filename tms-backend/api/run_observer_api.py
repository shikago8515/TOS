from __future__ import annotations

import hashlib
import os
import re
from datetime import date, datetime, timezone
from typing import Any, Literal
from urllib.parse import quote
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Path as ApiPath, Query, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from modules.run_observer_bridge.artifact_evidence import (
    load_artifact_analysis_preview,
    trusted_artifact_payload,
)
from modules.run_observer_bridge.helper_evidence_bridge import (
    EvidenceResponseRequest,
    HelperEvidenceBridge,
    HelperRegistrationRequest,
)
from modules.run_observer_bridge.incident_codec import (
    IncidentIdError,
    IncidentKey,
    decode_incident_id,
    encode_incident_id,
)
from modules.run_observer_bridge.incident_reporter import BackendIncidentReporter
from modules.run_observer_bridge.review_notification import publish_source_review_ready
from modules.run_observer_bridge.runtime import bridge
from modules.run_observer_bridge.trace_dto import sanitize_agent_traces
from modules.run_observer_bridge.source_agent_contracts import (
    SourceAgentRegistration,
    SourceInvestigationCompletion,
    SourceInvestigationEvidenceFileAccess,
    SourceInvestigationHeartbeat,
)
from modules.run_observer_bridge.source_agent_credentials import (
    SourceAgentCredentialError,
    SourceAgentProxyAuthorization,
    authenticate_source_agent_proxy,
)
from modules.run_observer_bridge.source_agent_authorization import (
    SourceAgentAuthorizationError,
    SourceAgentAuthorizationExchange,
    SourceAgentAuthorizationRequest,
    exchange_source_agent_authorization_code,
    issue_source_agent_authorization_code,
)
from api.run_observer_knowledge_api import build_knowledge_admin_router
from utils.minio_storage import get_object_response
from utils.mysql_store import get_automation_run, get_automation_run_file
from utils.request_identity import (
    DataScope,
    RUN_MONITOR_EVIDENCE_PERMISSION,
    require_admin_data_scope,
    require_portal_data_scope,
    require_run_evidence_data_scope,
    require_run_monitor_data_scope,
)
from modules.run_observer_bridge.helper_token_identity import (
    HELPER_EVIDENCE_SUBMIT_SCOPE,
    HELPER_POLL_SCOPE,
    HelperIdentity,
    require_helper_identity,
)


router = APIRouter(tags=["Run Observer Bridge"])
router.include_router(build_knowledge_admin_router(bridge))
helper_evidence_bridge = HelperEvidenceBridge(bridge)
backend_incident_reporter = BackendIncidentReporter(bridge)
ALLOWED_EVENT_TYPES = {
    "run.started", "run.resumed", "run.step.started", "run.step.finished", "run.progress",
    "run.heartbeat", "run.log", "run.artifact", "run.succeeded", "run.partial", "run.failed",
    "run.interrupted", "run.canceled",
}
SOURCE_AGENT_PROXY_BODY_LIMIT = 262_144
ERROR_LOG_EXPORT_MAX_BYTES = 2_097_152
LOG_FILE_EXPORT_MAX_BYTES = 20 * 1024 * 1024
ERROR_LOG_EXPORT_FILENAME_PATTERN = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9._-]{0,123}\.log$"
)
ERROR_LOG_EXPORT_AUTOMATION_SOURCE_PATTERN = re.compile(
    r"^automation\.([A-Za-z0-9][A-Za-z0-9._-]{0,95})$"
)
ERROR_LOG_EXPORT_ERROR_DETAILS = {
    400: "错误日志导出请求无效。",
    403: "当前账号无权导出该错误日志。",
    404: "错误日志证据不存在。",
    409: "错误日志证据当前不可导出。",
    410: "错误日志证据已过期。",
    503: "错误日志导出服务暂时不可用。",
}
LOG_FILE_EXPORT_AUTOMATION_SOURCE_PATTERN = re.compile(
    r"^automation\.[A-Za-z0-9][A-Za-z0-9._-]{0,95}$"
)
LOG_FILE_EXPORT_DYNAMIC_SOURCE_PATTERN = re.compile(
    r"^automation\.local-log-([a-f0-9]{64})$"
)
LOG_FILE_EXPORT_OPAQUE_FILENAME_PATTERN = re.compile(
    r"^tos-log-[a-f0-9]{64}\.log$"
)
LOG_FILE_EXPORT_FIELDS = frozenset(
    {
        "requestId",
        "filename",
        "content",
        "contentType",
        "lineCount",
        "sizeBytes",
        "sha256",
        "expiresAt",
        "sourceId",
        "truncated",
        "redacted",
    }
)
LOG_FILE_EXPORT_ERROR_DETAILS = {
    400: "日志附件导出请求无效。",
    403: "当前账号无权导出该日志附件。",
    404: "日志附件证据不存在。",
    409: "日志附件证据当前不可导出。",
    410: "日志附件证据已过期。",
    503: "日志附件导出服务暂时不可用。",
}


class PortalRunEvent(BaseModel):
    eventId: str = Field(default="", max_length=128)
    runId: str = Field(min_length=1, max_length=128)
    moduleId: str = Field(default="", max_length=128)
    attemptId: str = Field(default="", max_length=128)
    instanceId: str = Field(min_length=1, max_length=128)
    deviceId: str = Field(default="", max_length=128)
    sequence: int = Field(ge=0)
    type: str = Field(min_length=1, max_length=40)
    occurredAt: datetime
    payload: dict[str, Any] = Field(default_factory=dict)
    trigger: str = Field(default="manual", max_length=32)


class AssistantQuestion(BaseModel):
    question: str = Field(min_length=1, max_length=2000)


class GlobalMonitorQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=2000)
    userId: str = Field(default="", max_length=128)
    deviceId: str = Field(default="", max_length=128)
    workspaceId: str = Field(default="", max_length=128)
    dateFrom: datetime | None = None
    dateTo: datetime | None = None

    @model_validator(mode="after")
    def validate_date_range(self) -> "GlobalMonitorQuestion":
        if any(value is not None and value.tzinfo is None for value in (self.dateFrom, self.dateTo)):
            raise ValueError("monitor dates must include a timezone")
        if self.dateFrom and self.dateTo and self.dateFrom > self.dateTo:
            raise ValueError("dateFrom must not be after dateTo")
        return self


class MonitorConversationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subjectUserId: str | None = Field(default=None, max_length=128)
    title: str = Field(default="", max_length=256)


class MonitorConversationAsk(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=2000)
    deviceId: str = Field(default="", max_length=128)
    workspaceId: str = Field(default="", max_length=128)
    dateFrom: datetime | None = None
    dateTo: datetime | None = None

    @model_validator(mode="after")
    def validate_date_range(self) -> "MonitorConversationAsk":
        if any(
            value is not None and value.tzinfo is None
            for value in (self.dateFrom, self.dateTo)
        ):
            raise ValueError("monitor dates must include a timezone")
        if self.dateFrom and self.dateTo and self.dateFrom > self.dateTo:
            raise ValueError("dateFrom must not be after dateTo")
        return self


class GlobalMonitorEvidenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    canonicalRunKey: str = Field(pattern=r"^[a-f0-9]{64}$")
    userId: str = Field(default="", max_length=128)
    purpose: str = Field(min_length=1, max_length=256)
    component: str = Field(min_length=1, max_length=128)
    query: str = Field(default="", max_length=512)
    maxLines: int = Field(default=500, ge=1, le=500)
    maxBytes: int = Field(default=262_144, ge=4096, le=262_144)


class BusinessFollowUpRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["pending", "acknowledged", "resolved"]
    note: str = Field(default="", max_length=2000)


class SourceInvestigationProjectionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    analysisId: str = Field(default="", max_length=128)


class SourceInvestigationReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Literal["approve_change", "dismiss"]
    note: str = Field(default="", max_length=2000)


class ModelConfigRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: Literal["rules", "openai-compatible"]
    endpoint: str = Field(default="", max_length=2048)
    model: str = Field(default="", max_length=128)
    timeoutSeconds: float = Field(default=12.0, ge=1.0, le=120.0)
    apiKey: str | None = Field(default=None, max_length=2048)
    clearApiKey: bool = False

    @model_validator(mode="after")
    def validate_key_instruction(self) -> "ModelConfigRequest":
        if self.clearApiKey and self.apiKey and self.apiKey.strip():
            raise ValueError("apiKey and clearApiKey cannot be used together")
        return self


class PortalIncident(BaseModel):
    schemaVersion: str = Field(default="1.0", pattern=r"^1\.0$")
    incidentId: str = Field(min_length=1, max_length=128)
    source: dict[str, Any]
    occurredAt: datetime
    type: str = Field(min_length=1, max_length=96)
    component: str = Field(default="", max_length=96)
    severity: Literal["info", "warning", "error", "fatal"] = "error"
    fingerprint: str = Field(default="", pattern=r"^$|^[a-fA-F0-9]{64}$")
    summary: str = Field(min_length=1, max_length=2000)
    initiator: Literal["unknown", "user", "operator", "system", "scheduler"] = "unknown"
    failureDomain: Literal["unknown", "none", "business", "technical"] = "unknown"
    completionReason: str = Field(default="", pattern=r"^$|^[A-Za-z0-9_]{1,64}$")
    details: dict[str, Any] = Field(default_factory=dict)


async def require_source_agent_proxy_token(
    request: Request,
    authorization: str | None = Header(default=None),
) -> SourceAgentProxyAuthorization:
    expected = getattr(bridge, "source_agent_token", "")
    if not expected:
        raise HTTPException(status_code=503, detail="Source investigation channel is disabled.")
    try:
        verified = authenticate_source_agent_proxy(
            expected,
            authorization,
            environment=str(getattr(bridge, "environment", "local") or "local"),
        )
    except SourceAgentCredentialError as exc:
        if "signing key" in str(exc):
            raise HTTPException(
                status_code=503,
                detail="Source investigation channel is not securely configured.",
            ) from exc
        raise HTTPException(
            status_code=401,
            detail="Invalid source agent credential.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            declared_length = int(content_length)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid Content-Length.") from exc
        if declared_length < 0 or declared_length > SOURCE_AGENT_PROXY_BODY_LIMIT:
            raise HTTPException(status_code=413, detail="Source agent request is too large.")
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > SOURCE_AGENT_PROXY_BODY_LIMIT:
            raise HTTPException(status_code=413, detail="Source agent request is too large.")
        chunks.append(chunk)
    request._body = b"".join(chunks)  # Starlette reuses this cache for Pydantic body parsing.
    return verified


def start_run_observer_bridge() -> None:
    backend_incident_reporter.start()


def report_backend_exception(request: Request, exc: Exception) -> None:
    request.state.run_observer_exception_reported = True
    backend_incident_reporter.submit_exception(request, exc)


def report_backend_http_failure(request: Request, status_code: int) -> None:
    if getattr(request.state, "run_observer_exception_reported", False):
        return
    backend_incident_reporter.submit_http_failure(request, status_code)


async def close_run_observer_bridge() -> None:
    await backend_incident_reporter.stop()
    await bridge.close()


def _owner_scope(scope: DataScope) -> DataScope:
    return scope.for_owner_data()


def _trusted_monitor_identity(scope: DataScope) -> tuple[str, str, str]:
    tenant_id = scope.tenant_id or os.getenv(
        "RUN_OBSERVER_LEGACY_TENANT_ID", "legacy-local"
    ).strip()
    if not tenant_id:
        raise HTTPException(status_code=503, detail="本机监控租户标识尚未配置。")
    return (
        tenant_id,
        scope.user_id or "legacy-local-admin",
        scope.username,
    )


def _safe_error_log_export_error(exc: HTTPException) -> HTTPException:
    status_code = (
        exc.status_code if exc.status_code in {400, 403, 404, 409, 410} else 503
    )
    return HTTPException(
        status_code=status_code,
        detail=ERROR_LOG_EXPORT_ERROR_DETAILS[status_code],
    )


def _is_allowed_error_log_export_source(source_id: Any) -> bool:
    if source_id == "electron.diagnostics":
        return True
    if not isinstance(source_id, str) or source_id == "automation.launcher":
        return False
    return ERROR_LOG_EXPORT_AUTOMATION_SOURCE_PATTERN.fullmatch(source_id) is not None


def _validated_error_log_export(payload: Any) -> tuple[str, bytes]:
    if not isinstance(payload, dict):
        raise ValueError("invalid_error_log_export")
    export = payload.get("export")
    if payload.get("ok") is not True or not isinstance(export, dict):
        raise ValueError("invalid_error_log_export")

    filename = export.get("filename")
    content = export.get("content")
    content_type = export.get("contentType")
    line_count = export.get("lineCount")
    content_sha256 = export.get("sha256")
    expires_at = export.get("expiresAt")
    if (
        not isinstance(filename, str)
        or filename != os.path.basename(filename)
        or "/" in filename
        or "\\" in filename
        or ".." in filename
        or ERROR_LOG_EXPORT_FILENAME_PATTERN.fullmatch(filename) is None
        or not isinstance(content, str)
        or "\0" in content
        or content_type != "text/plain; charset=utf-8"
        or not isinstance(line_count, int)
        or isinstance(line_count, bool)
        or not 0 <= line_count <= 5_000
        or not isinstance(content_sha256, str)
        or re.fullmatch(r"[a-f0-9]{64}", content_sha256) is None
        or not isinstance(expires_at, str)
        or not expires_at
        or len(expires_at) > 64
        or not _is_allowed_error_log_export_source(export.get("sourceId"))
        or export.get("errorOnly") is not True
    ):
        raise ValueError("invalid_error_log_export")

    encoded = content.encode("utf-8")
    if len(encoded) > ERROR_LOG_EXPORT_MAX_BYTES:
        raise ValueError("error_log_export_too_large")
    if hashlib.sha256(encoded).hexdigest() != content_sha256:
        raise ValueError("error_log_export_integrity_mismatch")
    return filename, encoded


def _safe_log_file_export_error(exc: HTTPException) -> HTTPException:
    status_code = (
        exc.status_code if exc.status_code in {400, 403, 404, 409, 410} else 503
    )
    return HTTPException(
        status_code=status_code,
        detail=LOG_FILE_EXPORT_ERROR_DETAILS[status_code],
    )


def _is_allowed_log_file_export_source(source_id: Any) -> bool:
    return (
        isinstance(source_id, str)
        and LOG_FILE_EXPORT_AUTOMATION_SOURCE_PATTERN.fullmatch(source_id) is not None
    )


def _validated_log_file_basename(
    value: Any, *, source_id: str, request_id: str
) -> str:
    filename = value if isinstance(value, str) else ""
    legacy_filename = (
        f"tos-{source_id.removeprefix('automation.')[:96]}-{request_id[:8]}.log"
    )
    if filename == legacy_filename:
        return filename
    if (
        not filename
        or len(filename) > 160
        or filename != filename.strip()
        or filename != os.path.basename(filename)
        or not filename.lower().endswith(".log")
        or filename.endswith((".", " "))
        or filename in {".", ".."}
        or any(
            ord(character) < 32
            or ord(character) == 127
            or character in '<>:"/\\|?*'
            for character in filename
        )
    ):
        raise ValueError("invalid_log_file_export_filename")
    dynamic = LOG_FILE_EXPORT_DYNAMIC_SOURCE_PATTERN.fullmatch(source_id)
    if dynamic is not None:
        digest = hashlib.sha256(filename.encode("utf-8")).hexdigest()
        if (
            digest != dynamic.group(1)
            and LOG_FILE_EXPORT_OPAQUE_FILENAME_PATTERN.fullmatch(filename) is None
        ):
            raise ValueError("invalid_log_file_export_filename")
    return filename


def _validated_log_file_export(
    payload: Any, *, expected_request_id: str
) -> tuple[str, bytes, bool]:
    if not isinstance(payload, dict):
        raise ValueError("invalid_log_file_export")
    export = payload.get("export")
    if (
        payload.get("ok") is not True
        or not isinstance(export, dict)
        or frozenset(export) != LOG_FILE_EXPORT_FIELDS
    ):
        raise ValueError("invalid_log_file_export")

    filename = export.get("filename")
    source_id = export.get("sourceId")
    content = export.get("content")
    line_count = export.get("lineCount")
    size_bytes = export.get("sizeBytes")
    content_sha256 = export.get("sha256")
    expires_at = export.get("expiresAt")
    truncated = export.get("truncated")
    if (
        export.get("requestId") != expected_request_id
        or not isinstance(content, str)
        or "\0" in content
        or export.get("contentType") != "text/plain; charset=utf-8"
        or not isinstance(line_count, int)
        or isinstance(line_count, bool)
        or not 0 <= line_count <= 10_000_000
        or not isinstance(size_bytes, int)
        or isinstance(size_bytes, bool)
        or not 0 <= size_bytes <= LOG_FILE_EXPORT_MAX_BYTES
        or not isinstance(content_sha256, str)
        or re.fullmatch(r"[a-f0-9]{64}", content_sha256) is None
        or not isinstance(expires_at, str)
        or not expires_at
        or len(expires_at) > 64
        or not _is_allowed_log_file_export_source(source_id)
        or not isinstance(truncated, bool)
        or export.get("redacted") is not True
    ):
        raise ValueError("invalid_log_file_export")

    filename = _validated_log_file_basename(
        filename,
        source_id=str(source_id),
        request_id=expected_request_id,
    )

    try:
        expiry = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("invalid_log_file_export_expiry") from exc
    if expiry.tzinfo is None or expiry.astimezone(timezone.utc) <= datetime.now(timezone.utc):
        raise ValueError("invalid_log_file_export_expiry")

    encoded = content.encode("utf-8")
    if len(encoded) > LOG_FILE_EXPORT_MAX_BYTES or size_bytes != len(encoded):
        raise ValueError("invalid_log_file_export_size")
    if len(content.splitlines()) != line_count:
        raise ValueError("invalid_log_file_export_line_count")
    if hashlib.sha256(encoded).hexdigest() != content_sha256:
        raise ValueError("invalid_log_file_export_integrity")
    return filename, encoded, truncated


def _hardened_attachment_content_disposition(filename: str) -> str:
    ascii_filename = filename.encode("ascii", "ignore").decode("ascii").strip()
    ascii_filename = re.sub(r"[^A-Za-z0-9._ -]+", "-", ascii_filename)
    if (
        not ascii_filename
        or not ascii_filename.lower().endswith(".log")
        or ascii_filename.startswith(".")
    ):
        ascii_filename = "tos-log.log"
    return (
        f'attachment; filename="{ascii_filename}"; '
        f"filename*=UTF-8''{quote(filename, safe='')}"
    )


def _require_platform_model_config_scope(scope: DataScope) -> None:
    if not (scope.is_global or scope.is_legacy_all):
        raise HTTPException(
            status_code=403,
            detail="Only platform administrators may manage model configuration.",
        )


def _require_owned_run(run_id: str, scope: DataScope) -> dict[str, Any]:
    run = get_automation_run(run_id, scope=_owner_scope(scope))
    if not run:
        raise HTTPException(status_code=404, detail="当前账号下没有找到该运行记录。")
    return run


def _incident_codec_secret() -> str:
    secret = os.getenv("RUN_OBSERVER_INCIDENT_ID_SECRET", "").strip() or bridge.internal_token
    if not secret:
        raise HTTPException(status_code=503, detail="运行监控事件标识尚未配置。")
    return secret


def _mapping(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _text(value: Any) -> str:
    return value if isinstance(value, str) else ""


def _string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str)]


def _integer(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _adapt_analysis(value: Any) -> dict[str, Any]:
    analysis = _mapping(value)
    confidence = analysis.get("confidence")
    safe_to_retry = analysis.get("safeToRetry")
    return {
        "analysisId": _text(analysis.get("analysisId")) or _text(analysis.get("answerId")),
        "provider": _text(analysis.get("provider")),
        "severity": _text(analysis.get("severity")),
        "category": _text(analysis.get("category")),
        "confidence": confidence if isinstance(confidence, (int, float)) and not isinstance(confidence, bool) else None,
        "fingerprint": _text(analysis.get("fingerprint")),
        "summary": _text(analysis.get("summary")),
        "suggestions": _string_list(analysis.get("suggestions")),
        "safeToRetry": safe_to_retry if isinstance(safe_to_retry, bool) else None,
        "evidence": _string_list(analysis.get("evidence")),
        "evidenceReferences": _string_list(analysis.get("evidenceReferences")),
        "question": _text(analysis.get("question")),
        "answer": _text(analysis.get("answer")) or _text(analysis.get("message")),
        "createdAt": _text(analysis.get("createdAt")),
    }


def _adapt_run_ref(value: Any, incident: dict[str, Any]) -> dict[str, str] | None:
    run_ref = _mapping(value)
    run_id = _text(run_ref.get("runId")) or _text(incident.get("runId"))
    if not run_id:
        return None
    return {
        "sourceSystem": _text(run_ref.get("sourceSystem")) or _text(incident.get("sourceSystem")),
        "environment": _text(run_ref.get("environment")) or _text(incident.get("environment")),
        "runId": run_id,
        "canonicalRunKey": _text(run_ref.get("canonicalRunKey")),
        "scopeKind": _text(run_ref.get("scopeKind")) or _text(incident.get("scopeKind")),
        "scopeId": _text(run_ref.get("scopeId")) or _text(incident.get("scopeId")),
    }


def _incident_key(value: Any) -> IncidentKey:
    incident = _mapping(value)
    source = _mapping(incident.get("source"))
    return IncidentKey(
        source_system=_text(incident.get("sourceSystem")) or _text(source.get("system")),
        environment=_text(incident.get("environment")) or _text(source.get("environment")),
        scope_kind=_text(incident.get("scopeKind")),
        scope_id=_text(incident.get("scopeId")),
        fingerprint=_text(incident.get("fingerprint")).lower(),
    )


def _adapt_incident(value: Any, secret: str) -> dict[str, Any]:
    incident = _mapping(value)
    source = _mapping(incident.get("source"))
    key = _incident_key(incident)
    try:
        incident_id = encode_incident_id(key, secret)
    except IncidentIdError as exc:
        raise HTTPException(status_code=503, detail="运行监控服务返回了无效的事件标识。") from exc
    latest_analysis = _mapping(incident.get("latestAnalysis"))
    status = _text(incident.get("status")) or "open"
    if status not in {"open", "investigating", "resolved", "ignored"}:
        status = "open"
    return {
        "incidentId": incident_id,
        "sourceSystem": key.source_system,
        "environment": key.environment,
        "instanceId": _text(incident.get("instanceId")) or _text(source.get("instanceId")),
        "component": _text(incident.get("component")),
        "kind": _text(incident.get("kind")) or _text(incident.get("type")),
        "severity": _text(incident.get("severity")),
        "status": status,
        "fingerprint": key.fingerprint.lower(),
        "summary": _text(incident.get("message")) or _text(incident.get("summary")),
        "outcomeCategory": _text(incident.get("outcomeCategory")) or "technical_failure",
        "analysisPolicy": _text(incident.get("analysisPolicy")) or "automatic",
        "analysisReason": _text(incident.get("analysisReason")) or "technical_failure",
        "completionReason": _text(incident.get("completionReason")),
        "failureDomain": _text(incident.get("failureDomain")) or "technical",
        "initiator": _text(incident.get("initiator")) or "unknown",
        "count": max(0, _integer(incident.get("occurrenceCount"), _integer(incident.get("count")))),
        "firstSeenAt": _text(incident.get("firstSeenAt")),
        "lastSeenAt": _text(incident.get("lastSeenAt")),
        "runRef": _adapt_run_ref(incident.get("runRef"), incident),
        "latestAnalysis": _adapt_analysis(latest_analysis) if latest_analysis else None,
    }


def _adapt_occurrence(value: Any) -> dict[str, Any]:
    occurrence = _mapping(value)
    source = _mapping(occurrence.get("source"))
    incident = {
        "sourceSystem": _text(source.get("system")),
        "environment": _text(source.get("environment")),
        "runId": _text(_mapping(occurrence.get("runRef")).get("runId")),
    }
    return {
        "occurrenceId": (
            _text(occurrence.get("occurrenceId"))
            or _text(occurrence.get("incidentId"))
            or _text(occurrence.get("eventId"))
        ),
        "occurredAt": _text(occurrence.get("occurredAt")) or _text(occurrence.get("capturedAt")),
        "message": _text(occurrence.get("message")) or _text(occurrence.get("summary")),
        "instanceId": _text(occurrence.get("instanceId")) or _text(source.get("instanceId")),
        "eventType": _text(occurrence.get("eventType")) or _text(occurrence.get("kind")) or _text(occurrence.get("type")),
        "evidence": _string_list(occurrence.get("evidence")),
        "runRef": _adapt_run_ref(occurrence.get("runRef"), incident),
    }


def _adapt_incident_list(payload: dict[str, Any], secret: str) -> dict[str, Any]:
    raw_items = payload.get("items")
    items = raw_items if isinstance(raw_items, list) else []
    return {
        "ok": payload.get("ok") is not False,
        "items": [_adapt_incident(item, secret) for item in items],
        "total": max(0, _integer(payload.get("total"), len(items))),
        "page": max(1, _integer(payload.get("page"), 1)),
        "pageSize": max(1, _integer(payload.get("pageSize"), 20)),
    }


def _require_incident_scope(
    payload: dict[str, Any], key: IncidentKey, scope: DataScope
) -> dict[str, Any]:
    incident = _mapping(payload.get("incident"))
    if _incident_key(incident) != key:
        raise HTTPException(status_code=503, detail="运行监控服务返回了不一致的事件记录。")
    if not (scope.is_global or scope.is_legacy_all):
        tenant_id = _text(incident.get("tenantId"))
        if not scope.tenant_id or tenant_id != scope.tenant_id:
            raise HTTPException(status_code=404, detail="未找到该系统异常记录。")
    return incident


async def _read_scoped_incident(
    incident_id: str, scope: DataScope
) -> tuple[IncidentKey, dict[str, Any]]:
    secret = _incident_codec_secret()
    try:
        key = decode_incident_id(incident_id, secret)
    except IncidentIdError as exc:
        raise HTTPException(status_code=404, detail="未找到该系统异常记录。") from exc
    payload = await bridge.get_incident(
        key.source_system,
        key.environment,
        key.scope_kind,
        key.scope_id,
        key.fingerprint,
    )
    _require_incident_scope(payload, key, scope)
    return key, payload


async def _read_scoped_run(
    source_system: str,
    environment: str,
    run_id: str,
    scope: DataScope,
) -> dict[str, Any]:
    payload = await bridge.get_run(source_system, environment, run_id)
    run = _mapping(payload.get("run"))
    if (
        _text(run.get("sourceSystem")) != source_system
        or _text(run.get("environment")) != environment
        or _text(run.get("runId")) != run_id
    ):
        raise HTTPException(status_code=404, detail="未找到该运行记录。")
    if not (scope.is_global or scope.is_legacy_all):
        if not scope.tenant_id or _text(run.get("tenantId")) != scope.tenant_id:
            raise HTTPException(status_code=404, detail="未找到该运行记录。")
    payload["agentTraces"] = sanitize_agent_traces(payload.get("agentTraces"))
    return payload


async def _read_scoped_run_by_key(
    canonical_run_key: str,
    scope: DataScope,
) -> dict[str, Any]:
    payload = await bridge.get_run_by_key(canonical_run_key)
    run = _mapping(payload.get("run"))
    if _text(run.get("canonicalRunKey")) != canonical_run_key:
        raise HTTPException(status_code=404, detail="未找到该运行记录。")
    if not (scope.is_global or scope.is_legacy_all):
        if not scope.tenant_id or _text(run.get("tenantId")) != scope.tenant_id:
            raise HTTPException(status_code=404, detail="未找到该运行记录。")
    payload["agentTraces"] = sanitize_agent_traces(payload.get("agentTraces"))
    return payload


def _adapt_incident_detail(payload: dict[str, Any], secret: str) -> dict[str, Any]:
    occurrences = payload.get("occurrences")
    analyses = payload.get("analyses")
    return {
        "ok": payload.get("ok") is not False,
        "incident": _adapt_incident(payload.get("incident"), secret),
        "occurrences": [
            _adapt_occurrence(item) for item in occurrences if isinstance(item, dict)
        ] if isinstance(occurrences, list) else [],
        "analyses": [
            _adapt_analysis(item) for item in analyses if isinstance(item, dict)
        ] if isinstance(analyses, list) else [],
        "agentTraces": sanitize_agent_traces(payload.get("agentTraces")),
    }


def _adapt_answer(value: Any) -> dict[str, Any]:
    answer = _mapping(value)
    references = _string_list(answer.get("evidenceReferences"))
    if not references:
        references = _string_list(answer.get("evidence"))
    answer_text = _text(answer.get("answer")) or _text(answer.get("message"))
    return {
        "analysisId": _text(answer.get("analysisId")) or _text(answer.get("answerId")),
        "provider": _text(answer.get("provider")),
        "message": _text(answer.get("message")),
        "answer": answer_text,
        "evidenceReferences": references,
        "createdAt": _text(answer.get("createdAt")),
    }


def _adapt_source_investigation_result(value: Any) -> dict[str, Any] | None:
    result = _mapping(value)
    if not result:
        return None
    proposal = _mapping(result.get("proposal"))
    source_refs = result.get("sourceRefs")
    result_mode = _text(result.get("resultMode"))
    execution_status = _text(result.get("executionStatus"))
    return {
        "summary": _text(result.get("summary")),
        "confidence": result.get("confidence")
        if isinstance(result.get("confidence"), (int, float))
        and not isinstance(result.get("confidence"), bool)
        else None,
        "resultMode": result_mode if result_mode in {"review", "execution"} else "review",
        "executedByLocalAgent": result.get("executedByLocalAgent") is True,
        "executionStatus": execution_status
        if execution_status in {"review_only", "changed", "no_change"}
        else "review_only",
        "changeSummary": _text(result.get("changeSummary")),
        "verificationSummary": _text(result.get("verificationSummary")),
        "verificationPassed": result.get("verificationPassed") is True,
        "proposal": {
            "summary": _text(proposal.get("summary")),
            "approvalRequired": proposal.get("approvalRequired") is not False,
        },
        "sourceRefs": [
            {
                "repoAlias": _text(_mapping(item).get("repoAlias")),
                "relativePath": _text(_mapping(item).get("relativePath")),
                "startLine": max(1, _integer(_mapping(item).get("startLine"), 1)),
                "endLine": max(1, _integer(_mapping(item).get("endLine"), 1)),
                "symbol": _text(_mapping(item).get("symbol")),
                "contentHash": _text(_mapping(item).get("contentHash")),
            }
            for item in source_refs
            if isinstance(item, dict)
        ] if isinstance(source_refs, list) else [],
    }


def _adapt_source_investigation_job(value: Any) -> dict[str, Any]:
    job = _mapping(value)
    subject = _mapping(job.get("subjectRef"))
    analysis = _mapping(job.get("cloudAnalysis"))
    failure_evidence = _mapping(job.get("failureEvidence"))
    references = job.get("references")
    evidence_files = job.get("evidenceFiles")
    return {
        "jobId": _text(job.get("jobId")),
        "sourceSystem": _text(job.get("sourceSystem")),
        "environment": _text(job.get("environment")),
        "module": _text(job.get("module")),
        "subjectRef": {
            "kind": _text(subject.get("kind")),
            "runId": _text(subject.get("runId")),
            "canonicalRunKey": _text(subject.get("canonicalRunKey")),
            "attemptId": _text(subject.get("attemptId")),
            "fingerprint": _text(subject.get("fingerprint")),
            "analysisId": _text(subject.get("analysisId")),
        },
        "cloudAnalysis": {
            "analysisId": _text(analysis.get("analysisId")),
            "summary": _text(analysis.get("summary")),
            "severity": _text(analysis.get("severity")),
            "category": _text(analysis.get("category")),
            "rootCause": _text(analysis.get("rootCause")),
            "recommendations": _string_list(analysis.get("recommendations")),
            "confidence": analysis.get("confidence")
            if isinstance(analysis.get("confidence"), (int, float))
            and not isinstance(analysis.get("confidence"), bool)
            else None,
        },
        "failureEvidence": {
            "errorType": _text(failure_evidence.get("errorType")),
            "message": _text(failure_evidence.get("message")),
            "normalizedStackSymbols": _string_list(
                failure_evidence.get("normalizedStackSymbols")
            ),
            "failedStep": _text(failure_evidence.get("failedStep")),
            "fingerprint": _text(failure_evidence.get("fingerprint")),
            "correlationId": _text(failure_evidence.get("correlationId")),
            "occurredAt": _text(failure_evidence.get("occurredAt")),
            "diagnosticEvidence": _string_list(
                failure_evidence.get("diagnosticEvidence")
            ),
        },
        "evidenceFiles": [
            {
                "fileId": _text(_mapping(item).get("fileId")),
                "fileName": _text(_mapping(item).get("fileName")),
                "role": _text(_mapping(item).get("role")),
                "contentType": _text(_mapping(item).get("contentType")),
                "size": max(0, _integer(_mapping(item).get("size"))),
                "sha256": _text(_mapping(item).get("sha256")),
            }
            for item in evidence_files
            if isinstance(item, dict)
        ] if isinstance(evidence_files, list) else [],
        "references": [
            {
                "kind": _text(_mapping(item).get("kind")),
                "refId": _text(_mapping(item).get("refId")),
                "label": _text(_mapping(item).get("label")),
            }
            for item in references
            if isinstance(item, dict)
        ] if isinstance(references, list) else [],
        "status": _text(job.get("status")),
        "executionAuthorization": _text(job.get("executionAuthorization")) or "review_only",
        "reviewStatus": _text(job.get("reviewStatus")) or "not_ready",
        "reviewedByName": _text(job.get("reviewedByName")),
        "reviewNote": _text(job.get("reviewNote")),
        "reviewedAt": _text(job.get("reviewedAt")),
        "assignedAgentId": _text(job.get("assignedAgentId")),
        "attemptCount": max(0, _integer(job.get("attemptCount"))),
        "retryCount": max(0, _integer(job.get("retryCount"))),
        "reviewResult": _adapt_source_investigation_result(job.get("reviewResult")),
        "result": _adapt_source_investigation_result(job.get("result")),
        "error": _text(job.get("error")),
        "createdAt": _text(job.get("createdAt")),
        "updatedAt": _text(job.get("updatedAt")),
        "completedAt": _text(job.get("completedAt")),
    }


def _adapt_source_investigation_event(value: Any) -> dict[str, Any]:
    event = _mapping(value)
    details = _mapping(event.get("details"))
    progress = _mapping(details.get("progress"))
    safe_details = {
        "action": _text(details.get("action")),
        "reason": _text(details.get("reason")),
        "retryCount": max(0, _integer(details.get("retryCount"))),
        "agentId": _text(details.get("agentId")),
        "previousAgentId": _text(details.get("previousAgentId")),
    }
    if progress:
        safe_details["progress"] = {
            "phase": _text(progress.get("phase")),
            "title": _text(progress.get("title")),
            "tool": _text(progress.get("tool")),
            "status": _text(progress.get("status")),
        }
    return {
        "eventId": _text(event.get("eventId")),
        "sequence": max(0, _integer(event.get("sequence"))),
        "type": _text(event.get("type")),
        "occurredAt": _text(event.get("occurredAt")),
        "details": safe_details,
    }


def _require_source_investigation_scope(job: dict[str, Any], scope: DataScope) -> None:
    if scope.is_global or scope.is_legacy_all:
        return
    if (
        not scope.tenant_id
        or _text(job.get("scopeKind")) != "tenant"
        or _text(job.get("scopeId")) != scope.tenant_id
    ):
        raise HTTPException(status_code=404, detail="未找到该源码复核记录。")


async def _read_scoped_source_investigation(
    job_id: str, scope: DataScope
) -> dict[str, Any]:
    payload = await bridge.get_source_investigation(job_id)
    job = _mapping(payload.get("job"))
    if _text(job.get("jobId")) != job_id:
        raise HTTPException(status_code=404, detail="未找到该源码复核记录。")
    _require_source_investigation_scope(job, scope)
    return payload


@router.post("/run-observer/helpers/register")
async def register_evidence_helper(
    payload: HelperRegistrationRequest,
    identity: HelperIdentity = Depends(require_helper_identity),
) -> dict[str, Any]:
    identity.require_scope(HELPER_POLL_SCOPE)
    try:
        return await helper_evidence_bridge.register(payload, identity)
    except HTTPException as exc:
        if exc.status_code == 503 and exc.detail == "运行监控服务尚未配置。":
            # 运行证据服务是可选能力。未部署时向网页明确返回 disabled，
            # 避免浏览器每十秒重试并持续制造 503 控制台噪音。
            return {
                "ok": True,
                "enabled": False,
                "reason": "run_observer_not_configured",
            }
        raise


@router.get("/run-observer/evidence-requests/poll")
async def poll_evidence_requests(
    instanceId: str = Query(..., min_length=1, max_length=128),
    waitSeconds: float = Query(25.0, ge=0, le=25),
    identity: HelperIdentity = Depends(require_helper_identity),
) -> dict[str, Any]:
    identity.require_scope(HELPER_POLL_SCOPE)
    return await helper_evidence_bridge.poll(instanceId, waitSeconds, identity)


@router.post("/run-observer/evidence-responses")
async def write_evidence_response(
    payload: EvidenceResponseRequest,
    instanceId: str = Query(..., min_length=1, max_length=128),
    identity: HelperIdentity = Depends(require_helper_identity),
) -> dict[str, Any]:
    identity.require_scope(HELPER_EVIDENCE_SUBMIT_SCOPE)
    return await helper_evidence_bridge.respond(instanceId, payload, identity)


@router.post("/run-observer/events")
async def write_portal_event(
    payload: PortalRunEvent,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    if payload.type not in ALLOWED_EVENT_TYPES:
        raise HTTPException(status_code=400, detail="不支持的运行事件类型。")
    run = _require_owned_run(payload.runId, scope)
    event_payload = payload.payload
    if payload.type == "run.artifact":
        raw_file_id = str(payload.payload.get("fileId") or "").strip()
        if not raw_file_id.isdigit() or not (1 <= int(raw_file_id) <= 9_223_372_036_854_775_807):
            raise HTTPException(status_code=400, detail="文件证据标识无效。")
        file_record = get_automation_run_file(
            int(raw_file_id),
            scope=_owner_scope(scope),
        )
        if not file_record or str(file_record.get("run_id") or "") != payload.runId:
            raise HTTPException(status_code=404, detail="当前运行记录下没有找到该文件证据。")
        file_name = str(file_record.get("original_filename") or "").lower()
        content_type = str(file_record.get("content_type") or "").lower()
        if file_name.endswith(".pdf") or content_type == "application/pdf":
            return {"ok": True, "ignored": True, "reason": "pdf_not_used_for_bug_analysis"}
        preview = await run_in_threadpool(load_artifact_analysis_preview, file_record)
        event_payload = trusted_artifact_payload(
            file_record=file_record,
            preview=preview,
        )
    event = {
        "schemaVersion": "1.0",
        "eventId": payload.eventId or str(uuid4()),
        "source": {
            "system": bridge.source_system,
            "instanceId": payload.instanceId,
            "environment": bridge.environment,
            "version": os.getenv("TOS_APP_VERSION", ""),
        },
        "run": {
            "runId": payload.runId,
            "moduleId": str(run.get("module_id") or run.get("automation_id") or payload.moduleId),
            "attemptId": payload.attemptId or payload.runId,
            "batchId": "",
            "parentRunId": "",
            "trigger": payload.trigger,
        },
        "scope": {
            "tenantId": scope.tenant_id or "",
            "organizationId": "",
            "ownerUserId": scope.user_id or "",
            "ownerName": scope.username,
            # This remains an untrusted hint until Run Observer resolves it
            # against the authenticated Helper registration for this owner.
            "deviceId": payload.deviceId,
        },
        "sequence": payload.sequence,
        "type": payload.type,
        "occurredAt": payload.occurredAt.astimezone(timezone.utc).isoformat(),
        "payload": event_payload,
        "extensions": {},
    }
    try:
        return await bridge.ingest_events([event])
    except HTTPException as exc:
        if exc.status_code == 503 and exc.detail == "运行监控服务尚未配置。":
            return {
                "ok": True,
                "enabled": False,
                "reason": "run_observer_not_configured",
            }
        raise


@router.post("/run-observer/diagnostic-bundles")
async def write_portal_diagnostic_bundle(
    request: Request,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    declared_size = int(request.headers.get("content-length") or 0)
    if declared_size > 300_000:
        raise HTTPException(status_code=413, detail="诊断证据包不能超过 300 KiB。")
    try:
        bundle = await request.json()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="诊断证据包格式无效。") from exc
    if not isinstance(bundle, dict):
        raise HTTPException(status_code=400, detail="诊断证据包格式无效。")
    run_ref = bundle.get("run")
    source_ref = bundle.get("source")
    if not isinstance(run_ref, dict) or not isinstance(source_ref, dict):
        raise HTTPException(status_code=400, detail="诊断证据包缺少运行标识。")
    run_id = str(run_ref.get("runId") or "").strip()
    run = _require_owned_run(run_id, scope)
    instance_id = str(source_ref.get("instanceId") or "").strip()
    if not instance_id or len(instance_id) > 128:
        raise HTTPException(status_code=400, detail="本机小助手标识无效。")
    safe_bundle = dict(bundle)
    safe_bundle["source"] = {
        "system": bridge.source_system,
        "instanceId": instance_id,
        "environment": bridge.environment,
        "version": str(source_ref.get("version") or "")[:64],
    }
    safe_bundle["run"] = {
        "runId": run_id,
        "moduleId": str(run.get("module_id") or run.get("automation_id") or "")[:128],
        "attemptId": str(run_ref.get("attemptId") or run_id)[:128],
        "batchId": str(run_ref.get("batchId") or "")[:128],
        "parentRunId": "",
        "trigger": str(run_ref.get("trigger") or "manual")[:32],
    }
    # Scope is an authenticated server-side boundary. Never let a desktop client
    # select another tenant or owner by copying a stale/forged diagnostic bundle.
    safe_bundle["scope"] = {
        "tenantId": scope.tenant_id or "",
        "organizationId": "",
        "ownerUserId": scope.user_id or "",
        "ownerName": scope.username,
    }
    return await bridge.ingest_diagnostic_bundle(safe_bundle)


@router.post("/run-observer/incidents")
async def write_portal_incident(
    payload: PortalIncident,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    source = payload.source if isinstance(payload.source, dict) else {}
    instance_id = str(source.get("instanceId") or "").strip()
    if not instance_id or len(instance_id) > 128:
        raise HTTPException(status_code=400, detail="本机小助手标识无效。")
    incident_type = payload.type.strip()
    component = payload.component.strip()
    if not component:
        component = "renderer" if incident_type.startswith("renderer.") else "electron-main"
    allowed_detail_keys = {"name", "message", "stack", "reason", "exitCode"}
    details = {
        str(key): value
        for key, value in payload.details.items()
        if str(key) in allowed_detail_keys
    }
    incident = {
        "schemaVersion": "1.0",
        "incidentId": payload.incidentId,
        "source": {
            "system": bridge.source_system,
            "instanceId": instance_id,
            "environment": bridge.environment,
            "version": str(source.get("version") or "")[:64],
        },
        "scope": {
            "tenantId": scope.tenant_id or "",
            "organizationId": "",
            "ownerUserId": scope.user_id or "",
            "ownerName": scope.username,
        },
        "component": component,
        "type": incident_type,
        "severity": payload.severity,
        "occurredAt": payload.occurredAt.astimezone(timezone.utc).isoformat(),
        "summary": payload.summary,
        "initiator": payload.initiator,
        "failureDomain": payload.failureDomain,
        "completionReason": payload.completionReason,
        "fingerprint": payload.fingerprint,
        "details": details,
    }
    try:
        return await bridge.ingest_incidents([incident])
    except HTTPException as exc:
        if exc.status_code == 503 and exc.detail == "运行监控服务尚未配置。":
            return {
                "ok": True,
                "enabled": False,
                "reason": "run_observer_not_configured",
            }
        raise


@router.get("/admin/run-observer/model-config")
async def read_admin_model_config(
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    _require_platform_model_config_scope(scope)
    return await bridge.get_model_config()


@router.put("/admin/run-observer/model-config")
async def update_admin_model_config(
    payload: ModelConfigRequest,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    _require_platform_model_config_scope(scope)
    return await bridge.update_model_config(
        payload.model_dump(exclude_none=True, exclude_defaults=True)
    )


@router.post("/admin/run-observer/model-config/test")
async def test_admin_model_config(
    payload: ModelConfigRequest,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    _require_platform_model_config_scope(scope)
    return await bridge.test_model_config(
        payload.model_dump(exclude_none=True, exclude_defaults=True)
    )


@router.post("/admin/run-observer/model-config/deepseek-balance")
async def read_admin_deepseek_balance(
    payload: ModelConfigRequest,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    _require_platform_model_config_scope(scope)
    return await bridge.get_deepseek_balance(
        payload.model_dump(exclude_none=True, exclude_defaults=True)
    )


@router.get("/admin/run-observer/incidents")
async def read_admin_incidents(
    page: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
    status: str = Query("", max_length=64),
    severity: str = Query("", max_length=128),
    sourceSystem: str = Query("", max_length=64),
    environment: str = Query("", max_length=32),
    component: str = Query("", max_length=128),
    kind: str = Query("", max_length=128),
    tenantId: str = Query("", max_length=64),
    keyword: str = Query("", max_length=128),
    dateFrom: str = Query("", max_length=64),
    dateTo: str = Query("", max_length=64),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    query: dict[str, Any] = {
        "page": page,
        "pageSize": pageSize,
        "status": status,
        "severity": severity,
        "sourceSystem": sourceSystem,
        "environment": environment,
        "component": component,
        "kind": kind,
        "keyword": keyword,
        "dateFrom": dateFrom,
        "dateTo": dateTo,
    }
    if scope.is_global or scope.is_legacy_all:
        if tenantId:
            query["tenantId"] = tenantId
    else:
        if not scope.tenant_id:
            raise HTTPException(status_code=403, detail="当前管理员缺少租户数据范围。")
        query["tenantId"] = scope.tenant_id
    payload = await bridge.list_incidents(query)
    return _adapt_incident_list(payload, _incident_codec_secret())


@router.get("/admin/run-observer/incidents/{incident_id}")
async def read_admin_incident_detail(
    incident_id: str,
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    _, payload = await _read_scoped_incident(incident_id, scope)
    return _adapt_incident_detail(payload, _incident_codec_secret())


@router.post("/admin/run-observer/incidents/{incident_id}/reanalyze")
async def reanalyze_admin_incident(
    incident_id: str,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    key, _ = await _read_scoped_incident(incident_id, scope)
    payload = await bridge.retry_incident_analysis(
        key.source_system,
        key.environment,
        key.scope_kind,
        key.scope_id,
        key.fingerprint,
    )
    return {
        "ok": payload.get("ok") is not False,
        "analysis": _adapt_analysis(payload.get("analysis")),
    }


@router.post("/admin/run-observer/incidents/{incident_id}/assistant")
async def ask_admin_incident_assistant(
    incident_id: str,
    payload: AssistantQuestion,
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> dict[str, Any]:
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="请输入与当前系统异常相关的问题。")
    key, _ = await _read_scoped_incident(incident_id, scope)
    response = await bridge.ask_incident_assistant(
        key.source_system,
        key.environment,
        key.scope_kind,
        key.scope_id,
        key.fingerprint,
        question,
    )
    return {
        "ok": response.get("ok") is not False,
        "answer": _adapt_answer(response.get("answer")),
    }


@router.post("/run-observer/v1/source-agent-authorizations/approve")
async def approve_source_agent_authorization(
    payload: SourceAgentAuthorizationRequest,
    scope: DataScope = Depends(require_portal_data_scope),
) -> dict[str, Any]:
    """由当前 TOS 登录用户批准一个最小权限的本机 Agent 连接。"""

    signing_key = str(getattr(bridge, "source_agent_token", "") or "")
    if scope.tenant_id:
        scope_kind: Literal["tenant", "owner", "instance"] = "tenant"
        scope_id = scope.tenant_id
    else:
        # 本机兼容模式没有 Java 租户身份，只允许沿用现有本机范围；
        # 页面不展示、也不要求用户填写这两个实现字段。
        scope_kind = payload.requestedScopeKind or "instance"
        scope_id = payload.requestedScopeId or "tos-local"
    try:
        code, claims = issue_source_agent_authorization_code(
            signing_key,
            payload,
            source_system=str(getattr(bridge, "source_system", "tos") or "tos"),
            environment=str(getattr(bridge, "environment", "local") or "local"),
            scope_kind=scope_kind,
            scope_id=scope_id,
        )
    except SourceAgentAuthorizationError as exc:
        status_code = 503 if "signing key" in str(exc) else 400
        raise HTTPException(status_code=status_code, detail=str(exc)) from exc
    return {
        "authorizationCode": code,
        "state": claims.state,
        "redirectUri": claims.redirectUri,
        "expiresAt": claims.expiresAt,
    }


@router.post("/run-observer/v1/source-agent-authorizations/exchange")
async def exchange_source_agent_authorization(
    payload: SourceAgentAuthorizationExchange,
) -> dict[str, Any]:
    """公开的 PKCE 兑换点；不接受账号 Cookie，也不会返回服务器根密钥。"""

    signing_key = str(getattr(bridge, "source_agent_token", "") or "")
    try:
        credential, claims = exchange_source_agent_authorization_code(
            signing_key,
            payload,
        )
    except SourceAgentAuthorizationError as exc:
        status_code = 503 if "signing key" in str(exc) else 400
        raise HTTPException(status_code=status_code, detail=str(exc)) from exc
    return {
        "credential": credential,
        "agentId": claims.agentId,
        "sourceSystem": claims.sourceSystem,
        "environment": claims.environment,
        "scopeKind": claims.scopeKind,
        "scopeId": claims.scopeId,
        "expiresAt": claims.expiresAt,
    }


@router.post("/run-observer/v1/source-agents/register")
async def proxy_source_agent_registration(
    registration: SourceAgentRegistration,
    authorization: SourceAgentProxyAuthorization = Depends(
        require_source_agent_proxy_token
    ),
) -> dict[str, Any]:
    _require_source_agent_registration(authorization, registration)
    return await bridge.register_source_agent(
        registration.model_dump(mode="json"), credential=authorization.bearer
    )


@router.get("/run-observer/v1/source-investigations/poll")
async def proxy_source_investigation_poll(
    agentId: str = Query(min_length=1, max_length=128),
    waitSeconds: float = Query(20, ge=0, le=25),
    authorization: SourceAgentProxyAuthorization = Depends(
        require_source_agent_proxy_token
    ),
) -> dict[str, Any]:
    _require_source_agent_id(authorization, agentId)
    payload = await bridge.poll_source_investigations_as_agent(
        {"agentId": agentId, "waitSeconds": waitSeconds},
        credential=authorization.bearer,
    )
    job = _mapping(payload.get("job"))
    if job:
        lease_id = _text(job.get("leaseId"))
        files = job.get("evidenceFiles")
        if isinstance(files, list):
            job["evidenceFiles"] = [
                {
                    **_mapping(item),
                    "downloadPath": (
                        f"/api/run-observer/v1/source-investigations/"
                        f"{quote(_text(job.get('jobId')), safe='')}/evidence-files/"
                        f"{quote(_text(_mapping(item).get('fileId')), safe='')}/download"
                    ),
                    "requiredHeaders": {
                        "X-LuenThai-Agent-Id": agentId,
                        "X-LuenThai-Job-Lease": lease_id,
                    },
                }
                for item in files
                if isinstance(item, dict)
            ]
        payload["job"] = job
    return payload


@router.post(
    "/run-observer/v1/source-investigations/{job_id}/heartbeat",
)
async def proxy_source_investigation_heartbeat(
    heartbeat: SourceInvestigationHeartbeat,
    job_id: str = ApiPath(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    ),
    authorization: SourceAgentProxyAuthorization = Depends(
        require_source_agent_proxy_token
    ),
) -> dict[str, Any]:
    _require_source_agent_id(authorization, heartbeat.agentId)
    return await bridge.heartbeat_source_investigation_as_agent(
        job_id,
        heartbeat.model_dump(mode="json"),
        credential=authorization.bearer,
    )


@router.post(
    "/run-observer/v1/source-investigations/{job_id}/complete",
)
async def proxy_source_investigation_completion(
    completion: SourceInvestigationCompletion,
    job_id: str = ApiPath(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    ),
    authorization: SourceAgentProxyAuthorization = Depends(
        require_source_agent_proxy_token
    ),
) -> dict[str, Any]:
    _require_source_agent_id(authorization, completion.agentId)
    result = await bridge.complete_source_investigation_as_agent(
        job_id,
        completion.model_dump(mode="json"),
        credential=authorization.bearer,
    )
    if completion.outcome == "completed" and result.get("duplicate") is not True:
        try:
            detail = await bridge.get_source_investigation(job_id)
            await publish_source_review_ready(_mapping(detail.get("job")))
        except Exception:
            # The durable pending review remains visible even if the optional
            # personal notification channel is temporarily unavailable.
            pass
    return result


@router.get(
    "/run-observer/v1/source-investigations/{job_id}/evidence-files/{file_id}/download",
)
async def download_source_investigation_evidence_file(
    job_id: str = ApiPath(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    ),
    file_id: str = ApiPath(pattern=r"^[1-9][0-9]{0,18}$"),
    agent_id: str = Header(
        alias="X-LuenThai-Agent-Id", min_length=1, max_length=128
    ),
    lease_id: str = Header(
        alias="X-LuenThai-Job-Lease", min_length=1, max_length=128
    ),
    authorization: SourceAgentProxyAuthorization = Depends(
        require_source_agent_proxy_token
    ),
) -> StreamingResponse:
    _require_source_agent_id(authorization, agent_id)
    access = SourceInvestigationEvidenceFileAccess(
        agentId=agent_id, leaseId=lease_id
    )
    authorized = await bridge.authorize_source_investigation_file_as_agent(
        job_id,
        file_id,
        access.model_dump(mode="json"),
        credential=authorization.bearer,
    )
    if authorized.get("authorized") is not True:
        raise HTTPException(status_code=403, detail="Evidence file access was not authorized.")
    row = get_automation_run_file(int(file_id), scope=None)
    if not row or _text(row.get("run_id")) != _text(authorized.get("runId")):
        raise HTTPException(status_code=404, detail="Evidence file was not found for this analysis.")
    metadata = _mapping(authorized.get("file"))
    expected_hash = _text(metadata.get("sha256"))
    if expected_hash and expected_hash != _text(row.get("sha256")):
        raise HTTPException(status_code=409, detail="Evidence file changed after the analysis was queued.")
    maximum_bytes = max(
        1_048_576,
        min(
            1_073_741_824,
            int(os.getenv("RUN_OBSERVER_SOURCE_FILE_MAX_BYTES", str(100 * 1024 * 1024))),
        ),
    )
    if int(row.get("file_size") or 0) > maximum_bytes:
        raise HTTPException(status_code=413, detail="Evidence file exceeds the Agent analysis limit.")
    try:
        response = get_object_response(
            _text(row.get("bucket")), _text(row.get("object_key"))
        )
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Evidence file is temporarily unavailable.") from exc
    filename = _text(row.get("original_filename")) or f"analysis-file-{file_id}"
    ascii_name = filename.encode("ascii", errors="ignore").decode("ascii").strip() or f"analysis-file-{file_id}"
    close_callback = getattr(response, "close", None)
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=_text(row.get("content_type")) or "application/octet-stream",
        headers={
            "Content-Disposition": (
                f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(filename, safe="")}'
            ),
            "Cache-Control": "no-store",
        },
        background=BackgroundTask(close_callback) if callable(close_callback) else None,
    )


def _require_source_agent_registration(
    authorization: SourceAgentProxyAuthorization,
    registration: SourceAgentRegistration,
) -> None:
    try:
        authorization.require_registration(registration)
    except SourceAgentCredentialError as exc:
        raise HTTPException(
            status_code=403,
            detail="Source agent credential does not authorize this registration.",
        ) from exc


def _require_source_agent_id(
    authorization: SourceAgentProxyAuthorization,
    agent_id: str,
) -> None:
    try:
        authorization.require_agent_id(agent_id)
    except SourceAgentCredentialError as exc:
        raise HTTPException(
            status_code=403,
            detail="Source agent credential does not authorize this agent.",
        ) from exc


@router.get("/admin/run-observer/source-investigations")
async def read_admin_source_investigations(
    page: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
    sourceSystem: str = Query("", max_length=64),
    environment: str = Query("", max_length=64),
    module: str = Query("", max_length=128),
    status: str = Query("", max_length=32),
    reviewStatus: str = Query("", max_length=32),
    subjectKind: str = Query("", max_length=16),
    runId: str = Query("", max_length=128),
    canonicalRunKey: str = Query("", pattern=r"^$|^[a-f0-9]{64}$"),
    incidentId: str = Query("", max_length=2048),
    fingerprint: str = Query("", max_length=256),
    dateFrom: str = Query("", max_length=64),
    dateTo: str = Query("", max_length=64),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    query: dict[str, Any] = {
        "page": page,
        "pageSize": pageSize,
        "sourceSystem": sourceSystem,
        "environment": environment,
        "module": module,
        "status": status,
        "reviewStatus": reviewStatus,
        "subjectKind": subjectKind,
        "runId": runId,
        "canonicalRunKey": canonicalRunKey,
        "fingerprint": fingerprint,
        "dateFrom": dateFrom,
        "dateTo": dateTo,
    }
    if subjectKind == "incident" and incidentId:
        key, incident_payload = await _read_scoped_incident(incidentId, scope)
        incident = _mapping(incident_payload.get("incident"))
        query.update({
            "sourceSystem": key.source_system,
            "environment": key.environment,
            "module": _text(incident.get("component")),
            "scopeKind": key.scope_kind,
            "scopeId": key.scope_id,
            "fingerprint": key.fingerprint,
        })
    elif (scope.is_global or scope.is_legacy_all) and canonicalRunKey:
        run_payload = await _read_scoped_run_by_key(canonicalRunKey, scope)
        run = _mapping(run_payload.get("run"))
        query.update({
            "sourceSystem": _text(run.get("sourceSystem")),
            "environment": _text(run.get("environment")),
            "module": _text(run.get("moduleId")),
            "runId": _text(run.get("runId")),
            "scopeKind": _text(run.get("scopeKind")),
            "scopeId": _text(run.get("scopeId")),
        })
    elif not (scope.is_global or scope.is_legacy_all):
        if not scope.tenant_id:
            raise HTTPException(status_code=403, detail="当前管理员缺少租户数据范围。")
        query.update({"scopeKind": "tenant", "scopeId": scope.tenant_id})
    payload = await bridge.list_source_investigations(query)
    raw_items = payload.get("items")
    items = raw_items if isinstance(raw_items, list) else []
    return {
        "ok": payload.get("ok") is not False,
        "items": [_adapt_source_investigation_job(item) for item in items],
        "total": max(0, _integer(payload.get("total"), len(items))),
        "page": max(1, _integer(payload.get("page"), page)),
        "pageSize": max(1, _integer(payload.get("pageSize"), pageSize)),
    }


@router.post("/admin/run-observer/source-investigations/project-run/{canonical_run_key}")
async def project_admin_run_source_investigation(
    payload: SourceInvestigationProjectionRequest,
    canonical_run_key: str = ApiPath(pattern=r"^[a-f0-9]{64}$"),
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> dict[str, Any]:
    # The canonical key is resolved against Observer and checked against the
    # authenticated administrator scope before any job is created. Browser
    # supplied source/environment/module/scope fields are intentionally absent.
    await _read_scoped_run_by_key(canonical_run_key, scope)
    result = await bridge.project_run_source_investigation(
        canonical_run_key, payload.analysisId
    )
    return {
        "ok": result.get("ok") is not False,
        "created": result.get("created") is True,
        "job": _adapt_source_investigation_job(result.get("job")),
    }


@router.post("/admin/run-observer/source-investigations/project-incident/{incident_id}")
async def project_admin_incident_source_investigation(
    payload: SourceInvestigationProjectionRequest,
    incident_id: str,
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> dict[str, Any]:
    # Signed incidentId is decoded and re-read from Observer; no caller-defined
    # scope is forwarded to the projector.
    key, _ = await _read_scoped_incident(incident_id, scope)
    result = await bridge.project_incident_source_investigation(
        source_system=key.source_system,
        environment=key.environment,
        scope_kind=key.scope_kind,
        scope_id=key.scope_id,
        fingerprint=key.fingerprint,
        analysis_id=payload.analysisId,
    )
    return {
        "ok": result.get("ok") is not False,
        "created": result.get("created") is True,
        "job": _adapt_source_investigation_job(result.get("job")),
    }


@router.get("/admin/run-observer/source-investigations/{job_id}")
async def read_admin_source_investigation_detail(
    job_id: str,
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    payload = await _read_scoped_source_investigation(job_id, scope)
    events = payload.get("events")
    return {
        "ok": payload.get("ok") is not False,
        "job": _adapt_source_investigation_job(payload.get("job")),
        "events": [
            _adapt_source_investigation_event(item)
            for item in events
            if isinstance(item, dict)
        ] if isinstance(events, list) else [],
    }


@router.post("/admin/run-observer/source-investigations/{job_id}/cancel")
async def cancel_admin_source_investigation(
    job_id: str,
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> dict[str, Any]:
    await _read_scoped_source_investigation(job_id, scope)
    payload = await bridge.cancel_source_investigation(job_id)
    return {
        "ok": payload.get("ok") is not False,
        "changed": payload.get("changed") is True,
        "job": _adapt_source_investigation_job(payload.get("job")),
    }


@router.post("/admin/run-observer/source-investigations/{job_id}/retry")
async def retry_admin_source_investigation(
    job_id: str,
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> dict[str, Any]:
    await _read_scoped_source_investigation(job_id, scope)
    payload = await bridge.retry_source_investigation(job_id)
    return {
        "ok": payload.get("ok") is not False,
        "job": _adapt_source_investigation_job(payload.get("job")),
    }


@router.post("/admin/run-observer/source-investigations/{job_id}/review")
async def review_admin_source_investigation(
    payload: SourceInvestigationReviewRequest,
    job_id: str,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    await _read_scoped_source_investigation(job_id, scope)
    actor_id = scope.user_id or "legacy-local-admin"
    result = await bridge.review_source_investigation(
        job_id,
        {
            "decision": payload.decision,
            "actorId": actor_id,
            "actorName": scope.username,
            "note": payload.note,
        },
    )
    return {
        "ok": result.get("ok") is not False,
        "job": _adapt_source_investigation_job(result.get("job")),
    }


@router.get("/admin/run-observer/runs")
async def read_admin_runs(
    page: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
    status: str = Query(""),
    sourceSystem: str = Query(""),
    environment: str = Query("", max_length=64),
    moduleId: str = Query(""),
    outcomeCategory: str = Query(""),
    businessStatus: str = Query(""),
    keyword: str = Query(""),
    ownerUserId: str = Query("", max_length=128),
    ownerName: str = Query("", max_length=128),
    instanceId: str = Query("", max_length=128),
    deviceId: str = Query("", max_length=128),
    workspaceId: str = Query("", max_length=128),
    dateFrom: str = Query(""),
    dateTo: str = Query(""),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    query: dict[str, Any] = {
        "page": page,
        "pageSize": pageSize,
        "status": status,
        "sourceSystem": sourceSystem,
        "environment": environment,
        "moduleId": moduleId,
        "outcomeCategory": outcomeCategory,
        "businessStatus": businessStatus,
        "keyword": keyword,
        "ownerUserId": ownerUserId,
        "ownerName": ownerName,
        "instanceId": instanceId,
        "deviceId": deviceId,
        "workspaceId": workspaceId,
        "dateFrom": dateFrom,
        "dateTo": dateTo,
    }
    if not (scope.is_global or scope.is_legacy_all):
        query["tenantId"] = scope.tenant_id or ""
    return await bridge.list_runs(query)


@router.post("/admin/run-observer/assistant")
async def ask_global_run_monitor_assistant(
    payload: GlobalMonitorQuestion,
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="请输入要查询的用户运行情况。")
    tenant_id = scope.tenant_id or os.getenv(
        "RUN_OBSERVER_LEGACY_TENANT_ID", "legacy-local"
    ).strip()
    if not tenant_id:
        raise HTTPException(status_code=503, detail="本机监控租户标识尚未配置。")
    return await bridge.answer_global_monitor(
        {
            "tenantId": tenant_id,
            "requesterUserId": scope.user_id or "legacy-local-admin",
            "requesterName": scope.username,
            "question": question,
            "userId": payload.userId.strip(),
            "deviceId": payload.deviceId.strip(),
            "workspaceId": payload.workspaceId.strip(),
            "dateFrom": payload.dateFrom.astimezone(timezone.utc).isoformat()
            if payload.dateFrom
            else "",
            "dateTo": payload.dateTo.astimezone(timezone.utc).isoformat()
            if payload.dateTo
            else "",
        }
    )


@router.get("/admin/run-observer/monitor/analysis")
async def read_global_run_monitor_analysis(
    subjectUserId: str = Query("", max_length=128),
    deviceId: str = Query("", max_length=128),
    workspaceId: str = Query("", max_length=128),
    dateFrom: datetime | None = Query(None),
    dateTo: datetime | None = Query(None),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    if any(value is not None and value.tzinfo is None for value in (dateFrom, dateTo)):
        raise HTTPException(status_code=400, detail="monitor dates must include a timezone")
    if dateFrom and dateTo and dateFrom > dateTo:
        raise HTTPException(status_code=400, detail="dateFrom must not be after dateTo")
    tenant_id, _, _ = _trusted_monitor_identity(scope)
    return await bridge.analyze_global_monitor(
        {
            "tenantId": tenant_id,
            "subjectUserId": subjectUserId.strip(),
            "deviceId": deviceId.strip(),
            "workspaceId": workspaceId.strip(),
            "dateFrom": dateFrom.astimezone(timezone.utc).isoformat()
            if dateFrom
            else "",
            "dateTo": dateTo.astimezone(timezone.utc).isoformat() if dateTo else "",
        }
    )


@router.get("/admin/run-observer/monitor/conversations")
async def read_monitor_conversations(
    subjectUserId: str = Query("", max_length=128),
    includeArchived: bool = Query(False),
    page: int = Query(1, ge=1),
    pageSize: int = Query(50, ge=1, le=100),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    tenant_id, requester_user_id, _ = _trusted_monitor_identity(scope)
    return await bridge.list_monitor_conversations(
        {
            "tenantId": tenant_id,
            "requesterUserId": requester_user_id,
            "subjectUserId": subjectUserId.strip(),
            "includeArchived": includeArchived,
            "page": page,
            "pageSize": pageSize,
        }
    )


@router.post("/admin/run-observer/monitor/conversations")
async def create_monitor_conversation(
    payload: MonitorConversationCreate,
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    tenant_id, requester_user_id, requester_name = _trusted_monitor_identity(scope)
    return await bridge.create_monitor_conversation(
        {
            "tenantId": tenant_id,
            "requesterUserId": requester_user_id,
            "requesterName": requester_name,
            "subjectUserId": (payload.subjectUserId or "").strip(),
            "title": payload.title.strip(),
        }
    )


@router.post("/admin/run-observer/monitor/conversations/{conversation_id}:archive")
async def archive_monitor_conversation(
    conversation_id: UUID,
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    tenant_id, requester_user_id, _ = _trusted_monitor_identity(scope)
    return await bridge.archive_monitor_conversation(
        str(conversation_id),
        {
            "tenantId": tenant_id,
            "requesterUserId": requester_user_id,
        },
    )


@router.get("/admin/run-observer/monitor/conversations/{conversation_id}/turns")
async def read_monitor_conversation_turns(
    conversation_id: UUID,
    page: int = Query(1, ge=1),
    pageSize: int = Query(100, ge=1, le=200),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    tenant_id, requester_user_id, _ = _trusted_monitor_identity(scope)
    return await bridge.list_monitor_conversation_turns(
        str(conversation_id),
        {
            "tenantId": tenant_id,
            "requesterUserId": requester_user_id,
            "page": page,
            "pageSize": pageSize,
        },
    )


@router.post(
    "/admin/run-observer/monitor/conversations/{conversation_id}/turns:ask"
)
async def ask_monitor_conversation(
    payload: MonitorConversationAsk,
    conversation_id: UUID,
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    tenant_id, requester_user_id, requester_name = _trusted_monitor_identity(scope)
    return await bridge.ask_monitor_conversation(
        str(conversation_id),
        {
            "tenantId": tenant_id,
            "requesterUserId": requester_user_id,
            "requesterName": requester_name,
            # 只能由可信身份范围推导，浏览器请求模型不暴露此字段。
            "allowEvidence": (
                scope.is_legacy_all
                or RUN_MONITOR_EVIDENCE_PERMISSION in scope.permissions
            ),
            "question": payload.question.strip(),
            "deviceId": payload.deviceId.strip(),
            "workspaceId": payload.workspaceId.strip(),
            "dateFrom": payload.dateFrom.astimezone(timezone.utc).isoformat()
            if payload.dateFrom
            else "",
            "dateTo": payload.dateTo.astimezone(timezone.utc).isoformat()
            if payload.dateTo
            else "",
        },
    )


@router.post(
    "/admin/run-observer/monitor/conversations/{conversation_id}/turn-runs",
    status_code=202,
)
async def start_monitor_conversation_turn_run(
    payload: MonitorConversationAsk,
    conversation_id: UUID,
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    tenant_id, requester_user_id, requester_name = _trusted_monitor_identity(scope)
    return await bridge.start_monitor_conversation_turn_run(
        str(conversation_id),
        {
            "tenantId": tenant_id,
            "requesterUserId": requester_user_id,
            "requesterName": requester_name,
            # 浏览器只能提交问题与筛选条件，证据权限始终由可信身份决定。
            "allowEvidence": (
                scope.is_legacy_all
                or RUN_MONITOR_EVIDENCE_PERMISSION in scope.permissions
            ),
            "question": payload.question.strip(),
            "deviceId": payload.deviceId.strip(),
            "workspaceId": payload.workspaceId.strip(),
            "dateFrom": payload.dateFrom.astimezone(timezone.utc).isoformat()
            if payload.dateFrom
            else "",
            "dateTo": payload.dateTo.astimezone(timezone.utc).isoformat()
            if payload.dateTo
            else "",
        },
    )


@router.get(
    "/admin/run-observer/monitor/conversations/{conversation_id}"
    "/turn-runs/{turn_run_id}/events"
)
async def stream_monitor_conversation_turn_run_events(
    conversation_id: UUID,
    turn_run_id: UUID,
    afterSeq: int = Query(0, ge=0),
    last_event_id: str | None = Header(
        default=None, alias="Last-Event-ID", max_length=512
    ),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> StreamingResponse:
    tenant_id, requester_user_id, _ = _trusted_monitor_identity(scope)
    return StreamingResponse(
        bridge.stream_monitor_conversation_turn_run_events(
            str(conversation_id),
            str(turn_run_id),
            {
                "tenantId": tenant_id,
                "requesterUserId": requester_user_id,
                "afterSeq": afterSeq,
            },
            last_event_id=(last_event_id or "").strip(),
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/admin/run-observer/evidence-requests")
async def request_global_run_monitor_evidence(
    payload: GlobalMonitorEvidenceRequest,
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> dict[str, Any]:
    tenant_id = scope.tenant_id or os.getenv(
        "RUN_OBSERVER_LEGACY_TENANT_ID", "legacy-local"
    ).strip()
    if not tenant_id:
        raise HTTPException(status_code=503, detail="本机监控租户标识尚未配置。")
    return await bridge.request_global_monitor_evidence(
        {
            "tenantId": tenant_id,
            "canonicalRunKey": payload.canonicalRunKey,
            "userId": payload.userId.strip(),
            "requesterUserId": scope.user_id or "legacy-local-admin",
            "requesterName": scope.username,
            "purpose": payload.purpose.strip(),
            "component": payload.component.strip(),
            "query": payload.query.strip(),
            "maxLines": payload.maxLines,
            "maxBytes": payload.maxBytes,
        }
    )


@router.get(
    "/admin/run-observer/monitor/users/{subject_user_id}"
    "/evidence-requests/{request_id}/error-log"
)
async def download_monitor_error_log(
    request: Request,
    subject_user_id: str = ApiPath(min_length=1, max_length=128),
    request_id: str = ApiPath(
        pattern=(
            r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-"
            r"[0-9a-f]{4}-[0-9a-f]{12}$"
        )
    ),
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> Response:
    if request.query_params:
        raise HTTPException(
            status_code=400,
            detail=ERROR_LOG_EXPORT_ERROR_DETAILS[400],
        )
    tenant_id, requester_user_id, requester_name = _trusted_monitor_identity(scope)
    try:
        payload = await bridge.authorize_monitor_error_log_export(
            request_id,
            {
                "tenantId": tenant_id,
                "requesterUserId": requester_user_id,
                "requesterName": requester_name,
                "subjectUserId": subject_user_id,
            },
        )
    except HTTPException as exc:
        raise _safe_error_log_export_error(exc) from exc

    try:
        filename, content = _validated_error_log_export(payload)
    except (TypeError, ValueError, UnicodeError) as exc:
        raise HTTPException(
            status_code=503,
            detail=ERROR_LOG_EXPORT_ERROR_DETAILS[503],
        ) from exc
    return Response(
        content=content,
        headers={
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get(
    "/admin/run-observer/monitor/users/{subject_user_id}"
    "/evidence-requests/{request_id}/log-file"
)
async def download_monitor_log_file(
    request: Request,
    subject_user_id: str = ApiPath(min_length=1, max_length=128),
    request_id: str = ApiPath(
        pattern=(
            r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-"
            r"[0-9a-f]{4}-[0-9a-f]{12}$"
        )
    ),
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> Response:
    if request.query_params:
        raise HTTPException(
            status_code=400,
            detail=LOG_FILE_EXPORT_ERROR_DETAILS[400],
        )
    tenant_id, requester_user_id, requester_name = _trusted_monitor_identity(scope)
    try:
        payload = await bridge.authorize_monitor_log_file_export(
            request_id,
            {
                "tenantId": tenant_id,
                "requesterUserId": requester_user_id,
                "requesterName": requester_name,
                "subjectUserId": subject_user_id,
            },
        )
    except HTTPException as exc:
        raise _safe_log_file_export_error(exc) from exc

    try:
        filename, content, truncated = _validated_log_file_export(
            payload, expected_request_id=request_id
        )
    except (TypeError, ValueError, UnicodeError) as exc:
        raise HTTPException(
            status_code=503,
            detail=LOG_FILE_EXPORT_ERROR_DETAILS[503],
        ) from exc
    return Response(
        content=content,
        headers={
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": _hardened_attachment_content_disposition(filename),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-TOS-Log-Truncated": "true" if truncated else "false",
        },
    )


@router.get("/admin/run-observer/runs/{source_system}/{environment}/{run_id}")
async def read_admin_run_detail(
    source_system: str,
    environment: str,
    run_id: str,
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    return await _read_scoped_run(source_system, environment, run_id, scope)


@router.get("/admin/run-observer/runs/by-key/{canonical_run_key}")
async def read_admin_run_detail_by_key(
    canonical_run_key: str = ApiPath(pattern=r"^[a-f0-9]{64}$"),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    return await _read_scoped_run_by_key(canonical_run_key, scope)


@router.post("/admin/run-observer/runs/by-key/{canonical_run_key}/business-follow-up")
async def update_admin_business_follow_up(
    payload: BusinessFollowUpRequest,
    canonical_run_key: str = ApiPath(pattern=r"^[a-f0-9]{64}$"),
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    detail = await _read_scoped_run_by_key(canonical_run_key, scope)
    run = _mapping(detail.get("run"))
    if _text(run.get("outcomeCategory")) != "business_incomplete":
        raise HTTPException(status_code=409, detail="该记录不是业务待处理事项")
    actor_id = scope.user_id or "legacy-local-admin"
    return await bridge.update_business_follow_up_by_key(
        canonical_run_key,
        {
            "status": payload.status,
            "actorId": actor_id,
            "actorName": scope.username,
            "note": payload.note.strip(),
        },
    )


@router.post("/admin/run-observer/runs/{source_system}/{environment}/{run_id}/analysis-retry")
async def retry_admin_run_analysis(
    source_system: str,
    environment: str,
    run_id: str,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    await _read_scoped_run(source_system, environment, run_id, scope)
    return await bridge.retry_analysis(source_system, environment, run_id)


@router.post("/admin/run-observer/runs/by-key/{canonical_run_key}/analysis-retry")
async def retry_admin_run_analysis_by_key(
    canonical_run_key: str = ApiPath(pattern=r"^[a-f0-9]{64}$"),
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, Any]:
    await _read_scoped_run_by_key(canonical_run_key, scope)
    return await bridge.retry_analysis_by_key(canonical_run_key)


@router.post("/admin/run-observer/runs/{source_system}/{environment}/{run_id}/assistant")
async def ask_admin_run_assistant(
    source_system: str,
    environment: str,
    run_id: str,
    payload: AssistantQuestion,
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> dict[str, Any]:
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="请输入与当前运行相关的问题。")
    await _read_scoped_run(source_system, environment, run_id, scope)
    return await bridge.ask_assistant(source_system, environment, run_id, question)


@router.post("/admin/run-observer/runs/by-key/{canonical_run_key}/assistant")
async def ask_admin_run_assistant_by_key(
    payload: AssistantQuestion,
    canonical_run_key: str = ApiPath(pattern=r"^[a-f0-9]{64}$"),
    scope: DataScope = Depends(require_run_evidence_data_scope),
) -> dict[str, Any]:
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="请输入与当前运行相关的问题。")
    await _read_scoped_run_by_key(canonical_run_key, scope)
    return await bridge.ask_assistant_by_key(canonical_run_key, question)


@router.get("/admin/run-observer/daily/{summary_date}")
async def read_admin_daily(
    summary_date: date,
    sourceSystem: str = Query(""),
    force: bool = Query(False),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> dict[str, Any]:
    query: dict[str, Any] = {"sourceSystem": sourceSystem, "force": str(force).lower()}
    if not (scope.is_global or scope.is_legacy_all):
        query["tenantId"] = scope.tenant_id or ""
    return await bridge.get_daily(summary_date.isoformat(), query)


@router.get("/admin/run-observer/stream")
async def stream_admin_runs(
    sourceSystem: str = Query(""),
    scope: DataScope = Depends(require_run_monitor_data_scope),
) -> StreamingResponse:
    query: dict[str, Any] = {"sourceSystem": sourceSystem}
    if not (scope.is_global or scope.is_legacy_all):
        query["tenantId"] = scope.tenant_id or ""
    return StreamingResponse(
        bridge.stream(query),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
