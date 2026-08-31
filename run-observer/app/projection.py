from __future__ import annotations

import hashlib
import json
from datetime import datetime
from typing import Any

from .analysis_policy import AnalysisPolicy, classify_run_outcome, running_outcome
from .contracts import EventType, RunEvent, TERMINAL_EVENT_TYPES


STATUS_BY_EVENT: dict[EventType, str] = {
    EventType.RUN_STARTED: "running",
    EventType.RUN_RESUMED: "running",
    EventType.SUCCEEDED: "success",
    EventType.PARTIAL: "partial",
    EventType.FAILED: "failed",
    EventType.INTERRUPTED: "interrupted",
    EventType.CANCELED: "canceled",
}
TERMINAL_STATUSES = {"success", "partial", "failed", "interrupted", "canceled"}


class InvalidStateTransition(ValueError):
    pass


def fingerprint_error(payload: dict[str, Any]) -> str:
    source = "|".join(
        str(payload.get(key) or "").strip().lower()
        for key in ("errorType", "errorCode", "stepId", "message", "error")
    )
    if not source.strip("|"):
        return ""
    return hashlib.sha256(source.encode("utf-8", errors="replace")).hexdigest()


def project_snapshot(current: dict[str, Any] | None, event: RunEvent) -> dict[str, Any]:
    occurred_at = event.occurred_at
    event_type = event.type
    is_late_side_event = event_type in {EventType.ARTIFACT, EventType.LOG, EventType.HEARTBEAT}

    if current:
        current_sequence = int(current.get("sequence") or 0)
        current_status = str(current.get("status") or "")
        if event.sequence < current_sequence and not is_late_side_event:
            return current
        if current_status in TERMINAL_STATUSES:
            if event_type == EventType.RUN_RESUMED and event.sequence > current_sequence:
                pass
            elif event_type in TERMINAL_EVENT_TYPES and event.sequence >= current_sequence:
                next_status = STATUS_BY_EVENT[event_type]
                if next_status != current_status:
                    raise InvalidStateTransition(
                        f"terminal run cannot change from {current_status} to {next_status} without run.resumed"
                    )
            elif not is_late_side_event and event_type not in {EventType.STEP_FINISHED}:
                raise InvalidStateTransition("terminal run only accepts late log, heartbeat, artifact or run.resumed events")

    snapshot: dict[str, Any] = dict(current or {})
    snapshot.update(
        {
            "sourceSystem": event.source.system,
            "environment": event.source.environment,
            "instanceId": event.source.instance_id,
            "sourceVersion": event.source.version,
            "runId": event.run.run_id,
            "attemptId": event.run.attempt_id,
            "moduleId": event.run.module_id,
            "batchId": event.run.batch_id,
            "tenantId": event.scope.tenant_id,
            "organizationId": event.scope.organization_id,
            "ownerUserId": event.scope.owner_user_id,
            "ownerName": event.scope.owner_name,
            "deviceId": event.scope.device_id,
            "workspaceId": event.scope.workspace_id,
            "sequence": max(int(snapshot.get("sequence") or 0), event.sequence),
            "lastEventAt": max_datetime(snapshot.get("lastEventAt"), occurred_at),
        }
    )
    if event_type in STATUS_BY_EVENT:
        snapshot["status"] = STATUS_BY_EVENT[event_type]
    else:
        snapshot.setdefault("status", "running")

    message = str(event.payload.get("message") or event.payload.get("error") or "")[:2000]
    if message:
        snapshot["message"] = message
    else:
        snapshot.setdefault("message", "")

    if event_type in {EventType.RUN_STARTED, EventType.RUN_RESUMED}:
        snapshot["startedAt"] = occurred_at
        snapshot["finishedAt"] = None
        snapshot["errorFingerprint"] = ""
        snapshot["progressPercent"] = 0.0
        snapshot.update(running_outcome().snapshot_fields())
        snapshot.update(
            {
                "businessStatus": "not_applicable",
                "businessNote": "",
                "businessReviewedBy": "",
                "businessReviewedByName": "",
                "businessReviewedAt": None,
            }
        )
    elif event_type in TERMINAL_EVENT_TYPES:
        snapshot["finishedAt"] = occurred_at
        decision = classify_run_outcome(event_type.value, event.payload)
        snapshot.update(decision.snapshot_fields())
        if decision.category.value == "business_incomplete":
            if snapshot.get("businessStatus") in {None, "not_applicable"}:
                snapshot["businessStatus"] = "pending"
        else:
            snapshot["businessStatus"] = "not_applicable"
        if decision.analysis_policy == AnalysisPolicy.AUTOMATIC:
            snapshot["errorFingerprint"] = fingerprint_error(event.payload)
        else:
            snapshot["errorFingerprint"] = ""

    if event_type == EventType.HEARTBEAT:
        snapshot["lastHeartbeatAt"] = occurred_at
    else:
        snapshot.setdefault("lastHeartbeatAt", None)

    if event_type == EventType.PROGRESS:
        raw_percent = event.payload.get("percent")
        if isinstance(raw_percent, (int, float)):
            snapshot["progressPercent"] = min(100.0, max(0.0, float(raw_percent)))
    elif event_type == EventType.SUCCEEDED:
        snapshot["progressPercent"] = 100.0

    if event_type in {EventType.STEP_STARTED, EventType.STEP_FINISHED}:
        snapshot["currentStepId"] = str(event.payload.get("stepId") or "")[:128]
        snapshot["currentStepName"] = str(event.payload.get("stepName") or event.payload.get("name") or "")[:255]
    else:
        snapshot.setdefault("currentStepId", "")
        snapshot.setdefault("currentStepName", "")

    snapshot.setdefault("startedAt", occurred_at)
    snapshot.setdefault("finishedAt", None)
    snapshot.setdefault("errorFingerprint", "")
    snapshot.setdefault("progressPercent", None)
    snapshot.setdefault("outcomeCategory", "running")
    snapshot.setdefault("analysisPolicy", "skip")
    snapshot.setdefault("analysisReason", "run_in_progress")
    snapshot.setdefault("completionReason", "")
    snapshot.setdefault("failureDomain", "none")
    snapshot.setdefault("initiator", "unknown")
    snapshot.setdefault("completedCount", None)
    snapshot.setdefault("missingCount", None)
    snapshot.setdefault("totalCount", None)
    snapshot.setdefault("businessStatus", "not_applicable")
    snapshot.setdefault("businessNote", "")
    snapshot.setdefault("businessReviewedBy", "")
    snapshot.setdefault("businessReviewedByName", "")
    snapshot.setdefault("businessReviewedAt", None)
    return snapshot


def max_datetime(left: object, right: datetime) -> datetime:
    if not isinstance(left, datetime):
        return right
    return max(left, right)


def canonical_hash(value: dict[str, Any]) -> str:
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()
