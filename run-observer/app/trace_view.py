from __future__ import annotations

from typing import Any

from agent_runtime import RuntimeStore

from .redaction import omit_internal_storage_fields


def list_agent_traces(
    store: RuntimeStore,
    *,
    correlation_id: str,
    source_system: str,
    environment: str,
    scope_kind: str = "",
    scope_id: str = "",
    canonical_run_key: str = "",
    limit: int = 50,
) -> list[dict[str, Any]]:
    output: list[dict[str, Any]] = []
    for task in store.list_tasks(correlation_id=correlation_id, limit=limit):
        payload = task.get("payload") or {}
        metadata = payload.get("metadata") or {}
        if str(metadata.get("sourceSystem") or "") != source_system:
            continue
        if str(metadata.get("environment") or "") != environment:
            continue
        if canonical_run_key and str(metadata.get("canonicalRunKey") or "") != canonical_run_key:
            continue
        if scope_id:
            explicit_kind = str(metadata.get("scopeKind") or "")
            explicit_id = str(metadata.get("scopeId") or "")
            if explicit_kind or explicit_id:
                if explicit_kind != scope_kind or explicit_id != scope_id:
                    continue
            else:
                metadata_scope_id = {
                    "tenant": str(metadata.get("tenantId") or ""),
                    "owner": str(metadata.get("ownerUserId") or ""),
                    "instance": str(metadata.get("instanceId") or ""),
                }.get(scope_kind, "")
                if metadata_scope_id != scope_id:
                    continue
        attempts = [_attempt_payload(item) for item in store.list_attempts(task["task_id"])]
        events = [_event_payload(item) for item in store.list_events(task["task_id"])]
        output.append(
            omit_internal_storage_fields(
                {
                    "taskId": task["task_id"],
                    "traceId": task["trace_id"],
                    "correlationId": task["correlation_id"],
                    "provider": task["provider"],
                    "status": task["status"],
                    "mode": str(metadata.get("mode") or "analysis"),
                    "question": str((payload.get("payload") or {}).get("question") or "")[:2_000],
                    "createdAt": task["created_at"],
                    "updatedAt": task["updated_at"],
                    "attempts": attempts,
                    "events": events,
                    "result": task.get("result"),
                    "error": task.get("error"),
                }
            )
        )
    return output


def _attempt_payload(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "attempt": item.get("attempt"),
        "provider": item.get("provider"),
        "status": item.get("status"),
        "startedAt": item.get("started_at"),
        "finishedAt": item.get("finished_at"),
        "durationMs": item.get("duration_ms"),
        "errorCode": item.get("error_code") or "",
        "retryable": bool(item.get("retryable")),
    }


def _event_payload(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "eventId": item.get("event_id"),
        "type": item.get("event_type"),
        "createdAt": item.get("created_at"),
        "details": item.get("details") or {},
    }
