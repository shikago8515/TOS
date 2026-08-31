from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Protocol
from uuid import UUID, uuid4

from .config import Settings
from .evidence_broker import EvidenceBrokerError
from .evidence_contracts import (
    EVIDENCE_RESPONSE_MAX_BYTES,
    LOG_FILE_ATTACHMENT_MAX_BYTES,
    EvidenceRequestSpec,
    EvidenceResponseEnvelope,
    HelperRegistration,
)
from .redaction import redact_text
from .store import MySqlConnectionPool


_TERMINAL_STATUSES = {"fulfilled", "unavailable", "denied", "failed", "expired"}
HELPER_RUNTIME_SOURCE_ID = "helper.runtime"
HELPER_RUNTIME_COMPONENT = "helper-runtime"
ERROR_DIAGNOSTICS_SOURCE_ID = "electron.diagnostics"
ERROR_DIAGNOSTICS_COMPONENT = "electron-main"
TRUSTED_BINDING_SCOPE_MARKER = "trusted-device-binding-v1"
_AUTOMATION_LOGICAL_SOURCE = re.compile(
    r"^automation\.([A-Za-z0-9][A-Za-z0-9._-]{0,95})$"
)
_DYNAMIC_LOCAL_LOG_SOURCE = re.compile(r"^automation\.local-log-([a-f0-9]{64})$")
_OPAQUE_LEGACY_LOG_FILENAME = re.compile(r"^tos-log-[a-f0-9]{64}\.log$")
_FIXED_ERROR_LOG_SOURCES: dict[str, tuple[str, str, str]] = {
    ERROR_DIAGNOSTICS_SOURCE_ID: (
        ERROR_DIAGNOSTICS_COMPONENT,
        "jsonl",
        "TOS desktop diagnostics errors",
    ),
    "electron.backend": ("backend", "text", "TOS desktop backend errors"),
    "tos.backend": ("tms-backend", "text", "TOS API backend errors"),
    "automation.launcher": (
        "automation-launcher",
        "text",
        "TOS automation launcher errors",
    ),
}
LOG_FILE_EXPORT_SOURCE_IDS: tuple[str, ...] = (
    "automation.launcher",
    "automation.dispatch-automation",
    "automation.microsoft-login-n8n-demo",
    "automation.shipping-automation-demo",
)
LOG_FILE_EXPORT_SOURCE_LIMIT = 64


def is_log_file_export_source_id(value: object) -> bool:
    """Accept only a bound Helper's logical ``automation.*`` log source.

    The caller still cannot provide a local path or filename.  Exact source
    registration is revalidated separately before every request.
    """

    return _AUTOMATION_LOGICAL_SOURCE.fullmatch(str(value or "")) is not None


@dataclass(frozen=True, slots=True)
class ActiveHelperLogicalSource:
    source_id: str
    kind: str
    component: str
    label: str
    read_mode: str
    skipped_alias_of: str = ""
    attachment_eligible: bool = False


@dataclass(frozen=True, slots=True)
class ActiveHelperRuntimeSession:
    source_system: str
    environment: str
    instance_id: str
    device_id: str
    tenant_id: str
    owner_user_id: str
    workspace_id: str
    session_id: str
    started_at: datetime
    logical_sources: tuple[ActiveHelperLogicalSource, ...] = ()


@dataclass(frozen=True, slots=True)
class ErrorLogExportScope:
    """可信管理端请求的一次错误日志导出范围。"""

    request_id: str
    tenant_id: str
    requester_user_id: str
    requester_name: str
    subject_user_id: str


@dataclass(frozen=True, slots=True)
class LogFileExportScope:
    """Trusted scope for one complete redacted attachment request."""

    request_id: str
    tenant_id: str
    requester_user_id: str
    requester_name: str
    subject_user_id: str


class DurableEvidenceRepository(Protocol):
    def initialize(self) -> None: ...
    def close(self) -> None: ...
    def register(self, registration: HelperRegistration, *, now: datetime, expires_at: datetime) -> None: ...
    def resolve_registered_device(
        self,
        *,
        source_system: str,
        environment: str,
        instance_id: str,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str,
        now: datetime,
    ) -> str: ...
    def find_active_registrations(
        self,
        *,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str,
        now: datetime,
        limit: int,
    ) -> list[dict[str, Any]]: ...
    def enqueue(
        self,
        spec: EvidenceRequestSpec,
        public_request: dict[str, Any],
        *,
        now: datetime,
        expires_at: datetime,
        maximum_pending: int,
        maximum_per_helper: int,
        investigation_budget_bytes: int,
        investigation_expires_at: datetime,
    ) -> tuple[str, int]: ...
    def poll(
        self,
        helper_key: str,
        *,
        now: datetime,
        lease_expires_at: datetime,
        attachment_lease_expires_at: datetime,
        limit: int,
    ) -> list[dict[str, Any]]: ...
    def respond(
        self,
        helper_key: str,
        envelope: EvidenceResponseEnvelope,
        response: dict[str, Any],
        response_sha256: str,
        charged_bytes: int,
        *,
        now: datetime,
        response_expires_at: datetime,
        investigation_budget_bytes: int,
        investigation_expires_at: datetime,
    ) -> dict[str, Any]: ...
    def get_response(self, request_id: str, *, now: datetime) -> dict[str, Any] | None: ...
    def get_log_file_export_manifest(
        self, scope: LogFileExportScope, *, now: datetime
    ) -> dict[str, Any]: ...
    def authorize_error_log_export(
        self, scope: ErrorLogExportScope, *, now: datetime
    ) -> dict[str, Any]: ...
    def authorize_log_file_export(
        self, scope: LogFileExportScope, *, now: datetime
    ) -> dict[str, Any]: ...
    def cancel(self, request_id: str, *, now: datetime, reason: str) -> None: ...
    def cleanup(self, *, now: datetime, terminal_before: datetime, registration_before: datetime) -> dict[str, int]: ...


def evidence_helper_key(
    source_system: str,
    environment: str,
    instance_id: str,
    tenant_id: str,
    owner_user_id: str,
    device_id: str = "",
    workspace_id: str = "",
) -> str:
    values = (
        source_system,
        environment,
        instance_id,
        tenant_id,
        owner_user_id,
        device_id,
        workspace_id,
    )
    canonical = "".join(f"{len(value)}:{value}" for value in values)
    return hashlib.sha256(f"helper-evidence-v1:{canonical}".encode("utf-8")).hexdigest()


def _registration_key(registration: HelperRegistration) -> str:
    return evidence_helper_key(
        registration.source.system,
        registration.source.environment,
        registration.source.instanceId,
        registration.scope.tenantId,
        registration.scope.ownerUserId,
        registration.source.deviceId,
        registration.scope.workspaceId,
    )


def _spec_key(spec: EvidenceRequestSpec) -> str:
    return evidence_helper_key(
        spec.sourceSystem,
        spec.environment,
        spec.instanceId,
        spec.tenantId,
        spec.ownerUserId,
        spec.deviceId,
        spec.workspaceId,
    )


def _spec_candidate_keys(spec: EvidenceRequestSpec) -> tuple[str, ...]:
    """优先精确工作区；仅空工作区注册可作为同一绑定身份的回退。"""

    exact = _spec_key(spec)
    if not spec.workspaceId:
        return (exact,)
    unscoped = evidence_helper_key(
        spec.sourceSystem,
        spec.environment,
        spec.instanceId,
        spec.tenantId,
        spec.ownerUserId,
        spec.deviceId,
        "",
    )
    return (exact, unscoped)


def _registration_allows_spec(
    registration: dict[str, Any], spec: EvidenceRequestSpec
) -> bool:
    source = registration.get("source") or {}
    scope = registration.get("scope") or {}
    registered_workspace = str(scope.get("workspaceId") or "")
    base_scope_matches = (
        str(source.get("system") or "") == spec.sourceSystem
        and str(source.get("environment") or "") == spec.environment
        and str(source.get("instanceId") or "") == spec.instanceId
        and str(source.get("deviceId") or "") == spec.deviceId
        and str(scope.get("tenantId") or "") == spec.tenantId
        and str(scope.get("ownerUserId") or "") == spec.ownerUserId
        and (not registered_workspace or registered_workspace == spec.workspaceId)
    )
    if not base_scope_matches:
        return False
    if not spec.bindingSessionId:
        return True
    if not _binding_scoped_source_registered(registration, spec.component):
        return False
    binding_session = _binding_session(registration)
    if not binding_session or binding_session[0] != spec.bindingSessionId:
        return False
    requested_start = spec.timeRange.start
    if requested_start is None:
        return False
    normalized_start = (
        requested_start.replace(tzinfo=timezone.utc)
        if requested_start.tzinfo is None
        else requested_start.astimezone(timezone.utc)
    )
    return normalized_start >= binding_session[1]


def _component_registered(registration: dict[str, Any], component: str) -> bool:
    return any(
        item.get("component") == component or item.get("sourceId") == component
        for item in registration.get("logicalSources") or []
    )


def _attachment_component_registered(
    registration: dict[str, Any], component: str
) -> bool:
    """附件请求必须命中唯一且明确声明整文件能力的 canonical 来源。"""

    return any(
        source.source_id == component
        and source.attachment_eligible
        and not source.skipped_alias_of
        for source in _binding_logical_sources(registration)
    )


def _binding_session(registration: dict[str, Any]) -> tuple[str, datetime] | None:
    value = registration.get("bindingSession")
    if not isinstance(value, dict):
        return None
    if str(value.get("scopeMarker") or "") != TRUSTED_BINDING_SCOPE_MARKER:
        return None
    session_id = str(value.get("sessionId") or "")
    if len(session_id) != 64 or any(character not in "0123456789abcdef" for character in session_id):
        return None
    started_at = _parse_aware_utc(value.get("startedAt"))
    if started_at is None:
        return None
    return session_id, started_at


def _helper_runtime_source_registered(registration: dict[str, Any]) -> bool:
    matches = [
        item
        for item in registration.get("logicalSources") or []
        if isinstance(item, dict)
        and str(item.get("sourceId") or "") == HELPER_RUNTIME_SOURCE_ID
        and str(item.get("component") or "") == HELPER_RUNTIME_COMPONENT
    ]
    # 重复声明也拒绝，避免两个本地来源共享同一逻辑名称时发生歧义。
    return len(matches) == 1


def _binding_logical_sources(
    registration: dict[str, Any],
) -> tuple[ActiveHelperLogicalSource, ...]:
    """Return the unique, server-allowlisted log sources for this binding.

    Registration data is untrusted Helper input.  The returned catalogue keeps
    only exact logical contracts and never exposes a local path.  Duplicate
    source IDs are dropped entirely so a Helper cannot redirect a read by
    shadowing a trusted name.
    """

    candidates: dict[str, list[dict[str, Any]]] = {}
    for value in registration.get("logicalSources") or []:
        if not isinstance(value, dict):
            continue
        source_id = str(value.get("sourceId") or "")
        candidates.setdefault(source_id, []).append(value)

    output: list[ActiveHelperLogicalSource] = []
    runtime_rows = candidates.get(HELPER_RUNTIME_SOURCE_ID, [])
    if len(runtime_rows) == 1:
        row = runtime_rows[0]
        if str(row.get("component") or "") == HELPER_RUNTIME_COMPONENT:
            output.append(
                ActiveHelperLogicalSource(
                    source_id=HELPER_RUNTIME_SOURCE_ID,
                    kind=str(row.get("kind") or "")[:32],
                    component=HELPER_RUNTIME_COMPONENT,
                    label=str(row.get("label") or "Helper runtime")[:128],
                    read_mode="session_runtime",
                )
            )

    for source_id in sorted(candidates):
        if source_id == HELPER_RUNTIME_SOURCE_ID:
            continue
        skipped_alias_of = ""
        if source_id == "tos.backend":
            canonical_backend = candidates.get("electron.backend", [])
            canonical_contract = _FIXED_ERROR_LOG_SOURCES["electron.backend"]
            if (
                len(canonical_backend) == 1
                and str(canonical_backend[0].get("component") or "")
                == canonical_contract[0]
                and str(canonical_backend[0].get("kind") or "")
                == canonical_contract[1]
            ):
                # These two fixed IDs intentionally point at the same backend
                # file in current Helpers. Keep the alias visible in the safe
                # catalogue but mark it non-readable for this batch.
                skipped_alias_of = "electron.backend"
        rows = candidates[source_id]
        contract = _error_log_source_contract(source_id)
        if len(rows) != 1 or contract is None:
            continue
        expected_component, expected_kind, default_label = contract
        row = rows[0]
        if (
            str(row.get("component") or "") != expected_component
            or str(row.get("kind") or "") != expected_kind
        ):
            continue
        output.append(
            ActiveHelperLogicalSource(
                source_id=source_id,
                kind=expected_kind,
                component=expected_component,
                label=str(row.get("label") or default_label)[:128],
                read_mode="alias" if skipped_alias_of else "error_only",
                skipped_alias_of=skipped_alias_of,
                attachment_eligible=(
                    source_id in LOG_FILE_EXPORT_SOURCE_IDS
                    or "full-log-attachment"
                    in {
                        str(item)
                        for item in list(row.get("capabilities") or [])[:16]
                    }
                ),
            )
        )
    return tuple(output)


