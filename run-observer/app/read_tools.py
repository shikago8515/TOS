from __future__ import annotations

from typing import Any

from agent_runtime import (
    ToolDefinition,
    ToolInvocationContext,
    ToolPermissionDenied,
    ToolRegistry,
)

from .evidence_broker import EvidenceBroker
from .evidence_contracts import EvidenceRequestSpec


LOCAL_EVIDENCE_CAPABILITY = "local-evidence:read"
LOCAL_EVIDENCE_TOOL = "local_helper.search_evidence"


def build_read_tool_registry(broker: EvidenceBroker) -> ToolRegistry:
    registry = ToolRegistry()

    def authorize(arguments: dict[str, Any], context: ToolInvocationContext) -> None:
        trusted = context.metadata
        for key in ("sourceSystem", "environment", "instanceId", "runId", "tenantId", "ownerUserId"):
            supplied = str(arguments.get(key) or "")
            expected = str(trusted.get(key) or "")
            if supplied and supplied != expected:
                raise ToolPermissionDenied(f"{key} is outside the active investigation")
            arguments[key] = expected
        if not arguments["sourceSystem"] or not arguments["environment"]:
            raise ToolPermissionDenied("source identity is unavailable")
        if not arguments["instanceId"] or not (
            arguments["runId"] or str(trusted.get("fingerprint") or "")
        ):
            raise ToolPermissionDenied("local helper identity is unavailable")
        arguments["attemptId"] = str(trusted.get("attemptId") or arguments.get("attemptId") or "")
        arguments["investigationId"] = context.task_id
        arguments["requesterUserId"] = str(
            trusted.get("requesterUserId") or "run-observer-agent"
        )
        arguments["requesterName"] = str(
            trusted.get("requesterName") or "Run Observer Agent"
        )
        arguments["purpose"] = "automatic_run_analysis"

    def read_local_evidence(arguments: dict[str, Any]) -> dict[str, Any]:
        wait_seconds = min(10.0, max(0.0, float(arguments.pop("waitSeconds", 8.0))))
        spec = EvidenceRequestSpec.model_validate(arguments)
        return broker.request_and_wait(
            spec,
            wait_seconds=wait_seconds,
            persist_on_timeout=True,
        )

    registry.register(
        ToolDefinition(
            name=LOCAL_EVIDENCE_TOOL,
            handler=read_local_evidence,
            required_capabilities=frozenset({LOCAL_EVIDENCE_CAPABILITY}),
            authorizer=authorize,
        )
    )
    return registry
