from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from typing import Any, Literal, Protocol

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

from modules.run_observer_bridge.helper_token_identity import HelperIdentity


MAX_EVIDENCE_PAGE_BYTES = 2 * 1024 * 1024
MAX_EVIDENCE_ATTACHMENT_BYTES = 20 * 1024 * 1024
MAX_EVIDENCE_RESPONSE_BYTES = 22 * 1024 * 1024
FULL_LOG_ATTACHMENT_CAPABILITY = "full-log-attachment"
FULL_LOG_ATTACHMENT_SOURCE_PATTERN = re.compile(
    r"^automation\.[A-Za-z0-9][A-Za-z0-9._-]{0,95}$"
)
_FORBIDDEN_FIELD = re.compile(
    r"path|file|sql|url|uri|dsn|command|shell|bucket|object.?key|signed", re.IGNORECASE
)
_SAFE_CAPABILITY = re.compile(r"^[A-Za-z][A-Za-z0-9._-]{0,63}$")
_SHA256 = re.compile(r"^[a-f0-9]{64}$")


def _is_full_log_attachment_source(value: str) -> bool:
    """Accept only Helper-registered automation log source identifiers.

    The remote caller still cannot submit a path or filename.  The bound
    Helper maps this logical identifier to a locally enumerated ``.log`` file
    under its fixed trusted log directory.
    """

    return FULL_LOG_ATTACHMENT_SOURCE_PATTERN.fullmatch(str(value or "")) is not None


def _required_identifier(value: str) -> str:
    normalized = value.strip()
    if value != normalized or not normalized or "\r" in normalized or "\n" in normalized:
        raise ValueError("invalid identifier")
    return normalized


def _optional_identifier(value: str) -> str:
    normalized = value.strip()
    if value != normalized or "\r" in normalized or "\n" in normalized:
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
            if item not in normalized:
                normalized.append(item)
        return normalized

    @model_validator(mode="after")
    def validate_attachment_capability(self) -> "LogicalEvidenceSource":
        if (
            FULL_LOG_ATTACHMENT_CAPABILITY in self.capabilities
            and not _is_full_log_attachment_source(self.sourceId)
        ):
            raise ValueError(
                "full-log-attachment capability requires an automation source"
            )
        return self


class HelperRegistrationRequest(_StrictModel):
    instanceId: str = Field(min_length=1, max_length=128)
    bindingId: str = Field(min_length=1, max_length=128)
    deviceId: str = Field(min_length=1, max_length=128)
    helperVersion: str = Field(default="", max_length=64)
    capabilities: dict[str, bool | int | str] = Field(default_factory=dict)
    logicalSources: list[LogicalEvidenceSource] = Field(default_factory=list, max_length=128)

    @field_validator("instanceId", "bindingId", "deviceId")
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


class EvidenceAttachmentRequest(_StrictModel):
    format: Literal["text"]
    maxBytes: int = Field(ge=4096, le=MAX_EVIDENCE_ATTACHMENT_BYTES)


class EvidenceRequest(_StrictModel):
    requestId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(min_length=1, max_length=64)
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
    levels: list[Literal["info", "warning", "error"]] = Field(
        default_factory=list, max_length=3
    )
    attachment: EvidenceAttachmentRequest | None = None

    @field_validator("requestId", "leaseId", "instanceId", "component")
    @classmethod
    def validate_required_identifiers(cls, value: str) -> str:
        return _required_identifier(value)

    @field_validator("runId", "attemptId", "stepId")
    @classmethod
    def validate_optional_identifiers(cls, value: str) -> str:
        return _optional_identifier(value)

    @model_validator(mode="after")
    def validate_attachment_source(self) -> "EvidenceRequest":
        if self.attachment is not None and not _is_full_log_attachment_source(
            self.component
        ):
            raise ValueError("evidence attachment request source is not allowed")
        return self


