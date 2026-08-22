from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable


class ToolPermissionDenied(PermissionError):
    pass


@dataclass(frozen=True)
class ToolInvocationContext:
    """Trusted task identity supplied by the runtime, never by the model."""

    task_id: str
    trace_id: str
    correlation_id: str
    scope_id: str
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class ToolDefinition:
    name: str
    handler: Callable[[dict[str, Any]], Any]
    required_capabilities: frozenset[str] = field(default_factory=frozenset)
    authorizer: Callable[[dict[str, Any], ToolInvocationContext], None] | None = None


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, ToolDefinition] = {}
        self._lock = threading.RLock()

    def register(self, definition: ToolDefinition, *, replace: bool = False) -> None:
        if not definition.name.strip():
            raise ValueError("tool name must not be empty")
        with self._lock:
            if definition.name in self._tools and not replace:
                raise ValueError(f"tool already registered: {definition.name}")
            self._tools[definition.name] = definition

    def get(self, name: str) -> ToolDefinition:
        with self._lock:
            try:
                return self._tools[name]
            except KeyError as exc:
                raise KeyError(f"unknown tool: {name}") from exc


class ToolGateway:
    """Capability-scoped tool facade; providers never receive raw registries."""

    def __init__(
        self,
        registry: ToolRegistry,
        allowed_capabilities: frozenset[str],
        audit: Callable[[str, dict[str, Any]], None],
        *,
        deadline: float | None = None,
        clock: Callable[[], float] = time.monotonic,
        invocation_context: ToolInvocationContext | None = None,
    ) -> None:
        self._registry = registry
        self._allowed = allowed_capabilities
        self._audit = audit
        self._deadline = deadline
        self._clock = clock
        self._invocation_context = invocation_context

    def call(self, name: str, arguments: dict[str, Any] | None = None) -> Any:
        if self._deadline is not None and self._clock() >= self._deadline:
            self._audit("tool.denied", {"tool": name, "reason": "task_deadline_exceeded"})
            raise ToolPermissionDenied(f"tool '{name}' cannot run after the task deadline")
        definition = self._registry.get(name)
        missing = definition.required_capabilities - self._allowed
        argument_keys = sorted((arguments or {}).keys())
        if missing:
            self._audit(
                "tool.denied",
                {"tool": name, "missingCapabilities": sorted(missing), "argumentKeys": argument_keys},
            )
            raise ToolPermissionDenied(
                f"tool '{name}' requires capabilities: {', '.join(sorted(missing))}"
            )
        safe_arguments = dict(arguments or {})
        if definition.authorizer is not None:
            if self._invocation_context is None:
                self._audit(
                    "tool.denied",
                    {"tool": name, "reason": "missing_trusted_context", "argumentKeys": argument_keys},
                )
                raise ToolPermissionDenied(f"tool '{name}' requires trusted task context")
            try:
                definition.authorizer(safe_arguments, self._invocation_context)
            except ToolPermissionDenied:
                self._audit(
                    "tool.denied",
                    {"tool": name, "reason": "scope_mismatch", "argumentKeys": argument_keys},
                )
                raise
        started = time.monotonic()
        self._audit("tool.started", {"tool": name, "argumentKeys": argument_keys})
        try:
            result = definition.handler(safe_arguments)
        except Exception as exc:
            safe_code = _safe_error_code(exc)
            self._audit(
                "tool.failed",
                {
                    "tool": name,
                    "errorType": type(exc).__name__,
                    **({"errorCode": safe_code} if safe_code else {}),
                    "durationMs": round((time.monotonic() - started) * 1000, 3),
                },
            )
            raise
        result_summary = _safe_result_summary(result)
        self._audit(
            "tool.succeeded",
            {
                "tool": name,
                "durationMs": round((time.monotonic() - started) * 1000, 3),
                **result_summary,
            },
        )
        return result


def _safe_error_code(exc: Exception) -> str:
    value = str(exc).strip()
    return value if re.fullmatch(r"[a-z][a-z0-9_.-]{0,63}", value) else ""


def _safe_result_summary(result: Any) -> dict[str, Any]:
    if not isinstance(result, dict):
        return {}
    output: dict[str, Any] = {}
    status = str(result.get("status") or "").strip().lower()
    if re.fullmatch(r"[a-z][a-z0-9_.-]{0,31}", status):
        output["resultStatus"] = status
    returned_bytes = result.get("returnedBytes")
    if isinstance(returned_bytes, int) and returned_bytes >= 0:
        output["returnedBytes"] = min(returned_bytes, 1_073_741_824)
    evidence = result.get("evidence")
    lines = evidence.get("lines") if isinstance(evidence, dict) else None
    if isinstance(lines, list):
        output["resultCount"] = min(len(lines), 100_000)
    return output
