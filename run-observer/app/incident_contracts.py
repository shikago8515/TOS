from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from enum import StrEnum
from typing import Annotated, Any

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator

from .contracts import ScopeRef, SourceRef


class IncidentSeverity(StrEnum):
    INFO = "info"
    WARNING = "warning"
    ERROR = "error"
    FATAL = "fatal"


class IncidentRunRef(BaseModel):
    """Optional link to an automation run; incidents remain useful without it."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    run_id: Annotated[str, Field(min_length=1, max_length=128)] = Field(alias="runId")
    module_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="moduleId")
    attempt_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="attemptId")


class IncidentRequestContext(BaseModel):
    """Small request locator only; headers, bodies and query values are forbidden."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    method: Annotated[str, Field(max_length=16)] = ""
    path: Annotated[str, Field(max_length=512)] = ""
    route: Annotated[str, Field(max_length=256)] = ""
    status_code: int | None = Field(default=None, ge=100, le=599, alias="statusCode")
    request_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="requestId")
    correlation_id: Annotated[str, Field(max_length=128)] = Field(default="", alias="correlationId")
    user_agent_family: Annotated[str, Field(max_length=128)] = Field(
        default="", alias="userAgentFamily"
    )

    @field_validator("method")
    @classmethod
    def normalize_method(cls, value: str) -> str:
        return value.strip().upper()

    @field_validator("path")
    @classmethod
    def reject_query_values(cls, value: str) -> str:
        if "?" in value or "#" in value:
            raise ValueError("requestContext.path must not contain query or fragment values")
        return value


_SECRET_KEY = re.compile(
    r"(?:pass(?:word)?|pwd|token|secret|cookie|authorization|session|api[_-]?key|private[_-]?key)",
    re.IGNORECASE,
)
_INTERNAL_STORAGE_KEYS = {"bucket", "objectkey", "signedurl", "presignedurl"}
_ALLOWED_DETAIL_KEYS = {
    "name",
    "message",
    "stack",
    "reason",
    "exitCode",
    "signal",
    "urlPath",
    "view",
    "operation",
    "errorCode",
    "statusCode",
    "extra",
}


def _normalized_key(value: Any) -> str:
    return "".join(character for character in str(value).lower() if character.isalnum())


def _find_forbidden_key(value: Any, *, path: str = "details") -> str:
    if isinstance(value, dict):
        for key, item in value.items():
            name = str(key)
            normalized = _normalized_key(name)
            if _SECRET_KEY.search(name) or normalized in _INTERNAL_STORAGE_KEYS:
                return f"{path}.{name}"
            nested = _find_forbidden_key(item, path=f"{path}.{name}")
            if nested:
                return nested
    elif isinstance(value, list):
        for index, item in enumerate(value):
            nested = _find_forbidden_key(item, path=f"{path}[{index}]")
            if nested:
                return nested
    return ""


def _json_bytes(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str).encode("utf-8"))


