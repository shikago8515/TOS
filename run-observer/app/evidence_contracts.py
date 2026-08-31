from __future__ import annotations

import hashlib
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator


LOG_FILE_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
EVIDENCE_RESPONSE_MAX_BYTES = 22 * 1024 * 1024


class HelperSource(BaseModel):
    model_config = ConfigDict(extra="forbid")

    system: str = Field(min_length=1, max_length=64)
    instanceId: str = Field(min_length=1, max_length=128)
    environment: str = Field(min_length=1, max_length=64)
    deviceId: str = Field(default="", max_length=128)


class HelperScope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tenantId: str = Field(default="", max_length=128)
    organizationId: str = Field(default="", max_length=128)
    ownerUserId: str = Field(default="", max_length=128)
    ownerName: str = Field(default="", max_length=128)
    workspaceId: str = Field(default="", max_length=128)


class LogicalEvidenceSource(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sourceId: str = Field(min_length=1, max_length=128)
    kind: str = Field(min_length=1, max_length=32)
    component: str = Field(min_length=1, max_length=128)
    label: str = Field(default="", max_length=128)
    capabilities: list[str] = Field(default_factory=list, max_length=16)

    @field_validator("capabilities")
    @classmethod
    def validate_capabilities(cls, value: list[str]) -> list[str]:
        return [item.strip()[:64] for item in value if item.strip()][:16]


class HelperBindingSession(BaseModel):
    """服务端确认过的设备绑定会话边界。

    该对象不是由浏览器提供。TMS 网关在验证 Helper Token 后用绑定主体生成，
    Run Observer 仅在会话级取证时使用它阻止读取绑定之前的本机日志。
    """

    model_config = ConfigDict(extra="forbid")

    scopeMarker: Literal["", "trusted-device-binding-v1"] = ""
    # 不存储 Identity bindingId 明文；网关传入稳定摘要作为会话标识。
    sessionId: str = Field(default="", pattern=r"^$|^[a-f0-9]{64}$")
    startedAt: datetime | None = None

    @field_validator("sessionId")
    @classmethod
    def validate_session_id(cls, value: str) -> str:
        if value != value.strip() or "\r" in value or "\n" in value:
            raise ValueError("invalid binding session identifier")
        return value

    @model_validator(mode="after")
    def validate_complete_session(self) -> "HelperBindingSession":
        values = (self.scopeMarker, self.sessionId, self.startedAt)
        if not any(value not in {"", None} for value in values):
            return self
        if (
            self.scopeMarker != "trusted-device-binding-v1"
            or not self.sessionId
            or self.startedAt is None
            or self.startedAt.tzinfo is None
        ):
            raise ValueError("binding session marker, identifier and aware start are required")
        return self


class HelperRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: HelperSource
    scope: HelperScope = Field(default_factory=HelperScope)
    helperVersion: str = Field(default="", max_length=64)
    capabilities: dict[str, bool | int | str] = Field(default_factory=dict)
    logicalSources: list[LogicalEvidenceSource] = Field(default_factory=list, max_length=128)
    bindingSession: HelperBindingSession = Field(default_factory=HelperBindingSession)


class EvidenceTimeRange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: datetime | None = None
    end: datetime | None = None

    @model_validator(mode="after")
    def validate_order(self) -> "EvidenceTimeRange":
        if self.start and self.end and self.start > self.end:
            raise ValueError("evidence time range start must not be after end")
        return self


class EvidenceAttachmentRequest(BaseModel):
    """Server-selected full text attachment; paths are deliberately absent."""

    model_config = ConfigDict(extra="forbid")

    format: Literal["text"] = "text"
    maxBytes: int = Field(
        default=LOG_FILE_ATTACHMENT_MAX_BYTES,
        ge=4096,
        le=LOG_FILE_ATTACHMENT_MAX_BYTES,
    )


class EvidenceRequestSpec(BaseModel):
    """Logical request. Local filesystem paths are deliberately impossible here."""

    model_config = ConfigDict(extra="forbid")

    sourceSystem: str = Field(min_length=1, max_length=64)
    environment: str = Field(min_length=1, max_length=64)
    instanceId: str = Field(min_length=1, max_length=128)
    deviceId: str = Field(default="", max_length=128)
    tenantId: str = Field(default="", max_length=128)
    ownerUserId: str = Field(default="", max_length=128)
    workspaceId: str = Field(default="", max_length=128)
    # 仅供 Broker 在入队时再次验证当前绑定会话；不会下发给 Helper 或写入会话记录。
    bindingSessionId: str = Field(default="", pattern=r"^$|^[a-f0-9]{64}$")
    canonicalRunKey: str = Field(default="", pattern=r"^$|^[a-f0-9]{64}$")
    runId: str = Field(default="", max_length=128)
    attemptId: str = Field(default="", max_length=128)
    stepId: str = Field(default="", max_length=128)
    component: str = Field(min_length=1, max_length=128)
    timeRange: EvidenceTimeRange = Field(default_factory=EvidenceTimeRange)
    cursor: str = Field(default="", max_length=1024)
    direction: Literal["before", "after", "both"] = "both"
    maxLines: int = Field(default=500, ge=1, le=5000)
    maxBytes: int = Field(default=262_144, ge=4096, le=2_097_152)
    query: str = Field(default="", max_length=512)
    # 仅由可信服务端选择。浏览器请求模型不暴露此字段；Helper 必须在
    # 行数/字节预算计算前过滤，避免 info 行挤占错误证据窗口。
    levels: list[Literal["info", "warning", "error"]] = Field(
        default_factory=list, max_length=3
    )
    investigationId: str = Field(min_length=1, max_length=128)
    requesterUserId: str = Field(default="", max_length=128)
    requesterName: str = Field(default="", max_length=128)
    purpose: str = Field(default="run_failure_investigation", min_length=1, max_length=256)
    attachment: EvidenceAttachmentRequest | None = None

    @field_validator("levels")
    @classmethod
    def normalize_levels(
        cls, value: list[Literal["info", "warning", "error"]]
    ) -> list[Literal["info", "warning", "error"]]:
        return list(dict.fromkeys(value))


class EvidenceLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lineNumber: int = Field(ge=1)
    level: Literal["info", "warning", "error"] = "info"
    message: str = Field(max_length=16_384)
    sourceId: str = Field(min_length=1, max_length=128)


class EvidenceSourceAvailability(BaseModel):
    """Helper-owned source facts; never contains a local filesystem path."""

    model_config = ConfigDict(extra="forbid")

    available: bool = False
    fileExists: bool = False
    emptyReason: str = Field(default="", max_length=128)
    lastModifiedAt: str = Field(default="", max_length=64)


class EvidenceTextAttachment(BaseModel):
    """A complete redacted text file kept in the durable response for 24 hours."""

    model_config = ConfigDict(extra="forbid")

    filename: str = Field(min_length=1, max_length=160)
    content: str = Field(max_length=LOG_FILE_ATTACHMENT_MAX_BYTES)
    contentType: Literal["text/plain; charset=utf-8"] = "text/plain; charset=utf-8"
    lineCount: int = Field(default=0, ge=0, le=10_000_000)
    sizeBytes: int = Field(ge=0, le=LOG_FILE_ATTACHMENT_MAX_BYTES)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    truncated: StrictBool = False
    redacted: Literal[True] = True

    @field_validator("filename")
    @classmethod
    def validate_filename(cls, value: str) -> str:
        if (
            value != value.strip()
            or not value.lower().endswith(".log")
            or value.endswith((".", " "))
            or any(
                ord(character) < 32
                or ord(character) == 127
                or character in '<>:"/\\|?*'
                for character in value
            )
            or value in {".", ".."}
        ):
            raise ValueError("attachment filename must be a safe log basename")
        return value

    @model_validator(mode="after")
    def validate_content_facts(self) -> "EvidenceTextAttachment":
        encoded = self.content.encode("utf-8")
        if len(encoded) > LOG_FILE_ATTACHMENT_MAX_BYTES:
            raise ValueError("attachment content exceeds 20 MiB")
        if self.sizeBytes != len(encoded):
            raise ValueError("attachment size does not match content")
        if self.sha256 != hashlib.sha256(encoded).hexdigest():
            raise ValueError("attachment sha256 does not match content")
        if self.lineCount != len(self.content.splitlines()):
            raise ValueError("attachment line count does not match content")
        return self


class EvidencePage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: LogicalEvidenceSource
    lines: list[EvidenceLine] = Field(default_factory=list, max_length=5000)
    refs: list[dict[str, Any]] = Field(default_factory=list, max_length=128)
    sourceTruncated: bool = False
    sourceAvailability: EvidenceSourceAvailability = Field(
        default_factory=EvidenceSourceAvailability
    )
    attachment: EvidenceTextAttachment | None = None


class EvidenceResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    requestId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(default="", max_length=64)
    status: Literal["fulfilled", "unavailable", "denied", "failed"]
    reason: str = Field(default="", max_length=256)
    nextCursor: str = Field(default="", max_length=1024)
    previousCursor: str = Field(default="", max_length=1024)
    hasMore: bool = False
    returnedBytes: int = Field(default=0, ge=0, le=EVIDENCE_RESPONSE_MAX_BYTES)
    evidence: EvidencePage | None = None


class EvidenceResponseEnvelope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: HelperSource
    scope: HelperScope = Field(default_factory=HelperScope)
    response: EvidenceResponse
