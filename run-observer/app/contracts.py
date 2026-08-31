from __future__ import annotations

import json
import hashlib
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import StrEnum
from typing import Any, Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class EventType(StrEnum):
    RUN_STARTED = "run.started"
    RUN_RESUMED = "run.resumed"
    STEP_STARTED = "run.step.started"
    STEP_FINISHED = "run.step.finished"
    PROGRESS = "run.progress"
    HEARTBEAT = "run.heartbeat"
    LOG = "run.log"
    ARTIFACT = "run.artifact"
    SUCCEEDED = "run.succeeded"
    PARTIAL = "run.partial"
    FAILED = "run.failed"
    INTERRUPTED = "run.interrupted"
    CANCELED = "run.canceled"


TERMINAL_EVENT_TYPES = {
    EventType.SUCCEEDED,
    EventType.PARTIAL,
    EventType.FAILED,
    EventType.INTERRUPTED,
    EventType.CANCELED,
}

INTERNAL_STORAGE_KEYS = {
    "bucket",
    "objectkey",
    "signedurl",
    "presignedurl",
}
TERMINAL_OUTCOME_VALUES = {
    "initiator": {"user", "operator", "system", "scheduler", "unknown"},
    "failureDomain": {"none", "business", "technical", "unknown"},
}
TERMINAL_COUNT_KEYS = {
    "completedCount",
    "successCount",
    "missingCount",
    "incompleteCount",
    "notFoundCount",
    "totalCount",
    "expectedCount",
}


def _normalized_key(value: Any) -> str:
    return "".join(character for character in str(value).lower() if character.isalnum())


def _find_internal_storage_key(value: Any) -> str:
    if isinstance(value, dict):
        for key, item in value.items():
            if _normalized_key(key) in INTERNAL_STORAGE_KEYS:
                return str(key)
            nested = _find_internal_storage_key(item)
            if nested:
                return nested
    elif isinstance(value, list):
        for item in value:
            nested = _find_internal_storage_key(item)
            if nested:
                return nested
    return ""


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


SafeId = Annotated[str, Field(min_length=1, max_length=128)]


class RunScopeKind(StrEnum):
    """Trusted aggregation boundary used to isolate externally reused run IDs."""

    TENANT = "tenant"
    OWNER = "owner"
    INSTANCE = "instance"
    LEGACY = "legacy"


@dataclass(frozen=True, slots=True)
class CanonicalRunIdentity:
    canonical_run_key: str
    scope_kind: RunScopeKind
    scope_id: str

    def apply_to(self, value: dict[str, Any]) -> dict[str, Any]:
        value["canonicalRunKey"] = self.canonical_run_key
        value["scopeKind"] = self.scope_kind.value
        value["scopeId"] = self.scope_id
        return value


def canonical_run_key(
    source_system: str,
    environment: str,
    scope_kind: str,
    scope_id: str,
    instance_id: str,
    run_id: str,
) -> str:
    """Return an opaque, stable key without persisting raw composite identities.

    Length-prefixing makes the preimage unambiguous even when producer IDs contain
    punctuation.  The same expression is used by migration 007 for legacy rows.
    """

    parts = (
        "run-key-v2",
        source_system,
        environment,
        scope_kind,
        scope_id,
        instance_id,
        run_id,
    )
    preimage = "".join(f"{len(part)}:{part}" for part in parts)
    return hashlib.sha256(preimage.encode("utf-8")).hexdigest()


def derive_run_identity(
    *,
    source_system: str,
    environment: str,
    instance_id: str,
    run_id: str,
    tenant_id: str = "",
    owner_user_id: str = "",
) -> CanonicalRunIdentity:
    """Derive the key server-side; canonicalRunKey is never an ingest field."""

    tenant = tenant_id.strip()
    owner = owner_user_id.strip()
    instance = instance_id.strip()
    if tenant:
        kind, scope_id = RunScopeKind.TENANT, tenant
    elif owner:
        kind, scope_id = RunScopeKind.OWNER, owner
    elif instance:
        kind, scope_id = RunScopeKind.INSTANCE, instance
    else:
        # SourceRef currently requires instanceId, but this deterministic fallback
        # keeps migrations/imports safe if historical rows predate that contract.
        kind = RunScopeKind.LEGACY
        scope_id = canonical_run_key(
            source_system,
            environment,
            kind.value,
            "missing-scope",
            "missing-instance",
            run_id,
        )
    return CanonicalRunIdentity(
        canonical_run_key=canonical_run_key(
            source_system, environment, kind.value, scope_id, instance, run_id
        ),
        scope_kind=kind,
        scope_id=scope_id,
    )


