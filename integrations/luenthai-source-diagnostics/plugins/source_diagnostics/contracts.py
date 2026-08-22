"""Serializable contracts shared by the source diagnostics backend."""

from __future__ import annotations

import math
import re
from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass(frozen=True)
class WorkspaceConfig:
    alias: str
    local_path: str
    modules: tuple[str, ...] = ()

    def public_dict(self) -> dict[str, Any]:
        """Registration-safe form. Local paths never leave this process."""
        return {"alias": self.alias, "modules": list(self.modules)}


@dataclass(frozen=True)
class ConnectionConfig:
    id: str
    name: str
    base_url: str
    agent_id: str
    source_system: str
    environment: str
    scope_kind: str
    scope_id: str
    enabled: bool
    allow_source_to_local_model: bool
    poll_seconds: int
    has_token: bool
    workspaces: tuple[WorkspaceConfig, ...] = ()

    def public_dict(self) -> dict[str, Any]:
        value = asdict(self)
        value.pop("has_token", None)
        value["hasToken"] = self.has_token
        value["allowSourceToLocalModel"] = value.pop("allow_source_to_local_model")
        value["pollSeconds"] = value.pop("poll_seconds")
        value["baseUrl"] = value.pop("base_url")
        value["agentId"] = value.pop("agent_id")
        value["sourceSystem"] = value.pop("source_system")
        value["environment"] = value.pop("environment")
        value["scopeKind"] = value.pop("scope_kind")
        value["scopeId"] = value.pop("scope_id")
        value["workspaces"] = [
            workspace.public_dict() | {"localPath": workspace.local_path}
            for workspace in self.workspaces
        ]
        return value


@dataclass
class SourceReference:
    repo_alias: str
    relative_path: str
    start_line: int
    end_line: int
    symbol: str = ""
    content_hash: str = ""

    def cloud_dict(self) -> dict[str, Any]:
        digest = self.content_hash.lower()
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            # Observer validates refs strictly. Never emit a malformed hash;
            # callers must compute a genuine SHA-256 over the referenced lines.
            raise ValueError("source reference contentHash must be a 64-character SHA-256 hex digest")
        return {
            "repoAlias": self.repo_alias,
            "relativePath": self.relative_path,
            "startLine": self.start_line,
            "endLine": self.end_line,
            "symbol": self.symbol,
            "contentHash": digest,
        }


@dataclass
class AnalysisOutcome:
    summary: str
    confidence: float
    proposal: dict[str, Any]
    source_refs: list[SourceReference] = field(default_factory=list)
    timeline: list[dict[str, Any]] = field(default_factory=list)
    mode: str = "static"
    result_mode: str = "review"
    executed_by_local_agent: bool = False
    execution_status: str = "review_only"
    change_summary: str = ""
    verification_summary: str = ""
    verification_passed: bool = False

    def cloud_dict(self) -> dict[str, Any]:
        proposal = dict(self.proposal)
        proposal["title"] = str(proposal.get("title") or "请审核本机生成的修复建议")[:2_000]
        proposal["rationale"] = str(proposal.get("rationale") or "")[:10_000]
        raw_steps = proposal.get("steps")
        proposal["steps"] = (
            [str(step)[:2_000] for step in raw_steps[:30]] if isinstance(raw_steps, list) else []
        )
        proposal["status"] = "proposed"
        proposal["approvalRequired"] = True
        try:
            confidence = float(self.confidence)
        except (TypeError, ValueError):
            confidence = 0.0
        if not math.isfinite(confidence):
            confidence = 0.0
        return {
            "summary": str(self.summary)[:20_000],
            "confidence": max(0.0, min(1.0, confidence)),
            "resultMode": "execution" if self.result_mode == "execution" else "review",
            "executedByLocalAgent": self.executed_by_local_agent is True,
            "executionStatus": (
                self.execution_status
                if self.execution_status in {"review_only", "changed", "no_change"}
                else "review_only"
            ),
            "changeSummary": str(self.change_summary or "")[:8_000],
            "verificationSummary": str(self.verification_summary or "")[:8_000],
            "verificationPassed": self.verification_passed is True,
            "proposal": proposal,
            "sourceRefs": [ref.cloud_dict() for ref in self.source_refs],
            "analysisMode": self.mode,
        }
