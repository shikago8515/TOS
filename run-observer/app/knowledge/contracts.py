from __future__ import annotations

import re
from enum import StrEnum
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class KnowledgeStatus(StrEnum):
    CANDIDATE = "candidate"
    REVIEWED = "reviewed"
    ACTIVE = "active"
    REJECTED = "rejected"
    STALE = "stale"
    SUPERSEDED = "superseded"


class VerificationStatus(StrEnum):
    PENDING = "pending"
    PASSED = "passed"
    FAILED = "failed"


class CandidateOrigin(StrEnum):
    AI_ANALYSIS = "ai_analysis"
    SYSTEM_MIGRATION = "system_migration"


class EvidenceType(StrEnum):
    INCIDENT_ANALYSIS = "incident_analysis"
    INCIDENT_OCCURRENCE = "incident_occurrence"
    RUN_ANALYSIS = "run_analysis"
    SOURCE_INVESTIGATION = "source_investigation"
    VERIFICATION = "verification"


class ScopeKind(StrEnum):
    TENANT = "tenant"
    OWNER = "owner"
    INSTANCE = "instance"


SafeId = Annotated[str, Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:@-]+$")]
Fingerprint = Annotated[str, Field(pattern=r"^[a-fA-F0-9]{64}$")]


class KnowledgeScope(StrictModel):
    source_system: Annotated[str, Field(min_length=1, max_length=64)] = Field(alias="sourceSystem")
    environment: Annotated[str, Field(min_length=1, max_length=32)]
    scope_kind: ScopeKind = Field(alias="scopeKind")
    scope_id: SafeId = Field(alias="scopeId")


_FORBIDDEN_REFERENCE_TEXT = re.compile(
    r"(?:https?://|file://|[A-Za-z]:[\\/]|\\\\|/(?:[^\s/]+/)+[^\s/]+|"
    r"\b(?:authorization|bearer|password|token|secret|api[_-]?key)\b\s*[:=])",
    re.IGNORECASE,
)


class EvidenceReference(StrictModel):
    evidence_type: EvidenceType = Field(alias="evidenceType")
    reference_id: SafeId = Field(alias="referenceId")
    content_sha256: Annotated[str, Field(pattern=r"^$|^[a-fA-F0-9]{64}$")] = Field(
        default="", alias="contentSha256"
    )
    claim: Annotated[str, Field(max_length=512)] = ""

    @field_validator("claim")
    @classmethod
    def reject_raw_locator_secret_or_log(cls, value: str) -> str:
        normalized = " ".join(value.strip().split())
        if "\n" in value or "\r" in value:
            raise ValueError("evidence claim must be a single concise statement")
        if _FORBIDDEN_REFERENCE_TEXT.search(normalized):
            raise ValueError("evidence claim must not contain paths, URLs or credentials")
        return normalized


class CandidateCreate(StrictModel):
    scope: KnowledgeScope
    fingerprint: Fingerprint
    component: Annotated[str, Field(min_length=1, max_length=128)]
    incident_kind: Annotated[str, Field(min_length=1, max_length=128)] = Field(alias="incidentKind")
    source_version: Annotated[str, Field(max_length=64)] = Field(default="", alias="sourceVersion")
    title: Annotated[str, Field(min_length=1, max_length=256)]
    diagnosis: Annotated[str, Field(min_length=1, max_length=2_000)]
    remediation: list[Annotated[str, Field(min_length=1, max_length=1_000)]] = Field(
        default_factory=list, max_length=20
    )
    confidence: float = Field(ge=0, le=1)
    origin_analysis_id: SafeId = Field(alias="originAnalysisId")
    origin: CandidateOrigin = CandidateOrigin.AI_ANALYSIS
    evidence: list[EvidenceReference] = Field(min_length=1, max_length=20)

    @model_validator(mode="after")
    def require_origin_analysis_reference(self) -> "CandidateCreate":
        if not any(
            item.evidence_type
            in {
                EvidenceType.INCIDENT_ANALYSIS,
                EvidenceType.RUN_ANALYSIS,
                EvidenceType.SOURCE_INVESTIGATION,
            }
            and item.reference_id == self.origin_analysis_id
            for item in self.evidence
        ):
            raise ValueError("candidate evidence must contain a typed origin analysis reference")
        return self


class RevisionAction(StrictModel):
    expected_revision: int = Field(alias="expectedRevision", ge=1)
    actor: SafeId
    reason: Annotated[str, Field(min_length=1, max_length=1_000)]


class ReviewAction(RevisionAction):
    decision: Annotated[str, Field(pattern=r"^(approve|reject)$")]


class VerificationAction(RevisionAction):
    result: Annotated[str, Field(pattern=r"^(passed|failed)$")]
    evidence: list[EvidenceReference] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def passed_requires_verification_evidence(self) -> "VerificationAction":
        if self.result == "passed" and not any(
            item.evidence_type == EvidenceType.VERIFICATION for item in self.evidence
        ):
            raise ValueError("passed verification requires verification evidence")
        return self


class InvalidateAction(RevisionAction):
    target_status: Annotated[str, Field(alias="targetStatus", pattern=r"^(stale|superseded)$")]
    superseded_by_item_id: SafeId | None = Field(default=None, alias="supersededByItemId")

    @model_validator(mode="after")
    def superseded_requires_replacement(self) -> "InvalidateAction":
        if self.target_status == "superseded" and not self.superseded_by_item_id:
            raise ValueError("supersededByItemId is required for superseded knowledge")
        if self.target_status == "stale" and self.superseded_by_item_id:
            raise ValueError("supersededByItemId is only valid for superseded knowledge")
        return self


class KnowledgeSearch(StrictModel):
    scope: KnowledgeScope
    fingerprint: Annotated[str, Field(pattern=r"^$|^[a-fA-F0-9]{64}$")] = ""
    component: Annotated[str, Field(max_length=128)] = ""
    incident_kind: Annotated[str, Field(max_length=128)] = Field(default="", alias="incidentKind")
    source_version: Annotated[str, Field(max_length=64)] = Field(default="", alias="sourceVersion")
    limit: int = Field(default=10, ge=1, le=50)

    @model_validator(mode="after")
    def require_exact_or_structural_key(self) -> "KnowledgeSearch":
        if not self.fingerprint and not (self.component and self.incident_kind):
            raise ValueError("fingerprint or both component and incidentKind are required")
        return self


class KnowledgeListQuery(StrictModel):
    scope: KnowledgeScope
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=20, alias="pageSize", ge=1, le=100)
    status: KnowledgeStatus | None = None
    fingerprint: Annotated[str, Field(pattern=r"^$|^[a-fA-F0-9]{64}$")] = ""
    component: Annotated[str, Field(max_length=128)] = ""
    incident_kind: Annotated[str, Field(max_length=128)] = Field(default="", alias="incidentKind")
    source_version: Annotated[str, Field(max_length=64)] = Field(default="", alias="sourceVersion")
