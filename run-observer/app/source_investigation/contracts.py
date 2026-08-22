from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ..redaction import INTERNAL_STORAGE_TEXT, SECRET_VALUE_PATTERNS, omit_internal_storage_fields, redact_value


ScopeKind = Literal["tenant", "owner", "instance"]
JobStatus = Literal["queued", "leased", "completed", "failed", "cancelled"]
ReviewStatus = Literal["not_ready", "pending", "approved_for_change", "dismissed"]

_WINDOWS_ABSOLUTE = re.compile(r"(?i)(?:\b[a-z]:[\\/]|\\\\[^\\\s]+[\\/][^\s]+|file://)")
_POSIX_ABSOLUTE = re.compile(
    r"(?<![:/A-Za-z0-9])/(?:[A-Za-z0-9._-]+/)+[A-Za-z0-9._-]+(?:\.[A-Za-z0-9._-]+)?"
)
_SIGNED_URL = re.compile(r"(?i)https?://\S*(?:x-amz-|signature=|sig=|token=)\S*")
_STORAGE_SCHEME = re.compile(r"(?i)\b(?:s3|gs|oss|minio|azure)://\S+")
_CONTENT_HASH = re.compile(r"^(?:sha256:)?[a-fA-F0-9]{64}$")
_LOGICAL_MODULE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_CODE_BLOCK = re.compile(r"```.*?```", re.DOTALL)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class WorkspaceBinding(StrictModel):
    repoAlias: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
    modules: list[str] = Field(min_length=1, max_length=128)

    @field_validator("modules")
    @classmethod
    def unique_modules(cls, value: list[str]) -> list[str]:
        output: list[str] = []
        for item in value:
            normalized = item.strip()
            if (
                not normalized
                or len(normalized) > 128
                or not _LOGICAL_MODULE.fullmatch(normalized)
            ):
                raise ValueError("module must be a logical identifier, not a path")
            if normalized in output:
                continue
            output.append(normalized)
        if not output:
            raise ValueError("at least one module is required")
        return output


class AgentBinding(StrictModel):
    sourceSystem: str = Field(min_length=1, max_length=64)
    environment: str = Field(min_length=1, max_length=64)
    scopeKind: ScopeKind
    scopeId: str = Field(min_length=1, max_length=128)
    workspaces: list[WorkspaceBinding] = Field(min_length=1, max_length=32)


class SourceAgentRegistration(StrictModel):
    agentId: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$")
    agentVersion: str = Field(default="", max_length=64)
    bindings: list[AgentBinding] = Field(min_length=1, max_length=128)

    @model_validator(mode="after")
    def bounded_mapping_count(self) -> "SourceAgentRegistration":
        workspace_count = sum(len(binding.workspaces) for binding in self.bindings)
        module_count = sum(
            len(workspace.modules)
            for binding in self.bindings
            for workspace in binding.workspaces
        )
        if workspace_count > 256 or module_count > 2_048:
            raise ValueError("source agent registration mapping limit exceeded")
        return self


class SubjectReference(StrictModel):
    kind: Literal["run", "incident"]
    runId: str = Field(default="", max_length=128)
    canonicalRunKey: str = Field(default="", pattern=r"^$|^[a-f0-9]{64}$")
    attemptId: str = Field(default="", max_length=128)
    fingerprint: str = Field(default="", max_length=256)
    analysisId: str = Field(min_length=1, max_length=128)

    @model_validator(mode="after")
    def validate_subject(self) -> "SubjectReference":
        if self.kind == "run" and (not self.runId or not self.canonicalRunKey):
            raise ValueError("run subject requires runId and canonicalRunKey")
        if self.kind == "incident" and not self.fingerprint:
            raise ValueError("incident subject requires fingerprint")
        if self.kind == "run" and self.fingerprint:
            raise ValueError("run subject must not contain fingerprint")
        if self.kind == "incident" and (
            self.runId or self.canonicalRunKey or self.attemptId
        ):
            raise ValueError("incident subject must not contain run fields")
        return self


