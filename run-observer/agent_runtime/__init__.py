"""Portable, host-neutral agent execution runtime.

The package intentionally imports neither TOS nor Hermes. Host applications
adapt their own requests, providers, persistence and tools at the boundary.
"""

from .context import ContextBuilder, EvidenceCompactor
from .models import AgentContext, AgentTask, EvidenceItem, ProviderResult, TaskStatus
from .providers import Provider, ProviderError, ProviderRegistry
from .runtime import (
    AgentRuntime,
    CircuitBreakerConfig,
    QueueFullError,
    RetryPolicy,
    RuntimeConfig,
    RuntimeTaskError,
    TaskHandle,
)
from .store import RuntimeStore, SQLiteRuntimeStore
from .tools import (
    ToolDefinition,
    ToolGateway,
    ToolInvocationContext,
    ToolPermissionDenied,
    ToolRegistry,
)

__all__ = [
    "AgentContext",
    "AgentRuntime",
    "AgentTask",
    "CircuitBreakerConfig",
    "ContextBuilder",
    "EvidenceCompactor",
    "EvidenceItem",
    "Provider",
    "ProviderError",
    "ProviderRegistry",
    "ProviderResult",
    "QueueFullError",
    "RetryPolicy",
    "RuntimeConfig",
    "RuntimeStore",
    "RuntimeTaskError",
    "SQLiteRuntimeStore",
    "TaskHandle",
    "TaskStatus",
    "ToolDefinition",
    "ToolGateway",
    "ToolInvocationContext",
    "ToolPermissionDenied",
    "ToolRegistry",
]
