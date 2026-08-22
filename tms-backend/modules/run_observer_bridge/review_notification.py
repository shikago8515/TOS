from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

import httpx


logger = logging.getLogger(__name__)


async def publish_source_review_ready(job: dict[str, Any]) -> bool:
    """Publish one idempotent personal notification; never fail Agent completion."""

    base_url = os.getenv("TOS_IDENTITY_INTERNAL_URL", "").strip().rstrip("/")
    secret = os.getenv("TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET", "").strip()
    reviewer_user_id = str(job.get("reviewerUserId") or "").strip()
    job_id = str(job.get("jobId") or "").strip()
    if not base_url or len(secret) < 32 or not reviewer_user_id or not job_id:
        return False
    result = job.get("result") if isinstance(job.get("result"), dict) else {}
    module = str(job.get("module") or "业务模块")[:128]
    summary = " ".join(str(result.get("summary") or "分析已完成").split())[:700]
    payload = {
        "recipientUserId": reviewer_user_id,
        "eventKey": f"run-observer-review:{job_id}",
        "sourceType": "RUN_OBSERVER",
        "sourceId": job_id[:128],
        "category": "TASK",
        "severity": "WARNING",
        "title": "业务故障分析待评审",
        "message": f"{module} 的故障分析已完成。{summary}",
        "actionPath": (
            f"/admin/run-monitor?view=analysis&jobId={quote(job_id, safe='')}"
        ),
        "occurredAt": datetime.now(timezone.utc).isoformat(),
    }
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(4.0, connect=2.0),
            limits=httpx.Limits(max_connections=10, max_keepalive_connections=5),
        ) as client:
            response = await client.post(
                f"{base_url}/api/v1/internal/notifications",
                headers={"X-TOS-Notification-Secret": secret},
                json=payload,
            )
            response.raise_for_status()
        return True
    except Exception as exc:
        logger.warning(
            "source review notification failed: job_id=%s error_type=%s",
            job_id,
            type(exc).__name__,
        )
        return False