def _binding_scoped_source_registered(
    registration: dict[str, Any], requested_source: str
) -> bool:
    """Allow only an exact logical source designed for account sessions.

    Sources are requested by sourceId rather than a broad component alias so a
    duplicate component can never redirect an administrator request to another
    local file. Dynamic automation sources must preserve the registry contract
    `automation.<component>` and remain unique.
    """

    if requested_source in {HELPER_RUNTIME_SOURCE_ID, HELPER_RUNTIME_COMPONENT}:
        return _helper_runtime_source_registered(registration)
    expected = _error_log_source_contract(requested_source)
    if expected is None:
        return False
    expected_component, expected_kind, _label = expected
    matches = [
        item
        for item in registration.get("logicalSources") or []
        if isinstance(item, dict)
        and str(item.get("sourceId") or "") == requested_source
        and str(item.get("component") or "") == expected_component
        and str(item.get("kind") or "") == expected_kind
    ]
    return len(matches) == 1


def _error_log_source_contract(source_id: str) -> tuple[str, str, str] | None:
    fixed = _FIXED_ERROR_LOG_SOURCES.get(source_id)
    if fixed is not None:
        return fixed
    matched = _AUTOMATION_LOGICAL_SOURCE.fullmatch(source_id)
    if not matched:
        return None
    component = matched.group(1)
    return component, "text", f"TOS automation {component} errors"


def _valid_binding_session_id(value: object) -> bool:
    normalized = str(value or "")
    return len(normalized) == 64 and all(
        character in "0123456789abcdef" for character in normalized
    )


def _merge_binding_session(
    existing: dict[str, Any] | None,
    incoming: dict[str, Any],
) -> tuple[dict[str, Any], bool]:
    """同一 session 的 5 分钟心跳保留首次安全下界；换绑则标记会话变化。"""

    output = dict(incoming)
    incoming_session = _binding_session(incoming)
    existing_session = _binding_session(existing or {})
    if incoming_session and existing_session and incoming_session[0] == existing_session[0]:
        binding = dict(output.get("bindingSession") or {})
        binding["startedAt"] = existing_session[1].isoformat()
        output["bindingSession"] = binding
        return output, False
    return output, existing is not None and incoming_session != existing_session


def _parse_aware_utc(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)


def _audit_from_request(
    request: dict[str, Any], action: str, now: datetime, *, outcome: str = "", reason: str = ""
) -> dict[str, Any]:
    return {
        "auditId": str(uuid4()),
        "requestId": request["requestId"],
        "action": action,
        "tenantId": request.get("tenantId", ""),
        "requesterUserId": request.get("requesterUserId", ""),
        "requesterName": request.get("requesterName", ""),
        "subjectUserId": request.get("ownerUserId", ""),
        "deviceId": request.get("deviceId", ""),
        "workspaceId": request.get("workspaceId", ""),
        "canonicalRunKey": request.get("canonicalRunKey", ""),
        "runId": request.get("runId", ""),
        "purpose": request.get("purpose", ""),
        "component": request.get("component", ""),
        "outcome": outcome,
        "reason": reason,
        "scope": {
            "attemptId": request.get("attemptId", ""),
            "timeRange": request.get("timeRange") or {},
            "direction": request.get("direction", "both"),
            "maxLines": request.get("maxLines", 0),
            "maxBytes": request.get("maxBytes", 0),
            "queryPresent": bool(request.get("query")),
            "levels": list(request.get("levels") or []),
        },
        "occurredAt": now,
    }


def _validated_error_log_export_scope(
    request_id: str,
    *,
    tenant_id: str,
    requester_user_id: str,
    requester_name: str,
    subject_user_id: str,
) -> ErrorLogExportScope:
    try:
        canonical_request_id = str(UUID(request_id))
    except (TypeError, ValueError, AttributeError) as exc:
        raise EvidenceBrokerError("evidence_export_request_id_invalid") from exc
    if request_id != canonical_request_id:
        raise EvidenceBrokerError("evidence_export_request_id_invalid")

    values = {
        "tenant_id": tenant_id,
        "requester_user_id": requester_user_id,
        "subject_user_id": subject_user_id,
    }
    for name, value in values.items():
        if (
            not isinstance(value, str)
            or not value
            or value != value.strip()
            or len(value) > 128
            or any(character in value for character in "\r\n\0")
        ):
            raise EvidenceBrokerError(f"evidence_export_{name}_invalid")
    if (
        not isinstance(requester_name, str)
        or requester_name != requester_name.strip()
        or len(requester_name) > 128
        or any(character in requester_name for character in "\r\n\0")
    ):
        raise EvidenceBrokerError("evidence_export_requester_name_invalid")
    return ErrorLogExportScope(
        request_id=canonical_request_id,
        tenant_id=tenant_id,
        requester_user_id=requester_user_id,
        requester_name=requester_name,
        subject_user_id=subject_user_id,
    )


def _validated_log_file_export_scope(
    request_id: str,
    *,
    tenant_id: str,
    requester_user_id: str,
    requester_name: str,
    subject_user_id: str,
) -> LogFileExportScope:
    validated = _validated_error_log_export_scope(
        request_id,
        tenant_id=tenant_id,
        requester_user_id=requester_user_id,
        requester_name=requester_name,
        subject_user_id=subject_user_id,
    )
    return LogFileExportScope(
        request_id=validated.request_id,
        tenant_id=validated.tenant_id,
        requester_user_id=validated.requester_user_id,
        requester_name=validated.requester_name,
        subject_user_id=validated.subject_user_id,
    )


