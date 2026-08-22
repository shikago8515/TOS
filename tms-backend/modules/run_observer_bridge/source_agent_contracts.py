from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


# Local mirror of the Observer wire contract: validation stays strict without
# importing the optional Observer service into the TOS process.
ScopeKind = Literal["tenant", "owner", "instance"]
_LOGICAL_MODULE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_CONTENT_HASH = re.compile(r"^(?:sha256:)?[a-fA-F0-9]{64}$")
_ABSOLUTE_PATH = re.compile(r"(?i)(?:\b[a-z]:[\\/]|^/|file://|\\\\[^\\\s]+[\\/])")
_POSIX_ABSOLUTE = re.compile(
    r"(?<![:/A-Za-z0-9])/(?:[A-Za-z0-9._-]+/)+[A-Za-z0-9._-]+(?:\.[A-Za-z0-9._-]+)?"
)
_STORAGE_LOCATOR = re.compile(
    r"(?i)(?:\b(?:s3|gs|oss|minio|azure)://|https?://\S*(?:signature=|sig=|token=|x-amz-))"
)
_SECRET_VALUE = re.compile(
    r"(?i)(?:\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|"
    r"(?:token|password|secret|api[_-]?key)\s*[=:]\s*[^\s,;]+|"
    r"cookie:\s*[^\r\n]+)"
)
_INTERNAL_STORAGE = re.compile(
    r"(?i)(?:bucket|object[_-]?key|(?:pre)?signed[_-]?url)\s*[=:]\s*"
    r"(?:\"[^\"]*\"|'[^']*'|[^\s,;]+)"
)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class WorkspaceBinding(StrictModel):
    repoAlias: str = Field(
        min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$"
    )
    modules: list[str] = Field(min_length=1, max_length=128)

    @field_validator("modules")
    @classmethod
    def validate_modules(cls, value: list[str]) -> list[str]:
        modules: list[str] = []
        for item in value:
            if len(item) > 128 or not _LOGICAL_MODULE.fullmatch(item):
                raise ValueError("module must be a logical identifier")
            if item not in modules:
                modules.append(item)
        return modules


class AgentBinding(StrictModel):
    sourceSystem: str = Field(min_length=1, max_length=64)
    environment: str = Field(min_length=1, max_length=64)
    scopeKind: ScopeKind
    scopeId: str = Field(min_length=1, max_length=128)
    workspaces: list[WorkspaceBinding] = Field(min_length=1, max_length=32)


class SourceAgentRegistration(StrictModel):
    agentId: str = Field(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    agentVersion: str = Field(default="", max_length=64)
    bindings: list[AgentBinding] = Field(min_length=1, max_length=128)

    @model_validator(mode="after")
    def validate_mapping_limit(self) -> "SourceAgentRegistration":
        workspaces = sum(len(binding.workspaces) for binding in self.bindings)
        modules = sum(
            len(workspace.modules)
            for binding in self.bindings
            for workspace in binding.workspaces
        )
        if workspaces > 256 or modules > 2_048:
            raise ValueError("source agent registration mapping limit exceeded")
        return self


class SourceInvestigationProgress(StrictModel):
    phase: str = Field(
        min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9._-]*$"
    )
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
    def validate_title(cls, value: str) -> str:
        _reject_transport_leak(value)
        return value


class SourceInvestigationHeartbeat(StrictModel):
    agentId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(min_length=1, max_length=128)
    progress: SourceInvestigationProgress | None = None


class SourceInvestigationEvidenceFileAccess(StrictModel):
    agentId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(min_length=1, max_length=128)


class SourceReference(StrictModel):
    repoAlias: str = Field(
        min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$"
    )
    relativePath: str = Field(min_length=1, max_length=1_024)
    startLine: int = Field(ge=1, le=10_000_000)
    endLine: int = Field(ge=1, le=10_000_000)
    symbol: str = Field(default="", max_length=512)
    contentHash: str = Field(min_length=64, max_length=71)

    @field_validator("relativePath")
    @classmethod
    def validate_relative_path(cls, value: str) -> str:
        normalized = value.replace("\\", "/")
        parts = [part for part in normalized.split("/") if part not in {"", "."}]
        if (
            normalized.startswith("/")
            or re.match(r"^[A-Za-z]:", normalized)
            or not parts
            or any(part == ".." for part in parts)
            or any(part.lower() in {".git", "node_modules", "id_rsa", "id_ed25519"}
                   or part.lower().startswith(".env") for part in parts)
        ):
            raise ValueError("source path must remain inside its repository alias")
        return "/".join(parts)

    @field_validator("contentHash")
    @classmethod
    def validate_hash(cls, value: str) -> str:
        if not _CONTENT_HASH.fullmatch(value):
            raise ValueError("contentHash must be a SHA-256 digest")
        return value.lower()

    @field_validator("symbol")
    @classmethod
    def validate_symbol(cls, value: str) -> str:
        _reject_transport_leak(value)
        if any(character in value for character in ("\r", "\n", "{", "}", ";", "`")):
            raise ValueError("symbol must be a logical symbol name")
        return value

    @model_validator(mode="after")
    def validate_line_order(self) -> "SourceReference":
        if self.endLine < self.startLine:
            raise ValueError("endLine must not precede startLine")
        return self


class ChangeProposal(StrictModel):
    summary: str = Field(default="", max_length=8_000)
    approvalRequired: Literal[True] = True

    @field_validator("summary")
    @classmethod
    def validate_summary(cls, value: str) -> str:
        _reject_transport_leak(value)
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
    def validate_summary(cls, value: str) -> str:
        _reject_transport_leak(value)
        return value

    @model_validator(mode="after")
    def validate_result_phase(self) -> "SourceInvestigationResult":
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


class SourceInvestigationCompletion(StrictModel):
    agentId: str = Field(min_length=1, max_length=128)
    leaseId: str = Field(min_length=1, max_length=128)
    outcome: Literal["completed", "failed"] = "completed"
    result: SourceInvestigationResult | None = None
    error: str = Field(default="", max_length=2_000)

    @model_validator(mode="after")
    def validate_outcome(self) -> "SourceInvestigationCompletion":
        if self.outcome == "completed" and self.result is None:
            raise ValueError("completed outcome requires result")
        if self.outcome == "failed" and (self.result is not None or not self.error):
            raise ValueError("failed outcome requires error and must not contain result")
        if self.error:
            _reject_transport_leak(self.error)
        return self


def _reject_transport_leak(value: str) -> None:
    if (
        _ABSOLUTE_PATH.search(value)
        or _POSIX_ABSOLUTE.search(value)
        or _STORAGE_LOCATOR.search(value)
        or _SECRET_VALUE.search(value)
        or _INTERNAL_STORAGE.search(value)
        or "```" in value
        or value.count("\n") > 50
    ):
        raise ValueError("source bodies, local paths, storage locators and secrets are forbidden")
