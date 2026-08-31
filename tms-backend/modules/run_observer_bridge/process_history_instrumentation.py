from __future__ import annotations

import hashlib
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException

from utils.request_identity import DataScope

from .runtime import bridge


logger = logging.getLogger(__name__)


async def publish_process_history_completion(
    record: dict[str, Any],
    scope: DataScope,
) -> None:
    """把统一处理历史转换为幂等的 Run Observer 生命周期事件。"""

    run_id = _text(record.get("record_id") or record.get("id"), 128)
    module_id = _text(record.get("module_id"), 128)
    if not run_id or not module_id:
        return

    created_at = _datetime(record.get("created_at"))
    duration_ms = max(0, _integer(record.get("duration_ms")))
    started_at = created_at - timedelta(milliseconds=duration_ms)
    status = _text(record.get("status"), 32).lower()
    succeeded = status == "success"
    terminal_type = "run.succeeded" if succeeded else "run.failed"
    workspace_id = _text(record.get("person_id"), 64)
    instance_id = _portal_instance_id(scope)
    common = {
        "source": {
            "system": bridge.source_system,
            "instanceId": instance_id,
            "environment": bridge.environment,
        },
        "run": {
            "runId": run_id,
            "moduleId": module_id,
            "attemptId": run_id,
            "batchId": "",
            "parentRunId": "",
            "trigger": "manual",
        },
        "scope": {
            "tenantId": scope.tenant_id or "",
            "organizationId": "",
            "ownerUserId": scope.user_id or "",
            "ownerName": scope.username,
            "deviceId": "",
            "workspaceId": workspace_id,
        },
        "extensions": {
            "instrumentation": "process-history",
        },
    }
    events = [
        {
            "schemaVersion": "1.0",
            "eventId": _event_id(scope, run_id, "started"),
            **common,
            "sequence": 0,
            "type": "run.started",
            "occurredAt": started_at.isoformat(),
            "payload": {
                "name": _text(record.get("module_name"), 255) or module_id,
                "durationMs": duration_ms,
            },
        },
    ]
    output_available = bool(record.get("result_file_id") or record.get("output_file"))
    if output_available:
        events.append({
            "schemaVersion": "1.0",
            "eventId": _event_id(scope, run_id, "artifact"),
            **common,
            "sequence": 1,
            "type": "run.artifact",
            "occurredAt": created_at.isoformat(),
            "payload": {
                "fileId": _text(record.get("result_file_id"), 64),
                "role": "result_file",
                "displayName": "处理结果文件",
                "contentType": _text(record.get("result_file_content_type"), 128),
                "size": max(0, _integer(record.get("result_file_size"))),
            },
        })
    events.append(
        {
            "schemaVersion": "1.0",
            "eventId": _event_id(scope, run_id, "terminal"),
            **common,
            "sequence": 2 if output_available else 1,
            "type": terminal_type,
            "occurredAt": created_at.isoformat(),
            "payload": {
                "status": status or ("success" if succeeded else "error"),
                "message": _text(record.get("message"), 2_000),
                "durationMs": duration_ms,
                "outputAvailable": output_available,
            },
        },
    )
    try:
        await bridge.ingest_events(events)
    except HTTPException as exc:
        if exc.status_code == 503:
            return
        logger.warning(
            "process history observation rejected: run_id=%s status=%s",
            run_id,
            exc.status_code,
        )
    except Exception as exc:  # fail-open: monitoring must never fail the user's work
        logger.warning(
            "process history observation failed: run_id=%s error_type=%s",
            run_id,
            type(exc).__name__,
        )


def _event_id(scope: DataScope, run_id: str, phase: str) -> str:
    material = f"process-history\0{scope.tenant_id or ''}\0{scope.user_id or ''}\0{run_id}\0{phase}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def _portal_instance_id(scope: DataScope) -> str:
    owner = scope.user_id or "legacy-local"
    return "portal-" + hashlib.sha256(owner.encode("utf-8")).hexdigest()[:24]


def _datetime(value: Any) -> datetime:
    if isinstance(value, datetime):
        parsed = value
    else:
        try:
            parsed = datetime.fromisoformat(str(value or "").replace("Z", "+00:00"))
        except ValueError:
            parsed = datetime.now(timezone.utc)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _integer(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _text(value: Any, maximum: int) -> str:
    return " ".join(str(value or "").split())[:maximum]