class EvidenceLine(_StrictModel):
    lineNumber: int = Field(ge=1)
    level: Literal["info", "warning", "error"] = "info"
    message: str = Field(max_length=16_384)
    sourceId: str = Field(min_length=1, max_length=128)

    @field_validator("sourceId")
    @classmethod
    def validate_source_id(cls, value: str) -> str:
        return _required_identifier(value)


class EvidenceSourceAvailability(_StrictModel):
    available: bool = False
    fileExists: bool = False
    emptyReason: str = Field(default="", max_length=128)
    lastModifiedAt: str = Field(default="", max_length=64)


class EvidenceAttachment(_StrictModel):
    filename: str = Field(min_length=1, max_length=160)
    content: str = Field(max_length=MAX_EVIDENCE_ATTACHMENT_BYTES)
    contentType: Literal["text/plain; charset=utf-8"]
    lineCount: int = Field(ge=0, le=10_000_000)
    sizeBytes: int = Field(ge=0, le=MAX_EVIDENCE_ATTACHMENT_BYTES)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    truncated: StrictBool = False
    redacted: Literal[True]

    @model_validator(mode="after")
    def validate_content_integrity(self) -> "EvidenceAttachment":
        if (
            self.filename != self.filename.strip()
            or "/" in self.filename
            or "\\" in self.filename
            or "\r" in self.filename
            or "\n" in self.filename
            or "\0" in self.filename
            or self.filename in {".", ".."}
            or "\0" in self.content
        ):
            raise ValueError("invalid evidence attachment")
        encoded = self.content.encode("utf-8")
        if len(encoded) > MAX_EVIDENCE_ATTACHMENT_BYTES:
            raise ValueError("evidence attachment exceeds 20 MiB")
        if self.sizeBytes != len(encoded):
            raise ValueError("evidence attachment size does not match content")
        if (
            _SHA256.fullmatch(self.sha256) is None
            or hashlib.sha256(encoded).hexdigest() != self.sha256
        ):
            raise ValueError("evidence attachment digest does not match content")
        if self.lineCount != len(self.content.splitlines()):
            raise ValueError("evidence attachment line count does not match content")
        return self


class EvidencePage(_StrictModel):
    source: LogicalEvidenceSource
    lines: list[EvidenceLine] = Field(default_factory=list, max_length=5000)
    refs: list[dict[str, str]] = Field(default_factory=list, max_length=0)
    sourceTruncated: bool = False
    sourceAvailability: EvidenceSourceAvailability = Field(
        default_factory=EvidenceSourceAvailability
    )
    attachment: EvidenceAttachment | None = None

    @model_validator(mode="after")
    def validate_attachment_source(self) -> "EvidencePage":
        if self.attachment is not None:
            if not _is_full_log_attachment_source(self.source.sourceId):
                raise ValueError("evidence attachment source is not allowed")
            if FULL_LOG_ATTACHMENT_CAPABILITY not in self.source.capabilities:
                raise ValueError("evidence attachment source lacks capability")
        return self


class EvidenceResponseRequest(_StrictModel):
    requestId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(min_length=1, max_length=64)
    status: Literal["fulfilled", "unavailable", "denied", "failed"]
    reason: str = Field(default="", max_length=256)
    nextCursor: str = Field(default="", max_length=1024)
    previousCursor: str = Field(default="", max_length=1024)
    hasMore: bool = False
    returnedBytes: int = Field(default=0, ge=0, le=MAX_EVIDENCE_RESPONSE_BYTES)
    evidence: EvidencePage | None = None

    @field_validator("requestId")
    @classmethod
    def validate_request_id(cls, value: str) -> str:
        return _required_identifier(value)

    @model_validator(mode="after")
    def validate_page_size(self) -> "EvidenceResponseRequest":
        if self.status == "fulfilled" and self.evidence is None:
            raise ValueError("fulfilled evidence response requires an evidence page")
        attachment = self.evidence.attachment if self.evidence is not None else None
        if attachment is not None:
            line_message_bytes = sum(
                len(line.message.encode("utf-8")) for line in self.evidence.lines
            )
            if (
                self.returnedBytes != attachment.sizeBytes + line_message_bytes
                or self.hasMore
                or self.nextCursor
                or self.previousCursor
                or self.evidence.refs
                or self.evidence.sourceTruncated
            ):
                raise ValueError("complete evidence attachment response is invalid")
        elif self.returnedBytes > MAX_EVIDENCE_PAGE_BYTES:
            raise ValueError("evidence page returnedBytes exceeds 2 MiB")
        page = (
            self.evidence.model_dump(mode="json", exclude={"attachment"})
            if self.evidence is not None
            else {}
        )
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


