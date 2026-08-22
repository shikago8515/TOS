from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class HelperSource(BaseModel):
    model_config = ConfigDict(extra="forbid")

    system: str = Field(min_length=1, max_length=64)
    instanceId: str = Field(min_length=1, max_length=128)
    environment: str = Field(min_length=1, max_length=64)


class HelperScope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tenantId: str = Field(default="", max_length=128)
    organizationId: str = Field(default="", max_length=128)
    ownerUserId: str = Field(default="", max_length=128)
    ownerName: str = Field(default="", max_length=128)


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


class HelperRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: HelperSource
    scope: HelperScope = Field(default_factory=HelperScope)
    helperVersion: str = Field(default="", max_length=64)
    capabilities: dict[str, bool | int | str] = Field(default_factory=dict)
    logicalSources: list[LogicalEvidenceSource] = Field(default_factory=list, max_length=128)


class EvidenceTimeRange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: datetime | None = None
    end: datetime | None = None


class EvidenceRequestSpec(BaseModel):
    """Logical request. Local filesystem paths are deliberately impossible here."""

    model_config = ConfigDict(extra="forbid")

    sourceSystem: str = Field(min_length=1, max_length=64)
    environment: str = Field(min_length=1, max_length=64)
    instanceId: str = Field(min_length=1, max_length=128)
    tenantId: str = Field(default="", max_length=128)
    ownerUserId: str = Field(default="", max_length=128)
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
    investigationId: str = Field(min_length=1, max_length=128)


class EvidenceLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lineNumber: int = Field(ge=1)
    level: Literal["info", "warning", "error"] = "info"
    message: str = Field(max_length=16_384)
    sourceId: str = Field(min_length=1, max_length=128)


class EvidencePage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: LogicalEvidenceSource
    lines: list[EvidenceLine] = Field(default_factory=list, max_length=5000)
    refs: list[dict[str, Any]] = Field(default_factory=list, max_length=128)
    sourceTruncated: bool = False


class EvidenceResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    requestId: str = Field(min_length=1, max_length=128)
    status: Literal["fulfilled", "unavailable", "denied", "failed"]
    reason: str = Field(default="", max_length=256)
    nextCursor: str = Field(default="", max_length=1024)
    previousCursor: str = Field(default="", max_length=1024)
    hasMore: bool = False
    returnedBytes: int = Field(default=0, ge=0, le=2_097_152)
    evidence: EvidencePage | None = None


class EvidenceResponseEnvelope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: HelperSource
    scope: HelperScope = Field(default_factory=HelperScope)
    response: EvidenceResponse