class ActionabilityDecision(StrictModel):
    score: float = Field(ge=0.55, le=1)
    level: Literal["medium", "high"]
    recommendedAction: Literal["local_source_review"]
    codeReviewRecommended: Literal[True]
    rationale: str = Field(min_length=1, max_length=500)

    @field_validator("rationale", mode="before")
    @classmethod
    def sanitize_rationale(cls, value: object) -> str:
        return sanitize_transport_text(str(value or ""))


class CloudAnalysis(StrictModel):
    analysisId: str = Field(min_length=1, max_length=128)
    provider: str = Field(min_length=1, max_length=64)
    summary: str = Field(min_length=1, max_length=8_000)
    severity: str = Field(default="", max_length=64)
    category: str = Field(default="", max_length=128)
    rootCause: str = Field(default="", max_length=8_000)
    affectedArea: str = Field(default="", max_length=2_000)
    reproduction: list[str] = Field(default_factory=list, max_length=12)
    fixPlan: list[str] = Field(default_factory=list, max_length=20)
    verificationPlan: list[str] = Field(default_factory=list, max_length=20)
    recommendations: list[str] = Field(default_factory=list, max_length=20)
    confidence: float | None = Field(default=None, ge=0, le=1)
    evidenceCoverage: "EvidenceCoverage"
    actionability: "ActionabilityDecision"
    investigationStage: Literal["source_correlation"]
    stopReason: Literal["local_source_review_required"]
    handoffReady: Literal[True]

    @field_validator("summary", "rootCause", "affectedArea", mode="before")
    @classmethod
    def sanitize_text_fields(cls, value: object) -> str:
        return sanitize_transport_text(str(value or ""))

    @field_validator("provider", "severity", "category", mode="before")
    @classmethod
    def sanitize_labels(cls, value: object) -> str:
        return sanitize_transport_text(str(value or ""))

    @field_validator(
        "recommendations",
        "reproduction",
        "fixPlan",
        "verificationPlan",
        mode="before",
    )
    @classmethod
    def sanitize_recommendations(cls, value: object) -> list[str]:
        if not isinstance(value, list):
            return []
        return [sanitize_transport_text(str(item))[:2_000] for item in value[:20] if str(item).strip()]


class EvidenceCoverage(StrictModel):
    status: Literal["complete"]
    localProbe: Literal["fulfilled", "not_applicable"]
    diagnosticBundleCount: int = Field(ge=0, le=100)
    artifactCount: int = Field(ge=0, le=128)
    artifactReadyCount: int = Field(ge=0, le=128)
    artifactUnavailableCount: Literal[0]
    missing: list[str] = Field(default_factory=list, max_length=0)

    @model_validator(mode="after")
    def all_artifacts_were_read(self) -> "EvidenceCoverage":
        if self.artifactReadyCount != self.artifactCount:
            raise ValueError("all referenced artifacts must be read before local handoff")
        return self


CloudAnalysis.model_rebuild()


class LogicalReference(StrictModel):
    kind: Literal["run", "incident", "analysis", "event", "trace"]
    refId: str = Field(min_length=1, max_length=256)
    label: str = Field(default="", max_length=256)

    @field_validator("refId", "label")
    @classmethod
    def logical_reference_only(cls, value: str) -> str:
        reject_unsafe_result_text(value)
        return value