def _helper_response_sha256(response: dict[str, Any]) -> str:
    """Hash only the Helper-authored response, excluding server usage counters."""

    canonical = dict(response)
    canonical.pop("investigationBytesUsed", None)
    canonical.pop("investigationBytesRemaining", None)
    canonical.pop("responseExpiresAt", None)
    encoded = json.dumps(
        canonical,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _normalize_response_attachment(response: dict[str, Any]) -> dict[str, Any]:
    """Redact complete text once more before it reaches memory or MySQL."""

    evidence_value = response.get("evidence")
    if not isinstance(evidence_value, dict):
        return response
    attachment_value = evidence_value.get("attachment")
    if not isinstance(attachment_value, dict):
        return response
    content = attachment_value.get("content")
    if not isinstance(content, str):
        return response
    normalized = dict(response)
    evidence = dict(evidence_value)
    attachment = dict(attachment_value)
    safe_content = redact_text(content)
    encoded = safe_content.encode("utf-8")
    attachment.update(
        content=safe_content,
        sizeBytes=len(encoded),
        sha256=hashlib.sha256(encoded).hexdigest(),
        redacted=True,
    )
    evidence["attachment"] = attachment
    normalized["evidence"] = evidence
    line_bytes = sum(
        len(str(item.get("message") or "").encode("utf-8"))
        for item in list(evidence.get("lines") or [])
        if isinstance(item, dict)
    )
    normalized["returnedBytes"] = len(encoded) + line_bytes
    return normalized


def _attachment_charge_bytes(response: dict[str, Any]) -> int | None:
    evidence = response.get("evidence")
    attachment = evidence.get("attachment") if isinstance(evidence, dict) else None
    if not isinstance(attachment, dict) or not isinstance(attachment.get("content"), str):
        return None
    metadata_response = dict(response)
    metadata_evidence = dict(evidence)
    metadata_attachment = dict(attachment)
    metadata_attachment["content"] = ""
    metadata_evidence["attachment"] = metadata_attachment
    metadata_response["evidence"] = metadata_evidence
    metadata_bytes = len(
        json.dumps(metadata_response, ensure_ascii=False, separators=(",", ":")).encode(
            "utf-8"
        )
    )
    return int(attachment.get("sizeBytes") or 0) + metadata_bytes


def _validate_response_attachment_for_request(
    request: dict[str, Any], response: dict[str, Any]
) -> None:
    requested = request.get("attachment")
    evidence = response.get("evidence")
    attachment = evidence.get("attachment") if isinstance(evidence, dict) else None
    if attachment is None:
        if requested is not None and str(response.get("status") or "") == "fulfilled":
            raise EvidenceBrokerError("response_attachment_missing")
        return
    if not isinstance(requested, dict) or requested.get("format") != "text":
        raise EvidenceBrokerError("response_attachment_not_requested")
    source_id = str(request.get("component") or "")
    if not is_log_file_export_source_id(source_id):
        raise EvidenceBrokerError("response_attachment_source_denied")
    maximum = int(requested.get("maxBytes") or 0)
    if (
        not isinstance(attachment, dict)
        or attachment.get("redacted") is not True
        or not isinstance(attachment.get("content"), str)
        or not isinstance(attachment.get("sizeBytes"), int)
        or isinstance(attachment.get("sizeBytes"), bool)
        or int(attachment["sizeBytes"]) > maximum
        or int(attachment["sizeBytes"]) > LOG_FILE_ATTACHMENT_MAX_BYTES
    ):
        raise EvidenceBrokerError("response_attachment_invalid")


def _maximum_response_bytes(spec: EvidenceRequestSpec, remaining: int) -> int:
    """Private response cap; public maxBytes remains the small model page."""

    if spec.attachment is None:
        return min(spec.maxBytes, remaining)
    if (
        not is_log_file_export_source_id(spec.component)
        or list(spec.levels)
        or not _valid_binding_session_id(spec.bindingSessionId)
    ):
        raise EvidenceBrokerError("log_file_export_attachment_denied")
    requested = int(spec.maxBytes) + int(spec.attachment.maxBytes)
    if requested > EVIDENCE_RESPONSE_MAX_BYTES:
        raise EvidenceBrokerError("response_page_too_large")
    if requested > remaining:
        raise EvidenceBrokerError("investigation_budget_exhausted")
    return requested


def _error_log_export_audit(
    request: dict[str, Any],
    scope: ErrorLogExportScope,
    action: str,
    now: datetime,
    *,
    outcome: str,
    reason: str = "",
    line_count: int = 0,
    response_sha256: str = "",
) -> dict[str, Any]:
    requested_source_id = str(request.get("component") or "")
    exported_source_id = (
        requested_source_id
        if _error_log_source_contract(requested_source_id) is not None
        else ""
    )
    actor_request = {
        **request,
        "requesterUserId": scope.requester_user_id,
        "requesterName": scope.requester_name,
    }
    audit = _audit_from_request(
        actor_request,
        action,
        now,
        outcome=outcome,
        reason=reason,
    )
    audit["scope"].update(
        {
            "format": "log",
            "errorOnly": True,
            "sourceId": exported_source_id,
            "lineCount": max(0, int(line_count)),
            "responseSha256": response_sha256,
        }
    )
    return audit


def _log_file_export_audit(
    request: dict[str, Any],
    scope: LogFileExportScope,
    action: str,
    now: datetime,
    *,
    outcome: str,
    reason: str = "",
    size_bytes: int = 0,
    response_sha256: str = "",
) -> dict[str, Any]:
    actor_request = {
        **request,
        "requesterUserId": scope.requester_user_id,
        "requesterName": scope.requester_name,
    }
    audit = _audit_from_request(
        actor_request,
        action,
        now,
        outcome=outcome,
        reason=reason,
    )
    source_id = str(request.get("component") or "")
    audit["scope"].update(
        {
            "format": "log-file",
            "allLevels": True,
            "sourceId": source_id if is_log_file_export_source_id(source_id) else "",
            "attachmentBytes": max(0, int(size_bytes)),
            "responseSha256": response_sha256,
        }
    )
    return audit


def _build_error_log_export(
    request: dict[str, Any],
    response: dict[str, Any],
    response_sha256: str,
    *,
    responded_at: datetime,
    response_expires_at: datetime,
) -> dict[str, Any]:
    requested_source_id = str(request.get("component") or "")
    source_contract = _error_log_source_contract(requested_source_id)
    if source_contract is None:
        raise EvidenceBrokerError("evidence_export_source_denied")
    if not _valid_binding_session_id(request.get("bindingSessionId")):
        raise EvidenceBrokerError("evidence_export_binding_denied")
    if list(request.get("levels") or []) != ["error"]:
        raise EvidenceBrokerError("evidence_export_levels_denied")
    if str(response.get("requestId") or "") != str(request.get("requestId") or ""):
        raise EvidenceBrokerError("evidence_export_response_invalid")
    if str(response.get("status") or "") != "fulfilled":
        raise EvidenceBrokerError("evidence_export_not_fulfilled")
    if not response_sha256 or _helper_response_sha256(response) != response_sha256:
        raise EvidenceBrokerError("evidence_export_integrity_mismatch")

    evidence = response.get("evidence")
    if not isinstance(evidence, dict):
        raise EvidenceBrokerError("evidence_export_response_invalid")
    source = evidence.get("source")
    expected_component, expected_kind, expected_label = source_contract
    if (
        not isinstance(source, dict)
        or str(source.get("sourceId") or "") != requested_source_id
        or str(source.get("component") or "") != expected_component
        or str(source.get("kind") or "") != expected_kind
    ):
        raise EvidenceBrokerError("evidence_export_source_denied")
    raw_lines = evidence.get("lines")
    if not isinstance(raw_lines, list) or len(raw_lines) > 5000:
        raise EvidenceBrokerError("evidence_export_response_invalid")

    lines: list[dict[str, Any]] = []
    for item in raw_lines:
        if not isinstance(item, dict):
            raise EvidenceBrokerError("evidence_export_response_invalid")
        if str(item.get("sourceId") or "") != requested_source_id:
            raise EvidenceBrokerError("evidence_export_source_denied")
        if str(item.get("level") or "") != "error":
            continue
        line_number = item.get("lineNumber")
        message = item.get("message")
        if (
            not isinstance(line_number, int)
            or isinstance(line_number, bool)
            or line_number < 1
            or not isinstance(message, str)
            or len(message) > 16_384
        ):
            raise EvidenceBrokerError("evidence_export_response_invalid")
        lines.append(
            {
                "lineNumber": line_number,
                "level": "error",
                "sourceId": requested_source_id,
                # The Helper normally emits one physical line. Escape controls
                # again so an upper-layer text formatter cannot be line-forged.
                "message": message.replace("\0", "\\0").replace("\r", "\\r").replace("\n", "\\n"),
            }
        )

    returned_bytes = response.get("returnedBytes")
    if (
        not isinstance(returned_bytes, int)
        or isinstance(returned_bytes, bool)
        or returned_bytes < 0
        or returned_bytes > 2_097_152
    ):
        raise EvidenceBrokerError("evidence_export_response_invalid")
    return {
        "requestId": str(request["requestId"]),
        "subjectUserId": str(request.get("ownerUserId") or ""),
        "canonicalRunKey": str(request.get("canonicalRunKey") or ""),
        "runId": str(request.get("runId") or ""),
        "component": requested_source_id,
        "source": {
            "sourceId": requested_source_id,
            "kind": expected_kind,
            "component": expected_component,
            "label": expected_label,
        },
        "lines": lines,
        "lineCount": len(lines),
        "returnedBytes": returned_bytes,
        "hasMore": response.get("hasMore") is True,
        "sourceTruncated": evidence.get("sourceTruncated") is True,
        "responseSha256": response_sha256,
        "respondedAt": _utc(responded_at).isoformat(),
        "responseExpiresAt": _utc(response_expires_at).isoformat(),
    }


def log_file_export_filename(source_id: str, request_id: str) -> str:
    """Return the legacy generated name kept only for old stored manifests."""

    suffix = source_id.removeprefix("automation.")
    safe_suffix = re.sub(r"[^A-Za-z0-9._-]+", "-", suffix)[:96] or "log"
    return f"tos-{safe_suffix}-{request_id[:8]}.log"


def validated_log_file_export_filename(
    value: object,
    *,
    source_id: str,
    request_id: str = "",
    allow_legacy: bool = False,
) -> str:
    """Validate an attachment basename without accepting any filesystem path.

    Dynamic sources retain an opaque SHA-256 source ID.  Binding that digest to
    the real basename prevents a compromised manifest from relabelling one
    discovered file as another while still allowing Unicode and spaces.
    """

    filename = value if isinstance(value, str) else ""
    if allow_legacy and request_id and filename == log_file_export_filename(
        source_id, request_id
    ):
        return filename
    if (
        not filename
        or len(filename) > 160
        or filename != filename.strip()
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
        raise EvidenceBrokerError("log_file_export_filename_invalid")
    dynamic = _DYNAMIC_LOCAL_LOG_SOURCE.fullmatch(source_id)
    if dynamic is not None:
        digest = hashlib.sha256(filename.encode("utf-8")).hexdigest()
        if digest != dynamic.group(1) and _OPAQUE_LEGACY_LOG_FILENAME.fullmatch(filename) is None:
            raise EvidenceBrokerError("log_file_export_filename_mismatch")
    return filename


def _log_file_manifest_scope_source(
    request: dict[str, Any], scope: LogFileExportScope
) -> str:
    """Validate the same immutable scope used by the download authorization.

    Manifest inspection is intentionally content-free and does not count as a
    download, but it must never become a weaker cross-tenant lookup oracle.
    """

    if (
        str(request.get("tenantId") or "") != scope.tenant_id
        or str(request.get("requesterUserId") or "")
        != scope.requester_user_id
        or str(request.get("ownerUserId") or "") != scope.subject_user_id
    ):
        raise EvidenceBrokerError("log_file_export_scope_mismatch")
    source_id = str(request.get("component") or "")
    if not is_log_file_export_source_id(source_id):
        raise EvidenceBrokerError("log_file_export_source_denied")
    if not _valid_binding_session_id(request.get("bindingSessionId")):
        raise EvidenceBrokerError("log_file_export_binding_denied")
    if list(request.get("levels") or []):
        raise EvidenceBrokerError("log_file_export_levels_denied")
    attachment_request = request.get("attachment")
    if (
        not isinstance(attachment_request, dict)
        or attachment_request.get("format") != "text"
        or not isinstance(attachment_request.get("maxBytes"), int)
        or isinstance(attachment_request.get("maxBytes"), bool)
        or not 4096
        <= int(attachment_request["maxBytes"])
        <= LOG_FILE_ATTACHMENT_MAX_BYTES
    ):
        raise EvidenceBrokerError("log_file_export_attachment_denied")
    return source_id


def _nonfulfilled_log_file_manifest(
    request: dict[str, Any], *, status: str, reason: str = ""
) -> dict[str, Any]:
    source_id = str(request.get("component") or "")
    public_status = "pending" if status in {"queued", "leased", "pending"} else status
    if public_status == "expired":
        public_status = "unavailable"
        reason = reason or "log_file_export_expired"
    if public_status not in {"pending", "unavailable", "denied", "failed"}:
        public_status = "failed"
        reason = reason or "log_file_export_status_invalid"
    return {
        "requestId": str(request.get("requestId") or ""),
        "sourceId": source_id,
        "status": public_status,
        "reason": str(reason or "")[:128],
        "filename": "",
        "contentType": "text/plain; charset=utf-8",
        "lineCount": 0,
        "sizeBytes": 0,
        "sha256": "",
        "truncated": False,
        "redacted": True,
        "expiresAt": "",
    }


def _log_file_manifest_from_export(exported: dict[str, Any]) -> dict[str, Any]:
    """Drop attachment content before a manifest reaches conversation state."""

    return {
        "requestId": str(exported.get("requestId") or ""),
        "sourceId": str(exported.get("component") or ""),
        "status": "fulfilled",
        "reason": "",
        "filename": str(exported.get("filename") or "")[:160],
        "contentType": "text/plain; charset=utf-8",
        "lineCount": max(0, int(exported.get("lineCount") or 0)),
        "sizeBytes": max(0, int(exported.get("sizeBytes") or 0)),
        "sha256": str(exported.get("sha256") or "")[:64],
        "truncated": exported.get("truncated") is True,
        "redacted": True,
        "expiresAt": str(exported.get("responseExpiresAt") or "")[:64],
    }


def _build_log_file_export(
    request: dict[str, Any],
    response: dict[str, Any],
    response_sha256: str,
    *,
    responded_at: datetime,
    response_expires_at: datetime,
) -> dict[str, Any]:
    """Validate one registered-source, complete redacted text attachment."""

    source_id = str(request.get("component") or "")
    if not is_log_file_export_source_id(source_id):
        raise EvidenceBrokerError("log_file_export_source_denied")
    if not _valid_binding_session_id(request.get("bindingSessionId")):
        raise EvidenceBrokerError("log_file_export_binding_denied")
    if list(request.get("levels") or []):
        raise EvidenceBrokerError("log_file_export_levels_denied")
    attachment_request = request.get("attachment")
    if (
        not isinstance(attachment_request, dict)
        or attachment_request.get("format") != "text"
        or not isinstance(attachment_request.get("maxBytes"), int)
        or isinstance(attachment_request.get("maxBytes"), bool)
        or not 4096 <= int(attachment_request["maxBytes"]) <= LOG_FILE_ATTACHMENT_MAX_BYTES
    ):
        raise EvidenceBrokerError("log_file_export_attachment_denied")
    if str(response.get("requestId") or "") != str(request.get("requestId") or ""):
        raise EvidenceBrokerError("log_file_export_response_invalid")
    if str(response.get("status") or "") != "fulfilled":
        raise EvidenceBrokerError("log_file_export_not_fulfilled")
    if not response_sha256 or _helper_response_sha256(response) != response_sha256:
        raise EvidenceBrokerError("log_file_export_integrity_mismatch")

    evidence = response.get("evidence")
    source = evidence.get("source") if isinstance(evidence, dict) else None
    contract = _error_log_source_contract(source_id)
    if contract is None:
        raise EvidenceBrokerError("log_file_export_source_denied")
    expected_component, expected_kind, expected_label = contract
    if (
        not isinstance(source, dict)
        or str(source.get("sourceId") or "") != source_id
        or str(source.get("component") or "") != expected_component
        or str(source.get("kind") or "") != expected_kind
    ):
        raise EvidenceBrokerError("log_file_export_source_denied")
    attachment = evidence.get("attachment") if isinstance(evidence, dict) else None
    if not isinstance(attachment, dict):
        raise EvidenceBrokerError("log_file_export_attachment_missing")
    content = attachment.get("content")
    if (
        not isinstance(content, str)
        or attachment.get("contentType") != "text/plain; charset=utf-8"
        or attachment.get("redacted") is not True
    ):
        raise EvidenceBrokerError("log_file_export_response_invalid")
    content = redact_text(content)
    encoded = content.encode("utf-8")
    maximum_bytes = int(attachment_request["maxBytes"])
    if len(encoded) > maximum_bytes or len(encoded) > LOG_FILE_ATTACHMENT_MAX_BYTES:
        raise EvidenceBrokerError("log_file_export_response_invalid")
    if (
        attachment.get("sizeBytes") != len(encoded)
        or attachment.get("sha256") != hashlib.sha256(encoded).hexdigest()
        or not isinstance(attachment.get("lineCount"), int)
        or isinstance(attachment.get("lineCount"), bool)
        or int(attachment.get("lineCount")) < 0
    ):
        raise EvidenceBrokerError("log_file_export_response_invalid")
    returned_bytes = response.get("returnedBytes")
    if (
        not isinstance(returned_bytes, int)
        or isinstance(returned_bytes, bool)
        or returned_bytes < len(encoded)
        or returned_bytes > EVIDENCE_RESPONSE_MAX_BYTES
    ):
        raise EvidenceBrokerError("log_file_export_response_invalid")
    request_id = str(request["requestId"])
    return {
        "requestId": request_id,
        "subjectUserId": str(request.get("ownerUserId") or ""),
        "component": source_id,
        "source": {
            "sourceId": source_id,
            "kind": expected_kind,
            "component": expected_component,
            "label": expected_label,
        },
        "filename": validated_log_file_export_filename(
            attachment.get("filename"),
            source_id=source_id,
        ),
        "content": content,
        "contentType": "text/plain; charset=utf-8",
        "lineCount": int(attachment["lineCount"]),
        "sizeBytes": len(encoded),
        "sha256": hashlib.sha256(encoded).hexdigest(),
        "truncated": attachment.get("truncated") is True,
        "redacted": True,
        "responseSha256": response_sha256,
        "respondedAt": _utc(responded_at).isoformat(),
        "responseExpiresAt": _utc(response_expires_at).isoformat(),
    }


class MemoryDurableEvidenceRepository:
    """测试/嵌入场景的持久仓库；跨 Broker 复用实例可模拟服务重启。"""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.registrations: dict[str, dict[str, Any]] = {}
        self.requests: dict[str, dict[str, Any]] = {}
        self.usage: dict[str, dict[str, Any]] = {}
        self.audits: list[dict[str, Any]] = []

    def initialize(self) -> None:
        return None

    def close(self) -> None:
        return None

    def register(self, registration: HelperRegistration, *, now: datetime, expires_at: datetime) -> None:
        payload = registration.model_dump(mode="json")
        key = _registration_key(registration)
        with self._lock:
            existing = self.registrations.get(key)
            payload, session_changed = _merge_binding_session(existing, payload)
            if session_changed:
                for request in self.requests.values():
                    if request["helperKey"] != key or request["status"] not in {"queued", "leased"}:
                        continue
                    response = {
                        "requestId": request["requestId"],
                        "status": "unavailable",
                        "reason": "binding_session_changed",
                    }
                    request.update(
                        status="unavailable",
                        response=response,
                        leaseId="",
                        leaseExpiresAt=None,
                    )
                    self.audits.append(
                        _audit_from_request(
                            request,
                            "cancelled",
                            now,
                            outcome="unavailable",
                            reason="binding_session_changed",
                        )
                    )
            self.registrations[key] = {
                **payload,
                "helperKey": key,
                "registeredAt": now,
                "lastSeenAt": now,
                "expiresAt": expires_at,
            }

    def resolve_registered_device(
        self,
        *,
        source_system: str,
        environment: str,
        instance_id: str,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str,
        now: datetime,
    ) -> str:
        """Return only the one active Helper device for this authenticated owner tuple."""

        with self._lock:
            self._expire_locked(now)
            devices = {
                str((registration.get("source") or {}).get("deviceId") or "")
                for registration in self.registrations.values()
                if registration["expiresAt"] > now
                and str((registration.get("source") or {}).get("system") or "") == source_system
                and str((registration.get("source") or {}).get("environment") or "") == environment
                and str((registration.get("source") or {}).get("instanceId") or "") == instance_id
                and str((registration.get("scope") or {}).get("tenantId") or "") == tenant_id
                and str((registration.get("scope") or {}).get("ownerUserId") or "") == owner_user_id
                and str((registration.get("source") or {}).get("deviceId") or "")
            }
        if len(devices) != 1:
            return ""
        resolved = next(iter(devices))
        return resolved if not requested_device_id or requested_device_id == resolved else ""

    def find_active_registrations(
        self,
        *,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str,
        now: datetime,
        limit: int,
    ) -> list[dict[str, Any]]:
        with self._lock:
            self._expire_locked(now)
            matches = [
                dict(registration)
                for registration in self.registrations.values()
                if registration["expiresAt"] > now
                and str((registration.get("scope") or {}).get("tenantId") or "") == tenant_id
                and str((registration.get("scope") or {}).get("ownerUserId") or "") == owner_user_id
                and (
                    not requested_device_id
                    or str((registration.get("source") or {}).get("deviceId") or "")
                    == requested_device_id
                )
            ]
        matches.sort(key=lambda item: str(item.get("helperKey") or ""))
        return matches[: max(1, min(2, limit))]


    def enqueue(
        self,
        spec: EvidenceRequestSpec,
        public_request: dict[str, Any],
        *,
        now: datetime,
        expires_at: datetime,
        maximum_pending: int,
        maximum_per_helper: int,
        investigation_budget_bytes: int,
        investigation_expires_at: datetime,
    ) -> tuple[str, int]:
        with self._lock:
            self._expire_locked(now)
            key = ""
            registration: dict[str, Any] | None = None
            for candidate in _spec_candidate_keys(spec):
                current = self.registrations.get(candidate)
                if current and _registration_allows_spec(current, spec):
                    key = candidate
                    registration = current
                    break
            if not registration or not key:
                raise EvidenceBrokerError("helper_not_registered")
            if not _component_registered(registration, spec.component):
                raise EvidenceBrokerError("component_not_registered")
            if spec.attachment is not None and not _attachment_component_registered(
                registration, spec.component
            ):
                raise EvidenceBrokerError("attachment_source_not_allowed")
            active = [item for item in self.requests.values() if item["status"] in {"queued", "leased"}]
            if len(active) >= maximum_pending:
                raise EvidenceBrokerError("broker_backpressure")
            if sum(item["helperKey"] == key for item in active) >= maximum_per_helper:
                raise EvidenceBrokerError("helper_backpressure")
            usage = self.usage.get(spec.investigationId)
            if not usage or usage["expiresAt"] <= now:
                usage = {"usedBytes": 0, "expiresAt": investigation_expires_at, "lastSeenAt": now}
                self.usage[spec.investigationId] = usage
            remaining = investigation_budget_bytes - int(usage["usedBytes"])
            if remaining < 4096:
                raise EvidenceBrokerError("investigation_budget_exhausted")
            maximum_bytes = _maximum_response_bytes(spec, remaining)
            request_id = str(uuid4())
            public = dict(public_request)
            public.update(requestId=request_id, maxBytes=spec.maxBytes)
            request = {
                **spec.model_dump(mode="json"),
                "requestId": request_id,
                "helperKey": key,
                "publicRequest": public,
                "status": "queued",
                "maximumBytes": maximum_bytes,
                "leaseId": "",
                "leaseExpiresAt": None,
                "deliveryCount": 0,
                "createdAt": now,
                "expiresAt": expires_at,
                "response": None,
                "responseSha256": "",
                "responseExpiresAt": None,
            }
            self.requests[request_id] = request
            self.audits.append(_audit_from_request(request, "queued", now, outcome="pending"))
            return request_id, maximum_bytes

    def poll(
        self,
        helper_key: str,
        *,
        now: datetime,
        lease_expires_at: datetime,
        attachment_lease_expires_at: datetime,
        limit: int,
    ) -> list[dict[str, Any]]:
        with self._lock:
            self._expire_locked(now)
            registration = self.registrations.get(helper_key)
            if not registration or registration["expiresAt"] <= now:
                raise EvidenceBrokerError("helper_not_registered")
            registration["lastSeenAt"] = now
            candidates = sorted(self.requests.values(), key=lambda item: item["createdAt"])
            output: list[dict[str, Any]] = []
            for request in candidates:
                if request["helperKey"] != helper_key:
                    continue
                if request["status"] == "leased" and request["leaseExpiresAt"] and request["leaseExpiresAt"] <= now:
                    request["status"] = "queued"
                if request["status"] != "queued":
                    continue
                lease_id = str(uuid4())
                request_lease_expires_at = min(
                    request["expiresAt"],
                    attachment_lease_expires_at
                    if (request.get("publicRequest") or {}).get("attachment")
                    else lease_expires_at,
                )
                request.update(
                    status="leased",
                    leaseId=lease_id,
                    leaseExpiresAt=request_lease_expires_at,
                    deliveryCount=int(request["deliveryCount"]) + 1,
                )
                payload = dict(request["publicRequest"])
                payload["leaseId"] = lease_id
                output.append(payload)
                self.audits.append(_audit_from_request(request, "leased", now, outcome="delivered"))
                if len(output) >= limit:
                    break
            return output

    def respond(
        self,
        helper_key: str,
        envelope: EvidenceResponseEnvelope,
        response: dict[str, Any],
        response_sha256: str,
        charged_bytes: int,
        *,
        now: datetime,
        response_expires_at: datetime,
        investigation_budget_bytes: int,
        investigation_expires_at: datetime,
    ) -> dict[str, Any]:
        with self._lock:
            self._expire_locked(now)
            request = self.requests.get(envelope.response.requestId)
            if not request:
                return {"ok": True, "accepted": False, "reason": "request_expired"}
            if request["helperKey"] != helper_key:
                self.audits.append(_audit_from_request(request, "response_denied", now, outcome="denied", reason="response_scope_mismatch"))
                raise EvidenceBrokerError("response_scope_mismatch")
            if request["status"] == "expired":
                return {"ok": True, "accepted": False, "reason": "request_expired"}
            if request["status"] in _TERMINAL_STATUSES:
                if request["responseSha256"] == response_sha256:
                    return {"ok": True, "accepted": True, "duplicate": True}
                raise EvidenceBrokerError("response_already_completed")
            if request["status"] != "leased":
                raise EvidenceBrokerError("response_not_leased")
            lease_id = envelope.response.leaseId
            if not lease_id or lease_id != request["leaseId"]:
                raise EvidenceBrokerError("response_lease_mismatch")
            if request["leaseExpiresAt"] and request["leaseExpiresAt"] <= now:
                raise EvidenceBrokerError("response_lease_expired")
            _validate_response_attachment_for_request(request, response)
            if charged_bytes > int(request["maximumBytes"]) + 65_536:
                raise EvidenceBrokerError("response_page_too_large")
            usage = self.usage.get(request["investigationId"])
            used = int(usage["usedBytes"]) if usage and usage["expiresAt"] > now else 0
            if used + charged_bytes > investigation_budget_bytes:
                raise EvidenceBrokerError("investigation_budget_exhausted")
            total = used + charged_bytes
            self.usage[request["investigationId"]] = {
                "usedBytes": total,
                "lastSeenAt": now,
                "expiresAt": investigation_expires_at,
            }
            response["investigationBytesUsed"] = total
            response["investigationBytesRemaining"] = investigation_budget_bytes - total
            request.update(
                status=response["status"],
                response=dict(response),
                responseSha256=response_sha256,
                responseExpiresAt=response_expires_at,
                respondedAt=now,
                leaseId="",
                leaseExpiresAt=None,
            )
            self.audits.append(_audit_from_request(request, "responded", now, outcome=response["status"], reason=response.get("reason", "")))
            return {"ok": True, "accepted": True}

    def get_response(self, request_id: str, *, now: datetime) -> dict[str, Any] | None:
        with self._lock:
            self._expire_locked(now)
            request = self.requests.get(request_id)
            if not request or not request.get("response"):
                return None
            response_expires_at = request.get("responseExpiresAt")
            if isinstance(response_expires_at, datetime) and response_expires_at <= now:
                request.update(
                    response=None,
                    responseSha256="",
                    responseExpiresAt=None,
                )
                return None
            return dict(request["response"])

    def get_log_file_export_manifest(
        self, scope: LogFileExportScope, *, now: datetime
    ) -> dict[str, Any]:
        """Inspect one attachment without recording a download or returning content."""

        with self._lock:
            self._expire_locked(now)
            request = self.requests.get(scope.request_id)
            if not request:
                raise EvidenceBrokerError("log_file_export_not_found")
            _log_file_manifest_scope_source(request, scope)
            status = str(request.get("status") or "")
            response = request.get("response")
            if status != "fulfilled":
                reason = (
                    str(response.get("reason") or "")
                    if isinstance(response, dict)
                    else ""
                )
                return _nonfulfilled_log_file_manifest(
                    request, status=status, reason=reason
                )
            response_expires_at = request.get("responseExpiresAt")
            responded_at = request.get("respondedAt")
            if (
                not isinstance(response, dict)
                or not isinstance(response_expires_at, datetime)
                or response_expires_at <= now
            ):
                return _nonfulfilled_log_file_manifest(
                    request,
                    status="unavailable",
                    reason="log_file_export_expired",
                )
            if not isinstance(responded_at, datetime):
                raise EvidenceBrokerError("log_file_export_response_invalid")
            exported = _build_log_file_export(
                request,
                response,
                str(request.get("responseSha256") or ""),
                responded_at=responded_at,
                response_expires_at=response_expires_at,
            )
            return _log_file_manifest_from_export(exported)

    def authorize_error_log_export(
        self, scope: ErrorLogExportScope, *, now: datetime
    ) -> dict[str, Any]:
        with self._lock:
            self._expire_locked(now)
            request = self.requests.get(scope.request_id)
            if not request:
                raise EvidenceBrokerError("evidence_export_not_found")
            try:
                if (
                    str(request.get("tenantId") or "") != scope.tenant_id
                    or str(request.get("requesterUserId") or "")
                    != scope.requester_user_id
                    or str(request.get("ownerUserId") or "")
                    != scope.subject_user_id
                ):
                    raise EvidenceBrokerError("evidence_export_scope_mismatch")
                if str(request.get("status") or "") != "fulfilled":
                    raise EvidenceBrokerError("evidence_export_not_fulfilled")
                response = request.get("response")
                response_expires_at = request.get("responseExpiresAt")
                if (
                    not isinstance(response, dict)
                    or not isinstance(response_expires_at, datetime)
                    or response_expires_at <= now
                ):
                    request.update(
                        response=None,
                        responseSha256="",
                        responseExpiresAt=None,
                    )
                    raise EvidenceBrokerError("evidence_export_expired")
                responded_at = request.get("respondedAt")
                if not isinstance(responded_at, datetime):
                    raise EvidenceBrokerError("evidence_export_response_invalid")
                exported = _build_error_log_export(
                    request,
                    response,
                    str(request.get("responseSha256") or ""),
                    responded_at=responded_at,
                    response_expires_at=response_expires_at,
                )
            except EvidenceBrokerError as exc:
                self.audits.append(
                    _error_log_export_audit(
                        request,
                        scope,
                        "error_log_export_denied",
                        now,
                        outcome="denied",
                        reason=str(exc),
                    )
                )
                raise
            self.audits.append(
                _error_log_export_audit(
                    request,
                    scope,
                    "error_log_exported",
                    now,
                    outcome="delivered",
                    line_count=int(exported["lineCount"]),
                    response_sha256=str(exported["responseSha256"]),
                )
            )
            return exported

    def authorize_log_file_export(
        self, scope: LogFileExportScope, *, now: datetime
    ) -> dict[str, Any]:
        with self._lock:
            self._expire_locked(now)
            request = self.requests.get(scope.request_id)
            if not request:
                raise EvidenceBrokerError("log_file_export_not_found")
            try:
                if (
                    str(request.get("tenantId") or "") != scope.tenant_id
                    or str(request.get("requesterUserId") or "")
                    != scope.requester_user_id
                    or str(request.get("ownerUserId") or "")
                    != scope.subject_user_id
                ):
                    raise EvidenceBrokerError("log_file_export_scope_mismatch")
                if str(request.get("status") or "") != "fulfilled":
                    raise EvidenceBrokerError("log_file_export_not_fulfilled")
                response = request.get("response")
                response_expires_at = request.get("responseExpiresAt")
                if (
                    not isinstance(response, dict)
                    or not isinstance(response_expires_at, datetime)
                    or response_expires_at <= now
                ):
                    request.update(
                        response=None,
                        responseSha256="",
                        responseExpiresAt=None,
                    )
                    raise EvidenceBrokerError("log_file_export_expired")
                responded_at = request.get("respondedAt")
                if not isinstance(responded_at, datetime):
                    raise EvidenceBrokerError("log_file_export_response_invalid")
                exported = _build_log_file_export(
                    request,
                    response,
                    str(request.get("responseSha256") or ""),
                    responded_at=responded_at,
                    response_expires_at=response_expires_at,
                )
            except EvidenceBrokerError as exc:
                self.audits.append(
                    _log_file_export_audit(
                        request,
                        scope,
                        "log_file_export_denied",
                        now,
                        outcome="denied",
                        reason=str(exc),
                    )
                )
                raise
            self.audits.append(
                _log_file_export_audit(
                    request,
                    scope,
                    "log_file_exported",
                    now,
                    outcome="delivered",
                    size_bytes=int(exported["sizeBytes"]),
                    response_sha256=str(exported["responseSha256"]),
                )
            )
            return exported

    def cancel(self, request_id: str, *, now: datetime, reason: str) -> None:
        with self._lock:
            request = self.requests.get(request_id)
            if not request or request["status"] in _TERMINAL_STATUSES:
                return
            response = {"requestId": request_id, "status": "unavailable", "reason": reason}
            request.update(status="unavailable", response=response, respondedAt=now)
            self.audits.append(_audit_from_request(request, "cancelled", now, outcome="unavailable", reason=reason))

    def cleanup(self, *, now: datetime, terminal_before: datetime, registration_before: datetime) -> dict[str, int]:
        with self._lock:
            self._expire_locked(now)
            expired_responses = 0
            for request in self.requests.values():
                response_expires_at = request.get("responseExpiresAt")
                if (
                    request.get("response")
                    and isinstance(response_expires_at, datetime)
                    and response_expires_at <= now
                ):
                    request.update(
                        response=None,
                        responseSha256="",
                        responseExpiresAt=None,
                    )
                    expired_responses += 1
            requests = [
                key for key, value in self.requests.items()
                if value["status"] in _TERMINAL_STATUSES
                and (value.get("respondedAt") or value["expiresAt"]) < terminal_before
            ]
            registrations = [
                key for key, value in self.registrations.items()
                if value["expiresAt"] < registration_before
            ]
            usages = [key for key, value in self.usage.items() if value["expiresAt"] < now]
            for key in requests:
                del self.requests[key]
            for key in registrations:
                del self.registrations[key]
            for key in usages:
                del self.usage[key]
            return {
                "responses": expired_responses,
                "requests": len(requests),
                "registrations": len(registrations),
                "usage": len(usages),
            }

    def _expire_locked(self, now: datetime) -> None:
        for request in self.requests.values():
            if request["status"] not in _TERMINAL_STATUSES and request["expiresAt"] <= now:
                request["status"] = "expired"
                request["response"] = {
                    "requestId": request["requestId"],
                    "status": "unavailable",
                    "reason": "request_expired",
                }
                request["respondedAt"] = now
                self.audits.append(_audit_from_request(request, "expired", now, outcome="unavailable", reason="request_expired"))


class MySqlDurableEvidenceRepository:
    """MySQL 事实源；所有租约和幂等响应均在短事务内完成。"""

    def __init__(self, settings: Settings) -> None:
        self._pool = MySqlConnectionPool(settings, pool_size=settings.mysql_pool_size)

    def initialize(self) -> None:
        # 主 EventStore 在同一 lifespan 中先执行全部迁移；这里保留显式接口以便注入替身。
        return None

    def close(self) -> None:
        self._pool.close()

    def register(self, registration: HelperRegistration, *, now: datetime, expires_at: datetime) -> None:
        key = _registration_key(registration)
        payload = registration.model_dump(mode="json")
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT registration_json FROM run_observer_helper_registrations WHERE helper_key=%s FOR UPDATE",
                    (key,),
                )
                existing_row = cursor.fetchone()
                existing = (
                    _json_load(existing_row["registration_json"])
                    if existing_row
                    else None
                )
                payload, session_changed = _merge_binding_session(existing, payload)
                if session_changed:
                    cursor.execute(
                        "SELECT * FROM run_observer_evidence_requests WHERE helper_key=%s AND status IN ('queued','leased') FOR UPDATE",
                        (key,),
                    )
                    for request_row in cursor.fetchall():
                        request = _request_from_row(request_row)
                        response = {
                            "requestId": request["requestId"],
                            "status": "unavailable",
                            "reason": "binding_session_changed",
                        }
                        cursor.execute(
                            "UPDATE run_observer_evidence_requests SET status='unavailable',response_json=%s,responded_at=%s,lease_id='',lease_expires_at=NULL WHERE request_id=%s",
                            (_json_dump(response), _mysql(now), request["requestId"]),
                        )
                        self._insert_audit(
                            cursor,
                            _audit_from_request(
                                request,
                                "cancelled",
                                now,
                                outcome="unavailable",
                                reason="binding_session_changed",
                            ),
                        )
                cursor.execute(
                    """
                    INSERT INTO run_observer_helper_registrations
                    (helper_key,source_system,environment_name,instance_id,device_id,tenant_id,
                     owner_user_id,workspace_id,registration_json,registered_at,last_seen_at,expires_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    ON DUPLICATE KEY UPDATE registration_json=VALUES(registration_json),
                      registered_at=VALUES(registered_at),last_seen_at=VALUES(last_seen_at),
                      expires_at=VALUES(expires_at)
                    """,
                    (
                        key, registration.source.system, registration.source.environment,
                        registration.source.instanceId, registration.source.deviceId,
                        registration.scope.tenantId, registration.scope.ownerUserId,
                        registration.scope.workspaceId, _json_dump(payload),
                        _mysql(now), _mysql(now), _mysql(expires_at),
                    ),
                )
            connection.commit()

    def resolve_registered_device(
        self,
        *,
        source_system: str,
        environment: str,
        instance_id: str,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str,
        now: datetime,
    ) -> str:
        # DISTINCT + LIMIT 2 enforces the one-active-device invariant. During a
        # stale-registration overlap we decline attribution instead of guessing.
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT DISTINCT device_id
                    FROM run_observer_helper_registrations
                    WHERE source_system=%s AND environment_name=%s AND instance_id=%s
                      AND tenant_id=%s AND owner_user_id=%s AND expires_at>%s
                      AND device_id<>''
                    LIMIT 2
                    """,
                    (
                        source_system,
                        environment,
                        instance_id,
                        tenant_id,
                        owner_user_id,
                        _mysql(now),
                    ),
                )
                devices = [str(row.get("device_id") or "") for row in cursor.fetchall()]
        if len(devices) != 1:
            return ""
        resolved = devices[0]
        return resolved if not requested_device_id or requested_device_id == resolved else ""

    def find_active_registrations(
        self,
        *,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str,
        now: datetime,
        limit: int,
    ) -> list[dict[str, Any]]:
        where_device = " AND device_id=%s" if requested_device_id else ""
        params: list[Any] = [tenant_id, owner_user_id, _mysql(now)]
        if requested_device_id:
            params.append(requested_device_id)
        params.append(max(1, min(2, limit)))
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT helper_key,registration_json,registered_at,last_seen_at,expires_at
                    FROM run_observer_helper_registrations
                    WHERE tenant_id=%s AND owner_user_id=%s AND expires_at>%s{where_device}
                    ORDER BY helper_key ASC
                    LIMIT %s
                    """,
                    tuple(params),
                )
                rows = cursor.fetchall()
        output: list[dict[str, Any]] = []
        for row in rows:
            registration = _json_load(row["registration_json"])
            registration.update(
                helperKey=str(row.get("helper_key") or ""),
                registeredAt=_utc(row["registered_at"]),
                lastSeenAt=_utc(row["last_seen_at"]),
                expiresAt=_utc(row["expires_at"]),
            )
            output.append(registration)
        return output


    def enqueue(
        self,
        spec: EvidenceRequestSpec,
        public_request: dict[str, Any],
        *,
        now: datetime,
        expires_at: datetime,
        maximum_pending: int,
        maximum_per_helper: int,
        investigation_budget_bytes: int,
        investigation_expires_at: datetime,
    ) -> tuple[str, int]:
        request_id = str(uuid4())
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                key = ""
                registration: dict[str, Any] | None = None
                for candidate in _spec_candidate_keys(spec):
                    cursor.execute(
                        "SELECT registration_json FROM run_observer_helper_registrations WHERE helper_key=%s FOR UPDATE",
                        (candidate,),
                    )
                    registration_row = cursor.fetchone()
                    if not registration_row:
                        continue
                    current = _json_load(registration_row["registration_json"])
                    if _registration_allows_spec(current, spec):
                        key = candidate
                        registration = current
                        break
                if not registration or not key:
                    raise EvidenceBrokerError("helper_not_registered")
                if not _component_registered(registration, spec.component):
                    raise EvidenceBrokerError("component_not_registered")
                if spec.attachment is not None and not _attachment_component_registered(
                    registration, spec.component
                ):
                    raise EvidenceBrokerError("attachment_source_not_allowed")
                cursor.execute(
                    "SELECT COUNT(*) AS total FROM run_observer_evidence_requests WHERE status IN ('queued','leased') AND expires_at>%s",
                    (_mysql(now),),
                )
                if int(cursor.fetchone()["total"]) >= maximum_pending:
                    raise EvidenceBrokerError("broker_backpressure")
                cursor.execute(
                    "SELECT COUNT(*) AS total FROM run_observer_evidence_requests WHERE helper_key=%s AND status IN ('queued','leased') AND expires_at>%s",
                    (key, _mysql(now)),
                )
                if int(cursor.fetchone()["total"]) >= maximum_per_helper:
                    raise EvidenceBrokerError("helper_backpressure")
                cursor.execute(
                    "SELECT used_bytes,expires_at FROM run_observer_evidence_investigation_usage WHERE investigation_id=%s FOR UPDATE",
                    (spec.investigationId,),
                )
                usage = cursor.fetchone()
                used = int(usage["used_bytes"]) if usage and _utc(usage["expires_at"]) > now else 0
                remaining = investigation_budget_bytes - used
                if remaining < 4096:
                    raise EvidenceBrokerError("investigation_budget_exhausted")
                maximum_bytes = _maximum_response_bytes(spec, remaining)
                public = dict(public_request)
                public.update(requestId=request_id, maxBytes=spec.maxBytes)
                stored_public = {
                    **public,
                    # Server-private proof that this request was accepted under
                    # one trusted-device binding session. Poll strips it before
                    # returning the request to the Helper.
                    "_bindingSessionId": spec.bindingSessionId,
                }
                cursor.execute(
                    """
                    INSERT INTO run_observer_evidence_requests
                    (request_id,helper_key,tenant_id,owner_user_id,device_id,workspace_id,
                     canonical_run_key,run_id,attempt_id,component_name,investigation_id,
                     requester_user_id,requester_name,purpose,request_json,status,maximum_bytes,
                     created_at,expires_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'queued',%s,%s,%s)
                    """,
                    (
                        request_id, key, spec.tenantId, spec.ownerUserId, spec.deviceId,
                        spec.workspaceId, spec.canonicalRunKey, spec.runId, spec.attemptId,
                        spec.component, spec.investigationId, spec.requesterUserId,
                        spec.requesterName, spec.purpose, _json_dump(stored_public), maximum_bytes,
                        _mysql(now), _mysql(expires_at),
                    ),
                )
                cursor.execute(
                    """
                    INSERT INTO run_observer_evidence_investigation_usage
                    (investigation_id,used_bytes,last_seen_at,expires_at) VALUES (%s,%s,%s,%s)
                    ON DUPLICATE KEY UPDATE used_bytes=IF(expires_at<=VALUES(last_seen_at),0,used_bytes),
                      last_seen_at=VALUES(last_seen_at),expires_at=VALUES(expires_at)
                    """,
                    (spec.investigationId, used, _mysql(now), _mysql(investigation_expires_at)),
                )
                request = {**spec.model_dump(mode="json"), "requestId": request_id}
                self._insert_audit(cursor, _audit_from_request(request, "queued", now, outcome="pending"))
            connection.commit()
        return request_id, maximum_bytes

    def poll(
        self,
        helper_key: str,
        *,
        now: datetime,
        lease_expires_at: datetime,
        attachment_lease_expires_at: datetime,
        limit: int,
    ) -> list[dict[str, Any]]:
        output: list[dict[str, Any]] = []
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT helper_key FROM run_observer_helper_registrations WHERE helper_key=%s AND expires_at>%s FOR UPDATE",
                    (helper_key, _mysql(now)),
                )
                if not cursor.fetchone():
                    raise EvidenceBrokerError("helper_not_registered")
                cursor.execute(
                    "UPDATE run_observer_helper_registrations SET last_seen_at=%s WHERE helper_key=%s",
                    (_mysql(now), helper_key),
                )
                self._expire_requests(cursor, now, helper_key=helper_key)
                cursor.execute(
                    """
                    SELECT * FROM run_observer_evidence_requests
                    WHERE helper_key=%s AND expires_at>%s
                      AND (status='queued' OR (status='leased' AND lease_expires_at<=%s))
                    ORDER BY created_at, request_id
                    LIMIT %s FOR UPDATE SKIP LOCKED
                    """,
                    (helper_key, _mysql(now), _mysql(now), limit),
                )
                rows = cursor.fetchall()
                for row in rows:
                    lease_id = str(uuid4())
                    public = _json_load(row["request_json"])
                    request_lease_expires_at = min(
                        _utc(row["expires_at"]),
                        attachment_lease_expires_at
                        if public.get("attachment")
                        else lease_expires_at,
                    )
                    cursor.execute(
                        """
                        UPDATE run_observer_evidence_requests
                        SET status='leased',lease_id=%s,lease_expires_at=%s,
                            delivery_count=delivery_count+1
                        WHERE request_id=%s
                        """,
                        (
                            lease_id,
                            _mysql(request_lease_expires_at),
                            row["request_id"],
                        ),
                    )
                    public.pop("_bindingSessionId", None)
                    public["leaseId"] = lease_id
                    output.append(public)
                    self._insert_audit(cursor, _audit_from_request(_request_from_row(row), "leased", now, outcome="delivered"))
            connection.commit()
        return output

    def respond(
        self,
        helper_key: str,
        envelope: EvidenceResponseEnvelope,
        response: dict[str, Any],
        response_sha256: str,
        charged_bytes: int,
        *,
        now: datetime,
        response_expires_at: datetime,
        investigation_budget_bytes: int,
        investigation_expires_at: datetime,
    ) -> dict[str, Any]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                self._expire_requests(
                    cursor,
                    now,
                    request_id=envelope.response.requestId,
                )
                cursor.execute(
                    "SELECT * FROM run_observer_evidence_requests WHERE request_id=%s FOR UPDATE",
                    (envelope.response.requestId,),
                )
                row = cursor.fetchone()
                if not row:
                    return {"ok": True, "accepted": False, "reason": "request_expired"}
                request = _request_from_row(row)
                if row["helper_key"] != helper_key:
                    self._insert_audit(cursor, _audit_from_request(request, "response_denied", now, outcome="denied", reason="response_scope_mismatch"))
                    connection.commit()
                    raise EvidenceBrokerError("response_scope_mismatch")
                if row["status"] == "expired":
                    connection.commit()
                    return {"ok": True, "accepted": False, "reason": "request_expired"}
                if row["status"] in _TERMINAL_STATUSES:
                    if row.get("response_sha256") == response_sha256:
                        return {"ok": True, "accepted": True, "duplicate": True}
                    raise EvidenceBrokerError("response_already_completed")
                if row["status"] != "leased":
                    raise EvidenceBrokerError("response_not_leased")
                if (
                    not envelope.response.leaseId
                    or envelope.response.leaseId != (row.get("lease_id") or "")
                ):
                    raise EvidenceBrokerError("response_lease_mismatch")
                if row.get("lease_expires_at") and _utc(row["lease_expires_at"]) <= now:
                    raise EvidenceBrokerError("response_lease_expired")
                _validate_response_attachment_for_request(request, response)
                if charged_bytes > int(row["maximum_bytes"]) + 65_536:
                    raise EvidenceBrokerError("response_page_too_large")
                cursor.execute(
                    "SELECT used_bytes,expires_at FROM run_observer_evidence_investigation_usage WHERE investigation_id=%s FOR UPDATE",
                    (row["investigation_id"],),
                )
                usage = cursor.fetchone()
                used = int(usage["used_bytes"]) if usage and _utc(usage["expires_at"]) > now else 0
                if used + charged_bytes > investigation_budget_bytes:
                    raise EvidenceBrokerError("investigation_budget_exhausted")
                total = used + charged_bytes
                response["investigationBytesUsed"] = total
                response["investigationBytesRemaining"] = investigation_budget_bytes - total
                cursor.execute(
                    """
                    UPDATE run_observer_evidence_requests
                    SET status=%s,response_json=%s,response_sha256=%s,charged_bytes=%s,
                        responded_at=%s,response_expires_at=%s,lease_id='',lease_expires_at=NULL
                    WHERE request_id=%s
                    """,
                    (
                        response["status"], _json_dump(response), response_sha256, charged_bytes,
                        _mysql(now), _mysql(response_expires_at), row["request_id"],
                    ),
                )
                cursor.execute(
                    """
                    INSERT INTO run_observer_evidence_investigation_usage
                    (investigation_id,used_bytes,last_seen_at,expires_at) VALUES (%s,%s,%s,%s)
                    ON DUPLICATE KEY UPDATE used_bytes=VALUES(used_bytes),
                      last_seen_at=VALUES(last_seen_at),expires_at=VALUES(expires_at)
                    """,
                    (row["investigation_id"], total, _mysql(now), _mysql(investigation_expires_at)),
                )
                self._insert_audit(cursor, _audit_from_request(request, "responded", now, outcome=response["status"], reason=response.get("reason", "")))
            connection.commit()
        return {"ok": True, "accepted": True}

    def get_response(self, request_id: str, *, now: datetime) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                self._expire_requests(cursor, now, request_id=request_id)
                cursor.execute(
                    """
                    SELECT response_json
                    FROM run_observer_evidence_requests
                    WHERE request_id=%s AND response_json IS NOT NULL
                      AND (response_expires_at IS NULL OR response_expires_at>%s)
                    """,
                    (request_id, _mysql(now)),
                )
                row = cursor.fetchone()
            connection.commit()
        return _json_load(row["response_json"]) if row else None

    def get_log_file_export_manifest(
        self, scope: LogFileExportScope, *, now: datetime
    ) -> dict[str, Any]:
        """Read only JSON attachment metadata; the 20 MiB content is not selected."""

        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                self._expire_requests(cursor, now, request_id=scope.request_id)
                cursor.execute(
                    """
                    SELECT request_id,tenant_id,owner_user_id,device_id,workspace_id,
                           canonical_run_key,run_id,attempt_id,component_name,
                           investigation_id,requester_user_id,requester_name,purpose,
                           request_json,status,response_sha256,responded_at,response_expires_at,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.requestId')) AS response_request_id,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.status')) AS response_status,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.reason')) AS response_reason,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.source.sourceId')) AS source_id,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.source.component')) AS source_component,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.source.kind')) AS source_kind,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.attachment.filename')) AS attachment_filename,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.attachment.contentType')) AS attachment_content_type,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.attachment.lineCount')) AS attachment_line_count,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.attachment.sizeBytes')) AS attachment_size_bytes,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.attachment.sha256')) AS attachment_sha256,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.attachment.truncated')) AS attachment_truncated,
                           JSON_UNQUOTE(JSON_EXTRACT(response_json,'$.evidence.attachment.redacted')) AS attachment_redacted
                    FROM run_observer_evidence_requests
                    WHERE request_id=%s
                    """,
                    (scope.request_id,),
                )
                row = cursor.fetchone()
            connection.commit()
        if not row:
            raise EvidenceBrokerError("log_file_export_not_found")
        request = _request_from_row(row)
        source_id = _log_file_manifest_scope_source(request, scope)
        status = str(row.get("status") or "")
        if status != "fulfilled":
            return _nonfulfilled_log_file_manifest(
                request,
                status=status,
                reason=str(row.get("response_reason") or "")[:128],
            )

        response_expires_at = row.get("response_expires_at")
        if (
            not isinstance(response_expires_at, datetime)
            or _utc(response_expires_at) <= now
        ):
            return _nonfulfilled_log_file_manifest(
                request,
                status="unavailable",
                reason="log_file_export_expired",
            )
        contract = _error_log_source_contract(source_id)
        if contract is None:
            raise EvidenceBrokerError("log_file_export_source_denied")
        expected_component, expected_kind, _ = contract
        try:
            size_bytes = int(row.get("attachment_size_bytes"))
            line_count = int(row.get("attachment_line_count"))
        except (TypeError, ValueError) as exc:
            raise EvidenceBrokerError("log_file_export_response_invalid") from exc
        sha256 = str(row.get("attachment_sha256") or "")
        truncated = str(row.get("attachment_truncated") or "").lower()
        filename = validated_log_file_export_filename(
            row.get("attachment_filename"),
            source_id=source_id,
        )
        if (
            str(row.get("response_request_id") or "") != scope.request_id
            or str(row.get("response_status") or "") != "fulfilled"
            or str(row.get("source_id") or "") != source_id
            or str(row.get("source_component") or "") != expected_component
            or str(row.get("source_kind") or "") != expected_kind
            or str(row.get("attachment_content_type") or "")
            != "text/plain; charset=utf-8"
            or str(row.get("attachment_redacted") or "").lower() != "true"
            or truncated not in {"true", "false"}
            or not 0 <= size_bytes <= LOG_FILE_ATTACHMENT_MAX_BYTES
            or line_count < 0
            or re.fullmatch(r"[0-9a-f]{64}", sha256) is None
            or re.fullmatch(
                r"[0-9a-f]{64}", str(row.get("response_sha256") or "")
            )
            is None
        ):
            raise EvidenceBrokerError("log_file_export_response_invalid")
        return {
            "requestId": scope.request_id,
            "sourceId": source_id,
            "status": "fulfilled",
            "reason": "",
            "filename": filename,
            "contentType": "text/plain; charset=utf-8",
            "lineCount": line_count,
            "sizeBytes": size_bytes,
            "sha256": sha256,
            "truncated": truncated == "true",
            "redacted": True,
            "expiresAt": _utc(response_expires_at).isoformat(),
        }

    def authorize_error_log_export(
        self, scope: ErrorLogExportScope, *, now: datetime
    ) -> dict[str, Any]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT * FROM run_observer_evidence_requests WHERE request_id=%s FOR UPDATE",
                    (scope.request_id,),
                )
                row = cursor.fetchone()
                if not row:
                    connection.commit()
                    raise EvidenceBrokerError("evidence_export_not_found")
                request = _request_from_row(row)
                try:
                    if (
                        str(row.get("tenant_id") or "") != scope.tenant_id
                        or str(row.get("requester_user_id") or "")
                        != scope.requester_user_id
                        or str(row.get("owner_user_id") or "")
                        != scope.subject_user_id
                    ):
                        raise EvidenceBrokerError("evidence_export_scope_mismatch")
                    if str(row.get("status") or "") != "fulfilled":
                        raise EvidenceBrokerError("evidence_export_not_fulfilled")
                    response_expires_at = row.get("response_expires_at")
                    if (
                        row.get("response_json") is None
                        or not isinstance(response_expires_at, datetime)
                        or _utc(response_expires_at) <= now
                    ):
                        cursor.execute(
                            "UPDATE run_observer_evidence_requests "
                            "SET response_json=NULL,response_sha256='',response_expires_at=NULL "
                            "WHERE request_id=%s",
                            (scope.request_id,),
                        )
                        raise EvidenceBrokerError("evidence_export_expired")
                    responded_at = row.get("responded_at")
                    if not isinstance(responded_at, datetime):
                        raise EvidenceBrokerError("evidence_export_response_invalid")
                    try:
                        response = _json_load(row["response_json"])
                    except (TypeError, ValueError, UnicodeError) as exc:
                        raise EvidenceBrokerError(
                            "evidence_export_response_invalid"
                        ) from exc
                    exported = _build_error_log_export(
                        request,
                        response,
                        str(row.get("response_sha256") or ""),
                        responded_at=_utc(responded_at),
                        response_expires_at=_utc(response_expires_at),
                    )
                except EvidenceBrokerError as exc:
                    self._insert_audit(
                        cursor,
                        _error_log_export_audit(
                            request,
                            scope,
                            "error_log_export_denied",
                            now,
                            outcome="denied",
                            reason=str(exc),
                        ),
                    )
                    connection.commit()
                    raise
                self._insert_audit(
                    cursor,
                    _error_log_export_audit(
                        request,
                        scope,
                        "error_log_exported",
                        now,
                        outcome="delivered",
                        line_count=int(exported["lineCount"]),
                        response_sha256=str(exported["responseSha256"]),
                    ),
                )
            connection.commit()
        return exported

    def authorize_log_file_export(
        self, scope: LogFileExportScope, *, now: datetime
    ) -> dict[str, Any]:
        """Authorize one registered-source attachment without copying paths."""

        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT * FROM run_observer_evidence_requests WHERE request_id=%s FOR UPDATE",
                    (scope.request_id,),
                )
                row = cursor.fetchone()
                if not row:
                    connection.commit()
                    raise EvidenceBrokerError("log_file_export_not_found")
                request = _request_from_row(row)
                try:
                    if (
                        str(row.get("tenant_id") or "") != scope.tenant_id
                        or str(row.get("requester_user_id") or "")
                        != scope.requester_user_id
                        or str(row.get("owner_user_id") or "")
                        != scope.subject_user_id
                    ):
                        raise EvidenceBrokerError("log_file_export_scope_mismatch")
                    if str(row.get("status") or "") != "fulfilled":
                        raise EvidenceBrokerError("log_file_export_not_fulfilled")
                    response_expires_at = row.get("response_expires_at")
                    if (
                        row.get("response_json") is None
                        or not isinstance(response_expires_at, datetime)
                        or _utc(response_expires_at) <= now
                    ):
                        cursor.execute(
                            "UPDATE run_observer_evidence_requests "
                            "SET response_json=NULL,response_sha256='',response_expires_at=NULL "
                            "WHERE request_id=%s",
                            (scope.request_id,),
                        )
                        raise EvidenceBrokerError("log_file_export_expired")
                    responded_at = row.get("responded_at")
                    if not isinstance(responded_at, datetime):
                        raise EvidenceBrokerError("log_file_export_response_invalid")
                    try:
                        response = _json_load(row["response_json"])
                    except (TypeError, ValueError, UnicodeError) as exc:
                        raise EvidenceBrokerError(
                            "log_file_export_response_invalid"
                        ) from exc
                    exported = _build_log_file_export(
                        request,
                        response,
                        str(row.get("response_sha256") or ""),
                        responded_at=_utc(responded_at),
                        response_expires_at=_utc(response_expires_at),
                    )
                except EvidenceBrokerError as exc:
                    self._insert_audit(
                        cursor,
                        _log_file_export_audit(
                            request,
                            scope,
                            "log_file_export_denied",
                            now,
                            outcome="denied",
                            reason=str(exc),
                        ),
                    )
                    connection.commit()
                    raise
                self._insert_audit(
                    cursor,
                    _log_file_export_audit(
                        request,
                        scope,
                        "log_file_exported",
                        now,
                        outcome="delivered",
                        size_bytes=int(exported["sizeBytes"]),
                        response_sha256=str(exported["responseSha256"]),
                    ),
                )
            connection.commit()
        return exported

    def cancel(self, request_id: str, *, now: datetime, reason: str) -> None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM run_observer_evidence_requests WHERE request_id=%s FOR UPDATE", (request_id,))
                row = cursor.fetchone()
                if row and row["status"] not in _TERMINAL_STATUSES:
                    response = {"requestId": request_id, "status": "unavailable", "reason": reason}
                    cursor.execute(
                        "UPDATE run_observer_evidence_requests SET status='unavailable',response_json=%s,responded_at=%s,lease_id='',lease_expires_at=NULL WHERE request_id=%s",
                        (_json_dump(response), _mysql(now), request_id),
                    )
                    self._insert_audit(cursor, _audit_from_request(_request_from_row(row), "cancelled", now, outcome="unavailable", reason=reason))
            connection.commit()

    def cleanup(self, *, now: datetime, terminal_before: datetime, registration_before: datetime) -> dict[str, int]:
        counts: dict[str, int] = {}
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                self._expire_requests(cursor, now)
                cursor.execute(
                    """
                    UPDATE run_observer_evidence_requests
                    SET response_json=NULL,response_sha256='',response_expires_at=NULL
                    WHERE response_json IS NOT NULL
                      AND response_expires_at IS NOT NULL
                      AND response_expires_at<=%s
                    LIMIT 1000
                    """,
                    (_mysql(now),),
                )
                counts["responses"] = int(cursor.rowcount)
                cursor.execute(
                    "DELETE FROM run_observer_evidence_requests WHERE status IN ('fulfilled','unavailable','denied','failed','expired') AND COALESCE(responded_at,expires_at)<%s LIMIT 1000",
                    (_mysql(terminal_before),),
                )
                counts["requests"] = int(cursor.rowcount)
                cursor.execute(
                    "DELETE FROM run_observer_helper_registrations WHERE expires_at<%s LIMIT 1000",
                    (_mysql(registration_before),),
                )
                counts["registrations"] = int(cursor.rowcount)
                cursor.execute(
                    "DELETE FROM run_observer_evidence_investigation_usage WHERE expires_at<%s LIMIT 1000",
                    (_mysql(now),),
                )
                counts["usage"] = int(cursor.rowcount)
            connection.commit()
        return counts

    def _expire_requests(
        self,
        cursor: Any,
        now: datetime,
        *,
        helper_key: str = "",
        request_id: str = "",
    ) -> None:
        conditions = ["status IN ('queued','leased')", "expires_at<=%s"]
        params: list[Any] = [_mysql(now)]
        if helper_key:
            conditions.append("helper_key=%s")
            params.append(helper_key)
        if request_id:
            conditions.append("request_id=%s")
            params.append(request_id)
        where = " AND ".join(conditions)
        cursor.execute(f"SELECT * FROM run_observer_evidence_requests WHERE {where} FOR UPDATE", tuple(params))
        rows = cursor.fetchall()
        for row in rows:
            response = {"requestId": row["request_id"], "status": "unavailable", "reason": "request_expired"}
            cursor.execute(
                "UPDATE run_observer_evidence_requests SET status='expired',response_json=%s,responded_at=%s,lease_id='',lease_expires_at=NULL WHERE request_id=%s",
                (_json_dump(response), _mysql(now), row["request_id"]),
            )
            self._insert_audit(cursor, _audit_from_request(_request_from_row(row), "expired", now, outcome="unavailable", reason="request_expired"))

    @staticmethod
    def _insert_audit(cursor: Any, audit: dict[str, Any]) -> None:
        cursor.execute(
            """
            INSERT INTO run_observer_evidence_access_audit
            (audit_id,request_id,action_name,tenant_id,requester_user_id,requester_name,
             subject_user_id,device_id,workspace_id,canonical_run_key,run_id,purpose,
             component_name,outcome,reason,scope_json,occurred_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            """,
            (
                audit["auditId"], audit["requestId"], audit["action"], audit["tenantId"],
                audit["requesterUserId"], audit["requesterName"], audit["subjectUserId"],
                audit["deviceId"], audit["workspaceId"], audit["canonicalRunKey"],
                audit["runId"], audit["purpose"], audit["component"], audit["outcome"],
                audit["reason"], _json_dump(audit["scope"]), _mysql(audit["occurredAt"]),
            ),
        )


