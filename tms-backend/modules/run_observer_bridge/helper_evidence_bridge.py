from __future__ import annotations

import json
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from utils.request_identity import DataScope


MAX_EVIDENCE_PAGE_BYTES = 2 * 1024 * 1024
_FORBIDDEN_FIELD = re.compile(
    r"path|file|sql|url|uri|dsn|command|shell|bucket|object.?key|signed", re.IGNORECASE
)
_SAFE_CAPABILITY = re.compile(r"^[A-Za-z][A-Za-z0-9._-]{0,63}$")


def _required_identifier(value: str) -> str:
    normalized = value.strip()
    if not normalized or "\r" in normalized or "\n" in normalized:
        raise ValueError("invalid identifier")
    return normalized


def _optional_identifier(value: str) -> str:
    normalized = value.strip()
    if "\r" in normalized or "\n" in normalized:
        raise ValueError("invalid identifier")
    return normalized


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LogicalEvidenceSource(_StrictModel):
    sourceId: str = Field(min_length=1, max_length=128)
    kind: str = Field(min_length=1, max_length=32)
    component: str = Field(min_length=1, max_length=128)
    label: str = Field(default="", max_length=128)
    capabilities: list[str] = Field(default_factory=list, max_length=16)

    @field_validator("sourceId", "kind", "component")
    @classmethod
    def validate_identifiers(cls, value: str) -> str:
        return _required_identifier(value)

    @field_validator("capabilities")
    @classmethod
    def validate_capabilities(cls, values: list[str]) -> list[str]:
        normalized: list[str] = []
        for value in values:
            item = value.strip()
            if not _SAFE_CAPABILITY.fullmatch(item) or _FORBIDDEN_FIELD.search(item):
                raise ValueError("unsafe logical source capability")
            normalized.append(item)
        return normalized


class HelperRegistrationRequest(_StrictModel):
    instanceId: str = Field(min_length=1, max_length=128)
    helperVersion: str = Field(default="", max_length=64)
    capabilities: dict[str, bool | int | str] = Field(default_factory=dict)
    logicalSources: list[LogicalEvidenceSource] = Field(default_factory=list, max_length=128)

    @field_validator("instanceId")
    @classmethod
    def validate_instance_id(cls, value: str) -> str:
        return _required_identifier(value)

    @field_validator("capabilities")
    @classmethod
    def validate_helper_capabilities(
        cls, capabilities: dict[str, bool | int | str]
    ) -> dict[str, bool | int | str]:
        if len(capabilities) > 64:
            raise ValueError("too many helper capabilities")
        for key, value in capabilities.items():
            if not _SAFE_CAPABILITY.fullmatch(key) or _FORBIDDEN_FIELD.search(key):
                raise ValueError("unsafe helper capability")
            if isinstance(value, str) and len(value) > 128:
                raise ValueError("helper capability value is too long")
            if isinstance(value, int) and not isinstance(value, bool) and abs(value) > 2**31 - 1:
                raise ValueError("helper capability value is out of range")
        return capabilities


class EvidenceTimeRange(_StrictModel):
    start: str = Field(default="", max_length=64)
    end: str = Field(default="", max_length=64)

    @field_validator("start", "end")
    @classmethod
    def validate_timestamp(cls, value: str) -> str:
        if not value:
            return value
        try:
            datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError("invalid evidence timestamp") from exc
        return value


class EvidenceRequest(_StrictModel):
    requestId: str = Field(min_length=1, max_length=128)
    instanceId: str = Field(min_length=1, max_length=128)
    runId: str = Field(default="", max_length=128)
    attemptId: str = Field(default="", max_length=128)
    stepId: str = Field(default="", max_length=128)
    component: str = Field(min_length=1, max_length=128)
    timeRange: EvidenceTimeRange = Field(default_factory=EvidenceTimeRange)
    cursor: str = Field(default="", max_length=1024)
    direction: Literal["before", "after", "both"] = "both"
    maxLines: int = Field(default=500, ge=1, le=5000)
    maxBytes: int = Field(default=262_144, ge=4096, le=MAX_EVIDENCE_PAGE_BYTES)
    query: str = Field(default="", max_length=512)

    @field_validator("requestId", "instanceId", "component")
    @classmethod
    def validate_required_identifiers(cls, value: str) -> str:
        return _required_identifier(value)

    @field_validator("runId", "attemptId", "stepId")
    @classmethod
    def validate_optional_identifiers(cls, value: str) -> str:
        return _optional_identifier(value)