class EvidenceFile(StrictModel):
    """A TOS-owned business file that an active Agent lease may read.

    The contract carries an opaque download-center reference only. Storage
    bucket names, object keys, signed URLs and local paths never enter the job.
    """

    fileId: str = Field(pattern=r"^[1-9][0-9]{0,18}$")
    refId: str = Field(pattern=r"^tos-download-center:file:[1-9][0-9]{0,18}$")
    fileName: str = Field(min_length=1, max_length=255)
    role: str = Field(default="result", pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")
    contentType: str = Field(default="application/octet-stream", max_length=128)
    size: int = Field(default=0, ge=0, le=1_073_741_824)
    sha256: str = Field(default="", pattern=r"^$|^[a-f0-9]{64}$")

    @model_validator(mode="after")
    def reference_matches_file(self) -> "EvidenceFile":
        if self.refId != f"tos-download-center:file:{self.fileId}":
            raise ValueError("evidence file reference does not match fileId")
        reject_unsafe_result_text(self.fileName)
        return self


class FailureEvidence(StrictModel):
    """Bounded failure facts safe to move from cloud analysis to a local agent.

    Raw logs, source bodies, absolute paths and storage locators intentionally do
    not belong to this contract.  The local agent uses these facts only to choose
    its own read-only source searches inside an explicitly configured workspace.
    """

    errorType: str = Field(default="", max_length=128)
    message: str = Field(default="", max_length=2_000)
    normalizedStackSymbols: list[str] = Field(default_factory=list, max_length=64)
    failedStep: str = Field(default="", max_length=256)
    fingerprint: str = Field(default="", max_length=256)
    correlationId: str = Field(default="", max_length=256)
    occurredAt: datetime | None = None
    diagnosticEvidence: list[str] = Field(default_factory=list, max_length=120)

    @field_validator("errorType", "message", "failedStep", "fingerprint", "correlationId", mode="before")
    @classmethod
    def sanitize_failure_text(cls, value: object) -> str:
        return sanitize_transport_text(str(value or ""))

    @field_validator("normalizedStackSymbols", mode="before")
    @classmethod
    def normalize_stack_symbols(cls, value: object) -> list[str]:
        if not isinstance(value, list):
            return []
        output: list[str] = []
        for raw in value[:64]:
            symbol = str(raw or "").strip()
            if not symbol or len(symbol) > 256:
                continue
            # A normalized symbol may identify a package/class/function, but it
            # must never smuggle a path, stack body or source fragment.
            try:
                reject_unsafe_result_text(symbol)
            except ValueError:
                continue
            if not re.fullmatch(r"[A-Za-z_$<>][A-Za-z0-9_.$<>:-]{0,255}", symbol):
                continue
            if symbol not in output:
                output.append(symbol)
        return output

    @field_validator("diagnosticEvidence", mode="before")
    @classmethod
    def sanitize_diagnostic_evidence(cls, value: object) -> list[str]:
        if not isinstance(value, list):
            return []
        output: list[str] = []
        for raw in value[-120:]:
            line = sanitize_transport_text(str(raw or ""))[:2_000].strip()
            if line and line not in output:
                output.append(line)
        return output

    @field_validator("occurredAt")
    @classmethod
    def normalize_occurred_at(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        return (
            value.replace(tzinfo=timezone.utc)
            if value.tzinfo is None
            else value.astimezone(timezone.utc)
        )


class SourceInvestigationCreate(StrictModel):
    idempotencyKey: str = Field(default="", max_length=256)
    sourceSystem: str = Field(min_length=1, max_length=64)
    environment: str = Field(min_length=1, max_length=64)
    scopeKind: ScopeKind
    scopeId: str = Field(min_length=1, max_length=128)
    module: str = Field(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    )
    subjectRef: SubjectReference
    cloudAnalysis: CloudAnalysis
    failureEvidence: FailureEvidence = Field(default_factory=FailureEvidence)
    evidenceFiles: list[EvidenceFile] = Field(default_factory=list, max_length=128)
    references: list[LogicalReference] = Field(default_factory=list, max_length=128)
    reviewerUserId: str = Field(default="", max_length=128)

    @model_validator(mode="after")
    def analysis_ids_match(self) -> "SourceInvestigationCreate":
        if self.subjectRef.analysisId != self.cloudAnalysis.analysisId:
            raise ValueError("subjectRef and cloudAnalysis analysisId must match")
        return self


class SourceInvestigationReview(StrictModel):
    decision: Literal["approve_change", "dismiss"]
    actorId: str = Field(min_length=1, max_length=128)
    actorName: str = Field(default="", max_length=128)
    note: str = Field(default="", max_length=2_000)

    @field_validator("actorId", "actorName", "note")
    @classmethod
    def safe_review_text(cls, value: str) -> str:
        reject_unsafe_result_text(value)
        return value


class SourceReference(StrictModel):
    repoAlias: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
    relativePath: str = Field(min_length=1, max_length=1_024)
    startLine: int = Field(ge=1, le=10_000_000)
    endLine: int = Field(ge=1, le=10_000_000)
    symbol: str = Field(default="", max_length=512)
    contentHash: str = Field(min_length=64, max_length=71)

    @field_validator("relativePath")
    @classmethod
    def relative_path_only(cls, value: str) -> str:
        normalized = value.replace("\\", "/")
        if re.search(r"[\x00-\x1f]", normalized):
            raise ValueError("source path contains control characters")
        if normalized.startswith("/") or re.match(r"^[A-Za-z]:", normalized):
            raise ValueError("absolute source paths are forbidden")
        parts = [part for part in normalized.split("/") if part not in {"", "."}]
        if not parts or any(part == ".." for part in parts):
            raise ValueError("source path must remain inside its repository alias")
        if any(
            part.lower() in {".git", "node_modules", "id_rsa", "id_ed25519"}
            or part.lower().startswith(".env")
            for part in parts
        ):
            raise ValueError("sensitive or generated source paths are forbidden")
        return "/".join(parts)

    @field_validator("contentHash")
    @classmethod
    def content_hash_only(cls, value: str) -> str:
        if not _CONTENT_HASH.fullmatch(value):
            raise ValueError("contentHash must be a SHA-256 digest")
        return value.lower()

    @field_validator("symbol")
    @classmethod
    def safe_symbol(cls, value: str) -> str:
        reject_unsafe_result_text(value)
        if any(character in value for character in ("\r", "\n", "{", "}", ";", "`")):
            raise ValueError("symbol must be a logical symbol name")
        return value

    @model_validator(mode="after")
    def line_order(self) -> "SourceReference":
        if self.endLine < self.startLine:
            raise ValueError("endLine must not precede startLine")
        return self


class ChangeProposal(StrictModel):
    summary: str = Field(default="", max_length=8_000)
    approvalRequired: Literal[True] = True

    @field_validator("summary")
    @classmethod
    def reject_unsafe_summary(cls, value: str) -> str:
        reject_unsafe_result_text(value)
        return value


class SourceInvestigationResult(StrictModel):
    summary: str = Field(min_length=1, max_length=16_000)
    confidence: float = Field(ge=0, le=1)
    resultMode: Literal["review", "execution"] = "review"
    executedByLocalAgent: bool = False
    executionStatus: Literal["review_only", "changed", "no_change"] = "review_only"
    changeSummary: str = Field(default="", max_length=8_000)
    verificationSummary: str = Field(default="", max_length=8_000)
    verificationPassed: bool = False
    proposal: ChangeProposal = Field(default_factory=ChangeProposal)
    sourceRefs: list[SourceReference] = Field(default_factory=list, max_length=128)

    @field_validator("summary", "changeSummary", "verificationSummary")
    @classmethod
    def reject_unsafe_summary(cls, value: str) -> str:
        reject_unsafe_result_text(value)
        return value

    @model_validator(mode="after")
    def result_matches_phase(self) -> "SourceInvestigationResult":
        if self.resultMode == "review":
            if self.executedByLocalAgent or self.executionStatus != "review_only":
                raise ValueError("read-only review must not claim source execution")
            if self.changeSummary or self.verificationSummary or self.verificationPassed:
                raise ValueError("read-only review must not contain execution results")
            return self
        if not self.executedByLocalAgent:
            raise ValueError("execution result must come from the local LuenThai Agent")
        if self.executionStatus not in {"changed", "no_change"}:
            raise ValueError("execution result requires changed or no_change status")
        if not self.changeSummary or not self.verificationSummary:
            raise ValueError("execution result requires change and verification summaries")
        return self


class SourceInvestigationHeartbeat(StrictModel):
    agentId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(min_length=1, max_length=128)
    progress: "SourceInvestigationProgress | None" = None


class SourceInvestigationEvidenceFileAccess(StrictModel):
    agentId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(min_length=1, max_length=128)


class SourceInvestigationProgress(StrictModel):
    phase: str = Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9._-]*$")
    title: str = Field(min_length=1, max_length=256)
    tool: Literal[
        "",
        "agent.run",
        "source.search",
        "source.read",
        "source.symbols",
        "source.modify",
        "source.verify",
    ] = ""
    status: Literal["started", "running", "completed", "failed"]

    @field_validator("title")
    @classmethod
    def safe_title(cls, value: str) -> str:
        reject_unsafe_result_text(value)
        return value


class SourceInvestigationCompletion(StrictModel):
    agentId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(min_length=1, max_length=128)
    outcome: Literal["completed", "failed"] = "completed"
    result: SourceInvestigationResult | None = None
    error: str = Field(default="", max_length=2_000)

    @model_validator(mode="after")
    def result_matches_outcome(self) -> "SourceInvestigationCompletion":
        if self.outcome == "completed" and self.result is None:
            raise ValueError("completed outcome requires result")
        if self.outcome == "failed" and (self.result is not None or not self.error):
            raise ValueError("failed outcome requires error and must not contain result")
        if self.error:
            reject_unsafe_result_text(self.error)
        return self


class SourceInvestigationQuery(StrictModel):
    page: int = Field(default=1, ge=1)
    pageSize: int = Field(default=20, ge=1, le=100)
    sourceSystem: str = Field(default="", max_length=64)
    environment: str = Field(default="", max_length=64)
    scopeKind: str = Field(default="", max_length=16)
    scopeId: str = Field(default="", max_length=128)
    module: str = Field(default="", max_length=128)
    status: str = Field(default="", max_length=32)
    reviewStatus: str = Field(default="", max_length=32)
    subjectKind: str = Field(default="", max_length=16)
    runId: str = Field(default="", max_length=128)
    canonicalRunKey: str = Field(default="", pattern=r"^$|^[a-f0-9]{64}$")
    fingerprint: str = Field(default="", max_length=256)
    dateFrom: datetime | None = None
    dateTo: datetime | None = None

    @model_validator(mode="after")
    def normalize_date_range(self) -> "SourceInvestigationQuery":
        for name in ("dateFrom", "dateTo"):
            value = getattr(self, name)
            if value is not None:
                normalized = (
                    value.replace(tzinfo=timezone.utc)
                    if value.tzinfo is None
                    else value.astimezone(timezone.utc)
                )
                object.__setattr__(self, name, normalized)
        if self.dateFrom and self.dateTo and self.dateFrom > self.dateTo:
            raise ValueError("dateFrom must not be after dateTo")
        subject_identifier_filter = bool(
            self.runId or self.canonicalRunKey or self.fingerprint
        )
        if subject_identifier_filter and not all(
            (self.sourceSystem, self.environment, self.scopeKind, self.scopeId)
        ):
            raise ValueError("subject filters require a complete trusted scope")
        if (self.runId or self.canonicalRunKey) and (
            self.fingerprint or self.subjectKind not in {"", "run"}
        ):
            raise ValueError("runId/canonicalRunKey are valid only for run investigations")
        if self.fingerprint and (
            self.runId or self.canonicalRunKey or self.subjectKind not in {"", "incident"}
        ):
            raise ValueError("fingerprint is valid only for incident investigations")
        return self


def sanitize_transport_text(value: str) -> str:
    redacted = str(redact_value(value))
    redacted = _CODE_BLOCK.sub("[code block omitted]", redacted)
    redacted = str(omit_internal_storage_fields(redacted))
    redacted = _WINDOWS_ABSOLUTE.sub("[local path omitted]", redacted)
    redacted = _POSIX_ABSOLUTE.sub("[local path omitted]", redacted)
    redacted = _SIGNED_URL.sub("[storage locator omitted]", redacted)
    redacted = _STORAGE_SCHEME.sub("[storage locator omitted]", redacted)
    lines = redacted.splitlines()
    if len(lines) > 50:
        redacted = "\n".join(lines[:50]) + "\n[additional lines omitted]"
    return redacted


def reject_unsafe_result_text(value: str) -> None:
    if _WINDOWS_ABSOLUTE.search(value) or _POSIX_ABSOLUTE.search(value):
        raise ValueError("absolute source paths are forbidden")
    if INTERNAL_STORAGE_TEXT.search(value) or _SIGNED_URL.search(value) or _STORAGE_SCHEME.search(value):
        raise ValueError("storage locators are forbidden")
    if any(pattern.search(value) for pattern in SECRET_VALUE_PATTERNS):
        raise ValueError("secret-bearing text is forbidden")
    if "```" in value or value.count("\n") > 50:
        raise ValueError("source-code bodies are forbidden; return sourceRefs instead")