class DurableEvidenceBroker:
    """Helper/Agent 的持久 rendezvous；数据库是唯一事实源，Condition 仅减少本进程延迟。"""

    def __init__(
        self,
        repository: DurableEvidenceRepository,
        *,
        investigation_budget_bytes: int = 128 * 1024 * 1024,
        maximum_pending: int = 10_000,
        maximum_per_helper: int = 64,
        request_ttl_seconds: float = 24 * 60 * 60,
        lease_seconds: float = 45.0,
        attachment_lease_seconds: float = 10 * 60.0,
        registration_ttl_seconds: float = 10 * 60.0,
        response_ttl_seconds: float = 24 * 60 * 60,
        investigation_ttl_seconds: float = 15 * 60.0,
        terminal_retention_seconds: float = 7 * 24 * 60 * 60,
        registration_retention_seconds: float = 7 * 24 * 60 * 60,
        cleanup_interval_seconds: float = 60.0,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._repository = repository
        self._budget = investigation_budget_bytes
        self._maximum_pending = maximum_pending
        self._maximum_per_helper = maximum_per_helper
        self._request_ttl = request_ttl_seconds
        self._lease_seconds = lease_seconds
        self._attachment_lease_seconds = max(
            lease_seconds, attachment_lease_seconds
        )
        self._registration_ttl = registration_ttl_seconds
        self._response_ttl = response_ttl_seconds
        self._investigation_ttl = investigation_ttl_seconds
        self._terminal_retention = terminal_retention_seconds
        self._registration_retention = registration_retention_seconds
        self._cleanup_interval = max(5.0, cleanup_interval_seconds)
        self._clock = clock
        self._condition = threading.Condition(threading.RLock())
        self._stop = threading.Event()
        self._cleanup_thread: threading.Thread | None = None

    def initialize(self) -> None:
        self._repository.initialize()

    def start(self) -> None:
        if self._cleanup_thread and self._cleanup_thread.is_alive():
            return
        self._stop.clear()
        self._cleanup_thread = threading.Thread(target=self._cleanup_loop, name="run-observer-evidence-retention", daemon=True)
        self._cleanup_thread.start()

    def close(self) -> None:
        self._stop.set()
        if self._cleanup_thread:
            self._cleanup_thread.join(timeout=5)
        self._repository.close()

    def register(self, registration: HelperRegistration) -> dict[str, Any]:
        now = self._now()
        self._repository.register(
            registration,
            now=now,
            expires_at=now + timedelta(seconds=self._registration_ttl),
        )
        with self._condition:
            self._condition.notify_all()
        return {"ok": True, "registered": True, "logicalSourceCount": len(registration.logicalSources)}

    def resolve_registered_device(
        self,
        *,
        source_system: str,
        environment: str,
        instance_id: str,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str = "",
    ) -> str:
        return self._repository.resolve_registered_device(
            source_system=source_system,
            environment=environment,
            instance_id=instance_id,
            tenant_id=tenant_id,
            owner_user_id=owner_user_id,
            requested_device_id=requested_device_id,
            now=self._now(),
        )

    def resolve_active_helper_runtime_session(
        self,
        *,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str = "",
    ) -> ActiveHelperRuntimeSession:
        """解析唯一、仍在线且具备当前绑定会话日志源的 Helper。"""

        now = self._now()
        registrations = self._repository.find_active_registrations(
            tenant_id=tenant_id,
            owner_user_id=owner_user_id,
            requested_device_id=requested_device_id,
            now=now,
            limit=2,
        )
        if not registrations:
            raise EvidenceBrokerError("helper_session_not_registered")
        if len(registrations) != 1:
            raise EvidenceBrokerError("helper_session_ambiguous")
        registration = registrations[0]
        if not _helper_runtime_source_registered(registration):
            raise EvidenceBrokerError("helper_runtime_source_not_registered")
        binding_session = _binding_session(registration)
        if not binding_session:
            raise EvidenceBrokerError("helper_binding_session_scope_missing")
        session_id, started_at = binding_session
        if started_at > now:
            raise EvidenceBrokerError("helper_binding_session_start_invalid")
        source = registration.get("source") or {}
        scope = registration.get("scope") or {}
        required_values = {
            "source_system": str(source.get("system") or ""),
            "environment": str(source.get("environment") or ""),
            "instance_id": str(source.get("instanceId") or ""),
            "device_id": str(source.get("deviceId") or ""),
            "tenant_id": str(scope.get("tenantId") or ""),
            "owner_user_id": str(scope.get("ownerUserId") or ""),
        }
        if (
            not all(required_values.values())
            or required_values["tenant_id"] != tenant_id
            or required_values["owner_user_id"] != owner_user_id
            or (requested_device_id and required_values["device_id"] != requested_device_id)
        ):
            raise EvidenceBrokerError("helper_binding_session_scope_invalid")
        return ActiveHelperRuntimeSession(
            **required_values,
            workspace_id=str(scope.get("workspaceId") or ""),
            session_id=session_id,
            started_at=started_at,
            logical_sources=_binding_logical_sources(registration),
        )

    def poll(
        self,
        *,
        source_system: str,
        environment: str,
        instance_id: str,
        tenant_id: str,
        owner_user_id: str,
        wait_seconds: float,
        limit: int = 20,
        device_id: str = "",
        workspace_id: str = "",
    ) -> list[dict[str, Any]]:
        key = evidence_helper_key(
            source_system, environment, instance_id, tenant_id, owner_user_id, device_id, workspace_id
        )
        deadline = self._clock() + min(25.0, max(0.0, wait_seconds))
        while True:
            now = self._now()
            requests = self._repository.poll(
                key,
                now=now,
                lease_expires_at=now + timedelta(seconds=self._lease_seconds),
                attachment_lease_expires_at=now
                + timedelta(seconds=self._attachment_lease_seconds),
                limit=min(20, max(1, limit)),
            )
            if requests:
                return requests
            remaining = deadline - self._clock()
            if remaining <= 0:
                return []
            with self._condition:
                self._condition.wait(min(remaining, 0.5))

    def enqueue(self, spec: EvidenceRequestSpec) -> str:
        public = spec.model_dump(
            mode="json",
            exclude={
                "sourceSystem", "environment", "tenantId", "ownerUserId", "deviceId",
                "workspaceId", "investigationId", "requesterUserId", "requesterName", "purpose",
                "canonicalRunKey", "bindingSessionId",
            },
        )
        public["timeRange"] = {
            "start": public["timeRange"].get("start") or "",
            "end": public["timeRange"].get("end") or "",
        }
        now = self._now()
        request_id, _ = self._repository.enqueue(
            spec,
            public,
            now=now,
            expires_at=now + timedelta(seconds=self._request_ttl),
            maximum_pending=self._maximum_pending,
            maximum_per_helper=self._maximum_per_helper,
            investigation_budget_bytes=self._budget,
            investigation_expires_at=now + timedelta(seconds=self._investigation_ttl),
        )
        with self._condition:
            self._condition.notify_all()
        return request_id

    def request_and_wait(
        self,
        spec: EvidenceRequestSpec,
        *,
        wait_seconds: float = 8.0,
        persist_on_timeout: bool = True,
    ) -> dict[str, Any]:
        request_id = self.enqueue(spec)
        deadline = self._clock() + max(0.0, wait_seconds)
        while True:
            response = self._repository.get_response(request_id, now=self._now())
            if response:
                return response
            remaining = deadline - self._clock()
            if remaining <= 0:
                if not persist_on_timeout:
                    self._repository.cancel(request_id, now=self._now(), reason="helper_timeout")
                return {"requestId": request_id, "status": "pending", "reason": "helper_timeout"}
            with self._condition:
                self._condition.wait(min(remaining, 0.5))

    def respond(self, envelope: EvidenceResponseEnvelope) -> dict[str, Any]:
        response = _normalize_response_attachment(
            envelope.response.model_dump(mode="json", exclude_none=True)
        )
        attachment_charge = _attachment_charge_bytes(response)
        encoded_evidence = json.dumps(
            response.get("evidence") or {},
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        charged = max(
            int(response.get("returnedBytes") or 0),
            attachment_charge if attachment_charge is not None else len(encoded_evidence),
        )
        key = evidence_helper_key(
            envelope.source.system,
            envelope.source.environment,
            envelope.source.instanceId,
            envelope.scope.tenantId,
            envelope.scope.ownerUserId,
            envelope.source.deviceId,
            envelope.scope.workspaceId,
        )
        now = self._now()
        response_expires_at = now + timedelta(seconds=self._response_ttl)
        response["responseExpiresAt"] = response_expires_at.isoformat()
        response_hash = _helper_response_sha256(response)
        result = self._repository.respond(
            key,
            envelope,
            response,
            response_hash,
            charged,
            now=now,
            response_expires_at=response_expires_at,
            investigation_budget_bytes=self._budget,
            investigation_expires_at=now + timedelta(seconds=self._investigation_ttl),
        )
        with self._condition:
            self._condition.notify_all()
        return result

    def get_log_file_export_manifest(
        self,
        request_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        subject_user_id: str,
        requester_name: str = "",
    ) -> dict[str, Any]:
        """Resolve late attachment state without returning or auditing content."""

        scope = _validated_log_file_export_scope(
            request_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
            requester_name=requester_name,
            subject_user_id=subject_user_id,
        )
        return self._repository.get_log_file_export_manifest(scope, now=self._now())

    def authorize_error_log_export(
        self,
        request_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        subject_user_id: str,
        requester_name: str = "",
    ) -> dict[str, Any]:
        """Authorize and audit one redacted diagnostics error-page export."""

        scope = _validated_error_log_export_scope(
            request_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
            requester_name=requester_name,
            subject_user_id=subject_user_id,
        )
        return self._repository.authorize_error_log_export(scope, now=self._now())

    def authorize_log_file_export(
        self,
        request_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        subject_user_id: str,
        requester_name: str = "",
    ) -> dict[str, Any]:
        """Authorize and audit one complete redacted registered-source attachment."""

        scope = _validated_log_file_export_scope(
            request_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
            requester_name=requester_name,
            subject_user_id=subject_user_id,
        )
        return self._repository.authorize_log_file_export(scope, now=self._now())

    def cleanup(self) -> dict[str, int]:
        now = self._now()
        return self._repository.cleanup(
            now=now,
            terminal_before=now - timedelta(seconds=self._terminal_retention),
            registration_before=now - timedelta(seconds=self._registration_retention),
        )

    def _cleanup_loop(self) -> None:
        while not self._stop.wait(self._cleanup_interval):
            try:
                self.cleanup()
            except Exception:
                # 后台保留清理不得影响取证主链路；下一周期重试。
                continue

    def _now(self) -> datetime:
        return datetime.fromtimestamp(self._clock(), tz=timezone.utc)


def _request_from_row(row: dict[str, Any]) -> dict[str, Any]:
    public = _json_load(row.get("request_json") or "{}")
    binding_session_id = str(public.pop("_bindingSessionId", "") or "")
    return {
        **public,
        "requestId": row["request_id"],
        "tenantId": row.get("tenant_id") or "",
        "ownerUserId": row.get("owner_user_id") or "",
        "deviceId": row.get("device_id") or "",
        "workspaceId": row.get("workspace_id") or "",
        "canonicalRunKey": row.get("canonical_run_key") or "",
        "runId": row.get("run_id") or "",
        "attemptId": row.get("attempt_id") or "",
        "component": row.get("component_name") or "",
        "investigationId": row.get("investigation_id") or "",
        "requesterUserId": row.get("requester_user_id") or "",
        "requesterName": row.get("requester_name") or "",
        "purpose": row.get("purpose") or "",
        "bindingSessionId": binding_session_id,
    }


def _json_dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


def _json_load(value: object) -> dict[str, Any]:
    if isinstance(value, dict):
        return dict(value)
    if isinstance(value, (bytes, bytearray)):
        value = value.decode("utf-8")
    return json.loads(str(value))


def _mysql(value: datetime) -> datetime:
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