class EvidenceLine(_StrictModel):
    lineNumber: int = Field(ge=1)
    level: Literal["info", "warning", "error"] = "info"
    message: str = Field(max_length=16_384)
    sourceId: str = Field(min_length=1, max_length=128)

    @field_validator("sourceId")
    @classmethod
    def validate_source_id(cls, value: str) -> str:
        return _required_identifier(value)


class EvidencePage(_StrictModel):
    source: LogicalEvidenceSource
    lines: list[EvidenceLine] = Field(default_factory=list, max_length=5000)
    refs: list[dict[str, str]] = Field(default_factory=list, max_length=0)
    sourceTruncated: bool = False


class EvidenceResponseRequest(_StrictModel):
    requestId: str = Field(min_length=1, max_length=128)
    status: Literal["fulfilled", "unavailable", "denied", "failed"]
    reason: str = Field(default="", max_length=256)
    nextCursor: str = Field(default="", max_length=1024)
    previousCursor: str = Field(default="", max_length=1024)
    hasMore: bool = False
    returnedBytes: int = Field(default=0, ge=0, le=MAX_EVIDENCE_PAGE_BYTES)
    evidence: EvidencePage | None = None

    @field_validator("requestId")
    @classmethod
    def validate_request_id(cls, value: str) -> str:
        return _required_identifier(value)

    @model_validator(mode="after")
    def validate_page_size(self) -> "EvidenceResponseRequest":
        if self.status == "fulfilled" and self.evidence is None:
            raise ValueError("fulfilled evidence response requires an evidence page")
        page = self.evidence.model_dump(mode="json") if self.evidence is not None else {}
        actual_bytes = len(
            json.dumps(page, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        )
        if actual_bytes > MAX_EVIDENCE_PAGE_BYTES:
            raise ValueError("evidence page exceeds 2 MiB")
        return self


class _ObserverClient(Protocol):
    @property
    def source_system(self) -> str: ...

    @property
    def environment(self) -> str: ...

    async def register_helper(self, registration: dict[str, Any]) -> dict[str, Any]: ...

    async def poll_evidence_requests(self, query: dict[str, Any]) -> dict[str, Any]: ...

    async def ingest_evidence_response(self, envelope: dict[str, Any]) -> dict[str, Any]: ...


@dataclass(frozen=True, slots=True)
class _Registration:
    instance_id: str
    owner_key: tuple[str, str]
    expires_at: float


@dataclass(frozen=True, slots=True)
class _PendingResponse:
    instance_id: str
    owner_key: tuple[str, str]
    expires_at: float


class HelperEvidenceBridge:
    """把本机 helper 的最小 DTO 转换为 Observer 的可信 envelope。"""

    def __init__(
        self,
        client: _ObserverClient,
        *,
        registration_ttl_seconds: float = 10 * 60,
        response_ttl_seconds: float = 10 * 60,
        clock: Any = time.monotonic,
    ) -> None:
        self._client = client
        self._registration_ttl = max(0.1, registration_ttl_seconds)
        self._response_ttl = max(0.1, response_ttl_seconds)
        self._clock = clock
        self._lock = threading.RLock()
        self._registrations: dict[str, _Registration] = {}
        self._pending_responses: dict[str, _PendingResponse] = {}

    async def register(
        self, payload: HelperRegistrationRequest, scope: DataScope
    ) -> dict[str, Any]:
        now = self._clock()
        owner_key = self._owner_key(scope)
        provisional = _Registration(
            instance_id=payload.instanceId,
            owner_key=owner_key,
            expires_at=now + self._registration_ttl,
        )
        with self._lock:
            self._sweep_locked(now)
            previous = self._registrations.get(payload.instanceId)
            self._registrations[payload.instanceId] = provisional

        observer_payload = {
            "source": self._source(payload.instanceId),
            "scope": self._scope(scope),
            "helperVersion": payload.helperVersion,
            "capabilities": payload.capabilities,
            "logicalSources": [
                item.model_dump(mode="json") for item in payload.logicalSources
            ],
        }
        try:
            result = await self._client.register_helper(observer_payload)
        except Exception:
            with self._lock:
                if self._registrations.get(payload.instanceId) == provisional:
                    if previous is None:
                        self._registrations.pop(payload.instanceId, None)
                    else:
                        self._registrations[payload.instanceId] = previous
            raise
        with self._lock:
            if self._registrations.get(payload.instanceId) == provisional:
                self._pending_responses = {
                    request_id: pending
                    for request_id, pending in self._pending_responses.items()
                    if not (
                        pending.instance_id == payload.instanceId
                        and pending.owner_key != owner_key
                    )
                }
        return result

    async def poll(
        self,
        instance_id: str,
        wait_seconds: float,
        scope: DataScope,
    ) -> dict[str, Any]:
        registration = self._require_registration(instance_id, scope)
        payload = await self._client.poll_evidence_requests(
            {
                "sourceSystem": self._client.source_system,
                "environment": self._client.environment,
                "instanceId": instance_id,
                "tenantId": scope.tenant_id or "",
                "ownerUserId": scope.user_id or "",
                "waitSeconds": wait_seconds,
            }
        )
        raw_requests = payload.get("requests")
        if not isinstance(raw_requests, list) or len(raw_requests) > 20:
            raise HTTPException(status_code=503, detail="Observer returned an invalid evidence request batch.")

        requests: list[EvidenceRequest] = []
        try:
            for item in raw_requests:
                request = EvidenceRequest.model_validate(item)
                if request.instanceId != instance_id:
                    raise ValueError("evidence request instance mismatch")
                requests.append(request)
        except (TypeError, ValueError) as exc:
            raise HTTPException(
                status_code=503, detail="Observer returned an invalid evidence request."
            ) from exc

        now = self._clock()
        with self._lock:
            self._sweep_locked(now)
            for request in requests:
                self._pending_responses[request.requestId] = _PendingResponse(
                    instance_id=instance_id,
                    owner_key=registration.owner_key,
                    expires_at=now + self._response_ttl,
                )
        return {"ok": True, "requests": [item.model_dump(mode="json") for item in requests]}

    async def respond(
        self, response: EvidenceResponseRequest, scope: DataScope
    ) -> dict[str, Any]:
        owner_key = self._owner_key(scope)
        now = self._clock()
        with self._lock:
            self._sweep_locked(now)
            pending = self._pending_responses.get(response.requestId)
            if pending is None or pending.owner_key != owner_key:
                raise HTTPException(status_code=409, detail="Evidence request is not leased to this user.")
            registration = self._registrations.get(pending.instance_id)
            if registration is None or registration.owner_key != owner_key:
                raise HTTPException(status_code=409, detail="Helper must register again.")

        result = await self._client.ingest_evidence_response(
            {
                "source": self._source(pending.instance_id),
                "scope": self._scope(scope),
                "response": response.model_dump(mode="json", exclude_none=True),
            }
        )
        with self._lock:
            if self._pending_responses.get(response.requestId) == pending:
                self._pending_responses.pop(response.requestId, None)
        return result

    def _require_registration(self, instance_id: str, scope: DataScope) -> _Registration:
        now = self._clock()
        owner_key = self._owner_key(scope)
        with self._lock:
            self._sweep_locked(now)
            registration = self._registrations.get(instance_id)
            if registration is None or registration.owner_key != owner_key:
                raise HTTPException(status_code=409, detail="Helper must register again.")
            return registration

    def _sweep_locked(self, now: float) -> None:
        self._registrations = {
            key: value for key, value in self._registrations.items() if value.expires_at > now
        }
        self._pending_responses = {
            key: value for key, value in self._pending_responses.items() if value.expires_at > now
        }

    def _source(self, instance_id: str) -> dict[str, str]:
        return {
            "system": self._client.source_system,
            "instanceId": instance_id,
            "environment": self._client.environment,
        }

    @staticmethod
    def _owner_key(scope: DataScope) -> tuple[str, str]:
        return (scope.tenant_id or "", scope.user_id or "")

    @staticmethod
    def _scope(scope: DataScope) -> dict[str, str]:
        return {
            "tenantId": scope.tenant_id or "",
            "organizationId": "",
            "ownerUserId": scope.user_id or "",
            "ownerName": scope.username,
        }