class HelperEvidenceBridge:
    """把 Helper Token 主体转换为 Observer 的可信 envelope。

    注册、离线请求与租约的唯一事实源位于 Run Observer 数据库。FastAPI
    不保留内存授权状态，因此重启不会丢失请求，也不会把 ``instanceId``
    当作设备凭证。
    """

    def __init__(self, client: _ObserverClient) -> None:
        self._client = client

    async def register(
        self, payload: HelperRegistrationRequest, identity: HelperIdentity
    ) -> dict[str, Any]:
        self._require_device_claims(payload.bindingId, payload.deviceId, identity)
        # Observer 只接收稳定摘要，不保存 Identity bindingId 明文。注册心跳会带
        # 新时间，但 Observer 对同一摘要保留首次见到时间作为安全日志下界。
        binding_session_id = hashlib.sha256(
            f"tos-helper-binding-session-v1:{identity.binding_id}".encode("utf-8")
        ).hexdigest()
        observer_payload = {
            "source": self._source(payload.instanceId, identity.device_id),
            "scope": self._scope(identity),
            "helperVersion": payload.helperVersion,
            "capabilities": payload.capabilities,
            "logicalSources": [
                item.model_dump(mode="json") for item in payload.logicalSources
            ],
            "bindingSession": {
                "scopeMarker": "trusted-device-binding-v1",
                "sessionId": binding_session_id,
                "startedAt": datetime.now(timezone.utc).isoformat(),
            },
        }
        return await self._client.register_helper(observer_payload)

    async def poll(
        self,
        instance_id: str,
        wait_seconds: float,
        identity: HelperIdentity,
    ) -> dict[str, Any]:
        payload = await self._client.poll_evidence_requests(
            {
                "sourceSystem": self._client.source_system,
                "environment": self._client.environment,
                "instanceId": instance_id,
                "deviceId": identity.device_id,
                "tenantId": identity.tenant_id,
                "ownerUserId": identity.user_id,
                "workspaceId": "",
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

        return {"ok": True, "requests": [item.model_dump(mode="json") for item in requests]}

    async def respond(
        self,
        instance_id: str,
        response: EvidenceResponseRequest,
        identity: HelperIdentity,
    ) -> dict[str, Any]:
        return await self._client.ingest_evidence_response(
            {
                "source": self._source(instance_id, identity.device_id),
                "scope": self._scope(identity),
                "response": response.model_dump(mode="json", exclude_none=True),
            }
        )

    def _source(self, instance_id: str, device_id: str) -> dict[str, str]:
        return {
            "system": self._client.source_system,
            "instanceId": instance_id,
            "environment": self._client.environment,
            "deviceId": device_id,
        }

    @staticmethod
    def _require_device_claims(
        binding_id: str,
        device_id: str,
        identity: HelperIdentity,
    ) -> None:
        if binding_id != identity.binding_id or device_id != identity.device_id:
            raise HTTPException(
                status_code=403,
                detail="小助手注册信息与设备凭证不匹配。",
            )

    @staticmethod
    def _scope(identity: HelperIdentity) -> dict[str, str]:
        return {
            "tenantId": identity.tenant_id,
            "organizationId": "",
            "ownerUserId": identity.user_id,
            "ownerName": identity.username,
            "workspaceId": "",
        }