def run_identity_from_snapshot(snapshot: dict[str, Any]) -> CanonicalRunIdentity:
    kind = RunScopeKind(str(snapshot["scopeKind"]))
    scope_id = str(snapshot["scopeId"])
    expected = canonical_run_key(
        str(snapshot["sourceSystem"]),
        str(snapshot["environment"]),
        kind.value,
        scope_id,
        str(snapshot["instanceId"]),
        str(snapshot["runId"]),
    )
    supplied = str(snapshot.get("canonicalRunKey") or "")
    if supplied and supplied != expected:
        raise ValueError("canonicalRunKey does not match the trusted run scope")
    return CanonicalRunIdentity(expected, kind, scope_id)


class SourceRef(StrictModel):
    system: Annotated[str, Field(min_length=1, max_length=64)]
    instance_id: SafeId = Field(alias="instanceId")
    environment: Annotated[str, Field(min_length=1, max_length=32)]
    version: Annotated[str, Field(max_length=64)] = ""


class RunRef(StrictModel):
    run_id: SafeId = Field(alias="runId")
    module_id: SafeId = Field(alias="moduleId")
    attempt_id: SafeId = Field(alias="attemptId")
    batch_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="batchId")
    parent_run_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="parentRunId")
    trigger: Annotated[str, Field(max_length=32)] = "manual"


class ScopeRef(StrictModel):
    tenant_id: Annotated[str, Field(max_length=64)] = Field(default="", alias="tenantId")
    organization_id: Annotated[str, Field(max_length=64)] = Field(default="", alias="organizationId")
    owner_user_id: Annotated[str, Field(max_length=64)] = Field(default="", alias="ownerUserId")
    owner_name: Annotated[str, Field(max_length=128)] = Field(default="", alias="ownerName")
    device_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="deviceId")
    workspace_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="workspaceId")


