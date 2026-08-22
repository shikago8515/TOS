from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from enum import Enum
from typing import Any


class TaskStatus(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass(frozen=True)
class EvidenceItem:
    """One evidence fragment; higher priority survives context pressure first."""

    kind: str
    content: Any
    priority: int = 0
    source: str = ""


@dataclass(frozen=True)
class AgentTask:
    payload: dict[str, Any]
    provider: str
    scope_id: str = "local"
    evidence: tuple[EvidenceItem, ...] = ()
    allowed_capabilities: frozenset[str] = frozenset()
    timeout_seconds: float = 30.0
    max_attempts: int = 3
    task_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    trace_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    correlation_id: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not self.provider.strip():
            raise ValueError("provider must not be empty")
        if not self.scope_id.strip():
            raise ValueError("scope_id must not be empty")
        if self.timeout_seconds <= 0:
            raise ValueError("timeout_seconds must be positive")
        if self.max_attempts < 1:
            raise ValueError("max_attempts must be at least one")


@dataclass(frozen=True)
class AgentContext:
    task_id: str
    trace_id: str
    correlation_id: str
    scope_id: str
    payload: dict[str, Any]
    evidence: tuple[dict[str, Any], ...]
    metadata: dict[str, Any]


@dataclass(frozen=True)
class ProviderResult:
    output: dict[str, Any]
    usage: dict[str, Any] = field(default_factory=dict)
    provider_metadata: dict[str, Any] = field(default_factory=dict)