class Incident(BaseModel):
    """Portable error occurrence accepted from web, backend and desktop helpers."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    schema_version: str = Field(default="1.0", alias="schemaVersion", pattern=r"^1\.0$")
    incident_id: Annotated[str, Field(min_length=1, max_length=128)] = Field(alias="incidentId")
    source: SourceRef
    scope: ScopeRef = Field(default_factory=ScopeRef)
    component: Annotated[str, Field(max_length=128)] = ""
    kind: Annotated[str, Field(min_length=1, max_length=128)] = Field(
        validation_alias=AliasChoices("kind", "type"),
        serialization_alias="kind",
    )
    severity: IncidentSeverity = IncidentSeverity.ERROR
    occurred_at: datetime = Field(alias="occurredAt")
    message: Annotated[str, Field(min_length=1, max_length=4_096)] = Field(
        validation_alias=AliasChoices("message", "summary"),
        serialization_alias="message",
    )
    stack_summary: Annotated[str, Field(max_length=16_384)] = Field(
        default="", alias="stackSummary"
    )
    request_context: IncidentRequestContext | None = Field(default=None, alias="requestContext")
    run_ref: IncidentRunRef | None = Field(default=None, alias="runRef")
    initiator: Annotated[
        str,
        Field(pattern=r"^(unknown|user|operator|system|scheduler)$"),
    ] = "unknown"
    failure_domain: Annotated[
        str,
        Field(pattern=r"^(unknown|none|business|technical)$"),
    ] = Field(default="unknown", alias="failureDomain")
    completion_reason: Annotated[
        str,
        Field(pattern=r"^$|^[A-Za-z0-9_]{1,64}$"),
    ] = Field(default="", alias="completionReason")
    fingerprint: Annotated[str, Field(pattern=r"^$|^[a-fA-F0-9]{64}$")] = ""
    details: dict[str, Any] = Field(default_factory=dict)

    @field_validator("occurred_at")
    @classmethod
    def require_aware_datetime(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("occurredAt must include a timezone")
        return value.astimezone(timezone.utc)

    @model_validator(mode="after")
    def normalize_and_enforce_limits(self) -> "Incident":
        component = self.component.strip()
        if not component:
            component = "renderer" if self.kind.startswith("renderer.") else "electron-main"
            if not (
                self.kind.startswith("renderer.")
                or self.kind.startswith("process.")
            ):
                component = "unknown"
            object.__setattr__(self, "component", component)

        unknown_detail_keys = sorted(set(self.details) - _ALLOWED_DETAIL_KEYS)
        if unknown_detail_keys:
            raise ValueError(f"details contains unsupported field: {unknown_detail_keys[0]}")
        forbidden = _find_forbidden_key(self.details)
        if forbidden:
            raise ValueError(f"incident contains forbidden secret or storage field: {forbidden}")
        if _json_bytes(self.details) > 32_768:
            raise ValueError("details exceeds 32 KiB")

        if not self.stack_summary:
            nested_stack = str(self.details.get("stack") or "")
            if nested_stack:
                object.__setattr__(self, "stack_summary", nested_stack[:16_384])

        if not self.fingerprint:
            stable_stack = "\n".join(self.stack_summary.splitlines()[:12])
            normalized_message = re.sub(r"\b\d+\b", "#", self.message.lower())[:2_000]
            seed = "|".join(
                (
                    self.source.system,
                    self.source.environment,
                    self.component,
                    self.kind,
                    stable_stack,
                    normalized_message,
                )
            )
            object.__setattr__(self, "fingerprint", hashlib.sha256(seed.encode("utf-8")).hexdigest())

        if _json_bytes(self.model_dump(mode="json", by_alias=True)) > 65_536:
            raise ValueError("incident exceeds 64 KiB")
        return self

    def canonical_bytes(self) -> bytes:
        return json.dumps(
            self.model_dump(mode="json", by_alias=True),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")


class IncidentBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    incidents: list[Incident] = Field(min_length=1, max_length=200)


class IncidentQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=20, ge=1, le=100, alias="pageSize")
    status: str = Field(default="", max_length=64)
    severity: str = ""
    source_system: str = Field(default="", alias="sourceSystem", max_length=64)
    environment: str = Field(default="", max_length=32)
    component: str = Field(default="", max_length=128)
    kind: str = Field(default="", max_length=128)
    tenant_id: str = Field(default="", alias="tenantId", max_length=64)
    scope_kind: str = Field(default="", alias="scopeKind", pattern=r"^$|^(tenant|owner|instance)$")
    scope_id: str = Field(default="", alias="scopeId", max_length=128)
    keyword: str = Field(default="", max_length=128)
    date_from: datetime | None = Field(default=None, alias="dateFrom")
    date_to: datetime | None = Field(default=None, alias="dateTo")

    @model_validator(mode="after")
    def require_complete_scope_filter(self) -> "IncidentQuery":
        if bool(self.scope_kind) != bool(self.scope_id.strip()):
            raise ValueError("scopeKind and scopeId must be supplied together")
        statuses = {value.strip() for value in self.status.split(",") if value.strip()}
        if not statuses.issubset({"open", "investigating", "resolved", "ignored"}):
            raise ValueError("unsupported incident status")
        return self


class IncidentAssistantQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: Annotated[str, Field(min_length=1, max_length=2_000)]

    @field_validator("question")
    @classmethod
    def reject_blank_question(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("question must not be blank")
        return normalized
