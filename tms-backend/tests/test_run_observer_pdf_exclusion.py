from __future__ import annotations

import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api import run_observer_api  # noqa: E402
from utils.request_identity import DataScope  # noqa: E402


class RunObserverPdfExclusionTests(unittest.IsolatedAsyncioTestCase):
    async def test_pdf_artifact_is_ignored_before_content_is_loaded_or_forwarded(self) -> None:
        payload = run_observer_api.PortalRunEvent(
            runId="run-1",
            moduleId="shipping",
            attemptId="attempt-1",
            instanceId="tos-helper-local",
            sequence=1,
            type="run.artifact",
            occurredAt=datetime.now(timezone.utc),
            payload={"fileId": "17"},
        )
        scope = DataScope(
            tenant_id="tenant-a",
            user_id="user-a",
            username="User A",
            permissions=(),
            visibility="tenant",
        )
        record = {
            "id": 17,
            "run_id": "run-1",
            "original_filename": "failure-report.PDF",
            "content_type": "application/pdf",
            "object_key": "private/failure-report.pdf",
        }

        with (
            patch.object(run_observer_api, "_require_owned_run", return_value={"module_id": "shipping"}),
            patch.object(run_observer_api, "get_automation_run_file", return_value=record),
            patch.object(run_observer_api, "load_artifact_analysis_preview") as load_preview,
            patch.object(run_observer_api.bridge, "ingest_events") as ingest_events,
        ):
            result = await run_observer_api.write_portal_event(payload, scope)

        self.assertEqual(
            {"ok": True, "ignored": True, "reason": "pdf_not_used_for_bug_analysis"},
            result,
        )
        load_preview.assert_not_called()
        ingest_events.assert_not_called()

    async def test_optional_observer_event_is_disabled_without_503_noise(self) -> None:
        payload = run_observer_api.PortalRunEvent(
            runId="run-1",
            moduleId="shipping",
            instanceId="desktop-a",
            sequence=1,
            type="run.started",
            occurredAt=datetime.now(timezone.utc),
            payload={"message": "started"},
        )
        scope = DataScope(
            tenant_id="tenant-a",
            user_id="user-a",
            username="User A",
            permissions=(),
            visibility="tenant",
        )
        with (
            patch.object(run_observer_api, "_require_owned_run", return_value={"module_id": "shipping"}),
            patch.object(
                run_observer_api.bridge,
                "ingest_events",
                new=AsyncMock(side_effect=HTTPException(
                    status_code=503,
                    detail="运行监控服务尚未配置。",
                )),
            ),
        ):
            result = await run_observer_api.write_portal_event(payload, scope)

        self.assertEqual(
            {"ok": True, "enabled": False, "reason": "run_observer_not_configured"},
            result,
        )

    async def test_portal_device_hint_is_forwarded_inside_the_authenticated_owner_scope(self) -> None:
        payload = run_observer_api.PortalRunEvent(
            runId="run-1",
            moduleId="shipping",
            instanceId="tos-helper-local",
            deviceId="device-a",
            sequence=0,
            type="run.started",
            occurredAt=datetime.now(timezone.utc),
            payload={"message": "started"},
        )
        scope = DataScope(
            tenant_id="tenant-a",
            user_id="user-a",
            username="User A",
            permissions=(),
            visibility="tenant",
        )
        with (
            patch.object(run_observer_api, "_require_owned_run", return_value={"module_id": "shipping"}),
            patch.object(run_observer_api.bridge, "ingest_events", new=AsyncMock(return_value={"ok": True})) as ingest,
        ):
            result = await run_observer_api.write_portal_event(payload, scope)

        self.assertEqual({"ok": True}, result)
        event = ingest.await_args.args[0][0]
        self.assertEqual("tenant-a", event["scope"]["tenantId"])
        self.assertEqual("user-a", event["scope"]["ownerUserId"])
        self.assertEqual("device-a", event["scope"]["deviceId"])


if __name__ == "__main__":
    unittest.main()