class RunEvent(StrictModel):
    schema_version: str = Field(alias="schemaVersion", pattern=r"^1\.0$")
    event_id: SafeId = Field(alias="eventId")
    source: SourceRef
    run: RunRef
    scope: ScopeRef = Field(default_factory=ScopeRef)
    sequence: int = Field(ge=0)
    type: EventType
    occurred_at: datetime = Field(alias="occurredAt")
    payload: dict[str, Any] = Field(default_factory=dict)
    extensions: dict[str, Any] = Field(default_factory=dict)

    @field_validator("occurred_at")
    @classmethod
    def require_aware_datetime(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("occurredAt must include a timezone")
        return value.astimezone(timezone.utc)

    @model_validator(mode="after")
    def enforce_payload_limits(self) -> "RunEvent":
        payload_size = len(json.dumps(self.payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        extension_size = len(json.dumps(self.extensions, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        if payload_size > 32_768:
            raise ValueError("payload exceeds 32 KiB")
        if extension_size > 16_384:
            raise ValueError("extensions exceeds 16 KiB")
        if self.type == EventType.LOG:
            message = str(self.payload.get("message") or "")
            if len(message.encode("utf-8")) > 4_096:
                raise ValueError("log message exceeds 4 KiB")
        if self.type == EventType.ARTIFACT:
            forbidden_key = _find_internal_storage_key(self.payload)
            if forbidden_key:
                raise ValueError(f"artifact payload contains internal storage field: {forbidden_key}")
        if self.type in TERMINAL_EVENT_TYPES:
            for key, allowed in TERMINAL_OUTCOME_VALUES.items():
                if key not in self.payload:
                    continue
                value = str(self.payload.get(key) or "").strip().lower()
                if value not in allowed:
                    raise ValueError(f"terminal payload {key} is invalid")
            if "completionReason" in self.payload:
                reason = str(self.payload.get("completionReason") or "").strip()
                if (
                    not reason
                    or len(reason) > 64
                    or not reason.isascii()
                    or not reason.replace("_", "").isalnum()
                ):
                    raise ValueError("terminal payload completionReason must be a stable code")
            for key in TERMINAL_COUNT_KEYS.intersection(self.payload):
                value = self.payload[key]
                if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                    raise ValueError(f"terminal payload {key} must be a non-negative integer")
        return self

    def canonical_bytes(self) -> bytes:
        return json.dumps(
            self.model_dump(mode="json", by_alias=True),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")


class EventBatch(StrictModel):
    events: list[RunEvent] = Field(min_length=1, max_length=500)


class DiagnosticStep(StrictModel):
    step_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="stepId")
    name: Annotated[str, Field(min_length=1, max_length=256)]
    status: Annotated[str, Field(pattern=r"^(pending|running|success|partial|failed|skipped)$")]
    started_at: datetime | None = Field(default=None, alias="startedAt")
    finished_at: datetime | None = Field(default=None, alias="finishedAt")
    message: Annotated[str, Field(max_length=2_000)] = ""


class DiagnosticLogLine(StrictModel):
    occurred_at: datetime | None = Field(default=None, alias="occurredAt")
    level: Annotated[str, Field(max_length=16)] = "info"
    message: Annotated[str, Field(min_length=1, max_length=4_096)]
    step_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="stepId")


class DiagnosticArtifact(StrictModel):
    file_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="fileId")
    name: Annotated[str, Field(min_length=1, max_length=255)]
    size: int = Field(default=0, ge=0)
    sha256: Annotated[str, Field(pattern=r"^$|^[a-fA-F0-9]{64}$")] = ""
    role: Annotated[str, Field(max_length=32)] = "diagnostic"


class DiagnosticBundle(StrictModel):
    schema_version: str = Field(default="1.0", alias="schemaVersion", pattern=r"^1\.0$")
    bundle_id: SafeId = Field(alias="bundleId")
    source: SourceRef
    run: RunRef
    scope: ScopeRef = Field(default_factory=ScopeRef)
    captured_at: datetime = Field(alias="capturedAt")
    trigger: Annotated[str, Field(pattern=r"^(failed|partial|interrupted|manual)$")]
    helper_version: Annotated[str, Field(max_length=64)] = Field(default="", alias="helperVersion")
    steps: list[DiagnosticStep] = Field(default_factory=list, max_length=200)
    logs: list[DiagnosticLogLine] = Field(default_factory=list, max_length=300)
    artifacts: list[DiagnosticArtifact] = Field(default_factory=list, max_length=100)
    error: dict[str, Any] = Field(default_factory=dict)
    context: dict[str, Any] = Field(default_factory=dict)
    truncated: bool = False

    @field_validator("captured_at")
    @classmethod
    def require_aware_datetime(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("capturedAt must include a timezone")
        return value.astimezone(timezone.utc)

    @model_validator(mode="after")
    def enforce_bundle_size(self) -> "DiagnosticBundle":
        raw = json.dumps(self.model_dump(mode="json", by_alias=True), ensure_ascii=False).encode("utf-8")
        if len(raw) > 262_144:
            raise ValueError("diagnostic bundle exceeds 256 KiB")
        return self


class RunQuery(StrictModel):
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=20, ge=1, le=100, alias="pageSize")
    status: str = ""
    source_system: str = Field(default="", alias="sourceSystem")
    environment: str = ""
    module_id: str = Field(default="", alias="moduleId")
    outcome_category: str = Field(default="", alias="outcomeCategory")
    business_status: str = Field(default="", alias="businessStatus")
    keyword: str = ""
    tenant_id: str = Field(default="", alias="tenantId")
    owner_user_id: str = Field(default="", alias="ownerUserId")
    owner_name: str = Field(default="", alias="ownerName")
    instance_id: str = Field(default="", alias="instanceId")
    device_id: str = Field(default="", alias="deviceId")
    workspace_id: str = Field(default="", alias="workspaceId")
    canonical_run_key: Annotated[str, Field(pattern=r"^$|^[a-f0-9]{64}$")] = Field(
        default="", alias="canonicalRunKey"
    )
    scope_kind: Annotated[str, Field(pattern=r"^$|^(tenant|owner|instance|legacy)$")] = Field(
        default="", alias="scopeKind"
    )
    scope_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="scopeId")
    date_from: datetime | None = Field(default=None, alias="dateFrom")
    date_to: datetime | None = Field(default=None, alias="dateTo")


class BusinessFollowUpUpdate(StrictModel):
    status: Literal["pending", "acknowledged", "resolved"]
    actor_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="actorId")
    actor_name: Annotated[str, Field(max_length=128)] = Field(default="", alias="actorName")
    note: Annotated[str, Field(max_length=2_000)] = ""

    @field_validator("actor_id", "actor_name", "note")
    @classmethod
    def trim_business_follow_up_text(cls, value: str) -> str:
        return value.strip()


class AssistantQuestion(StrictModel):
    question: Annotated[str, Field(min_length=1, max_length=2_000)]

    @field_validator("question")
    @classmethod
    def reject_blank_question(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("question must not be blank")
        return normalized
