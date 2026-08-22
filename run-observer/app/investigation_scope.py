from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from .text_quality import clean_user_text


def incident_tool_metadata(
    snapshot: dict[str, Any],
    *,
    source_system: str,
    environment: str,
    fingerprint: str,
    mode: str,
) -> dict[str, Any]:
    center = _as_utc_datetime(snapshot.get("lastSeenAt")) or datetime.now(timezone.utc)
    failure_query = clean_user_text(
        snapshot.get("message") or snapshot.get("kind"), limit=256
    )
    return {
        "sourceSystem": source_system,
        "environment": environment,
        "fingerprint": fingerprint,
        "instanceId": snapshot.get("instanceId"),
        "tenantId": snapshot.get("tenantId"),
        "ownerUserId": snapshot.get("ownerUserId"),
        "component": snapshot.get("component"),
        "runId": snapshot.get("runId"),
        "attemptId": snapshot.get("attemptId"),
        "evidenceStartAt": (center - timedelta(minutes=10)).isoformat(),
        "evidenceEndAt": (center + timedelta(minutes=10)).isoformat(),
        "failureQuery": " ".join(failure_query.split()),
        "mode": mode,
    }


def _as_utc_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)
