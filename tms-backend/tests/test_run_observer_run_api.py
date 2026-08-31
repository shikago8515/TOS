from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api import run_observer_api  # noqa: E402
from utils.request_identity import (  # noqa: E402
    DataScope,
    require_admin_data_scope,
    require_run_evidence_data_scope,
    require_run_monitor_data_scope,
)


TENANT_ID = "tenant-a"
OTHER_TENANT_ID = "tenant-b"
CANONICAL_RUN_KEY = "a" * 64
TENANT_SCOPE = DataScope(
    tenant_id=TENANT_ID,
    user_id="admin-a",
    username="admin-a",
    permissions=("iam.user.manage",),
    visibility="tenant",
)


def detail(tenant_id: str = TENANT_ID, canonical_run_key: str = CANONICAL_RUN_KEY) -> dict[str, object]:
    return {
        "ok": True,
        "run": {
            "canonicalRunKey": canonical_run_key,
            "scopeKind": "tenant",
            "scopeId": tenant_id,
            "tenantId": tenant_id,
            "sourceSystem": "tos",
            "environment": "desktop",
            "runId": "shared-run-id",
        },
        "events": [],
        "diagnostics": [],
        "analyses": [],
        "agentTraces": [],
    }


class RunObserverRunApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.bridge = SimpleNamespace(
            list_runs=AsyncMock(return_value={"ok": True, "items": [], "total": 0}),
            get_run_by_key=AsyncMock(),
            update_business_follow_up_by_key=AsyncMock(),
            retry_analysis_by_key=AsyncMock(),
            ask_assistant_by_key=AsyncMock(),
            answer_global_monitor=AsyncMock(
                return_value={
                    "ok": True,
                    "answer": {"text": "Jane 最近没有错误", "requiresDisambiguation": False},
                }
            ),
            request_global_monitor_evidence=AsyncMock(
                return_value={"ok": True, "requestId": "evidence-1", "status": "queued"}
            ),
        )
        self.bridge_patch = patch.object(run_observer_api, "bridge", self.bridge)
        self.bridge_patch.start()
        app = FastAPI()
        app.include_router(run_observer_api.router, prefix="/api")
        app.dependency_overrides[require_admin_data_scope] = lambda: TENANT_SCOPE
        app.dependency_overrides[require_run_monitor_data_scope] = lambda: TENANT_SCOPE
        app.dependency_overrides[require_run_evidence_data_scope] = lambda: TENANT_SCOPE
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.client.close()
        self.bridge_patch.stop()

    def test_by_key_detail_retry_and_assistant_use_exact_identity(self) -> None:
        self.bridge.get_run_by_key.return_value = detail()
        self.bridge.retry_analysis_by_key.return_value = {
            "ok": True, "analysis": {"analysisId": "analysis-1"}
        }
        self.bridge.ask_assistant_by_key.return_value = {
            "ok": True, "answer": {"answer": "done"}
        }

        base = f"/api/admin/run-observer/runs/by-key/{CANONICAL_RUN_KEY}"
        detail_response = self.client.get(base)
        retry_response = self.client.post(f"{base}/analysis-retry")
        answer_response = self.client.post(f"{base}/assistant", json={"question": " why? "})

        self.assertEqual(200, detail_response.status_code)
        self.assertEqual(CANONICAL_RUN_KEY, detail_response.json()["run"]["canonicalRunKey"])
        self.assertEqual(200, retry_response.status_code)
        self.assertEqual(200, answer_response.status_code)
        self.bridge.retry_analysis_by_key.assert_awaited_once_with(CANONICAL_RUN_KEY)
        self.bridge.ask_assistant_by_key.assert_awaited_once_with(CANONICAL_RUN_KEY, "why?")

    def test_by_key_mutations_reject_cross_tenant_or_mismatched_identity(self) -> None:
        base = f"/api/admin/run-observer/runs/by-key/{CANONICAL_RUN_KEY}"
        self.bridge.get_run_by_key.return_value = detail(OTHER_TENANT_ID)
        cross_tenant = self.client.post(f"{base}/analysis-retry")
        self.assertEqual(404, cross_tenant.status_code)

        self.bridge.get_run_by_key.return_value = detail(TENANT_ID, "b" * 64)
        mismatched = self.client.post(f"{base}/assistant", json={"question": "why?"})
        self.assertEqual(404, mismatched.status_code)
        self.bridge.retry_analysis_by_key.assert_not_awaited()
        self.bridge.ask_assistant_by_key.assert_not_awaited()

    def test_invalid_canonical_key_is_rejected_before_bridge_access(self) -> None:
        response = self.client.get("/api/admin/run-observer/runs/by-key/not-a-key")
        self.assertEqual(422, response.status_code)
        self.bridge.get_run_by_key.assert_not_awaited()

    def test_business_follow_up_uses_admin_identity_without_assignment(self) -> None:
        payload = detail()
        payload["run"]["outcomeCategory"] = "business_incomplete"
        self.bridge.get_run_by_key.return_value = payload
        self.bridge.update_business_follow_up_by_key.return_value = {
            "ok": True,
            "run": {**payload["run"], "businessStatus": "acknowledged"},
        }
        response = self.client.post(
            f"/api/admin/run-observer/runs/by-key/{CANONICAL_RUN_KEY}/business-follow-up",
            json={"status": "acknowledged", "note": "已了解"},
        )
        self.assertEqual(200, response.status_code, response.text)
        self.bridge.update_business_follow_up_by_key.assert_awaited_once_with(
            CANONICAL_RUN_KEY,
            {
                "status": "acknowledged",
                "actorId": "admin-a",
                "actorName": "admin-a",
                "note": "已了解",
            },
        )
        forwarded = self.bridge.update_business_follow_up_by_key.await_args.args[1]
        self.assertNotIn("assignee", forwarded)

    def test_global_assistant_uses_trusted_tenant_and_requester(self) -> None:
        response = self.client.post(
            "/api/admin/run-observer/assistant",
            json={
                "question": " Jane 最近七天有什么错误 ",
                "userId": "user-jane",
                "deviceId": "device-jane",
                "workspaceId": "workspace-jane",
                "dateFrom": "2026-08-20T00:00:00+08:00",
                "dateTo": "2026-08-27T00:00:00+08:00",
            },
        )

        self.assertEqual(200, response.status_code, response.text)
        forwarded = self.bridge.answer_global_monitor.await_args.args[0]
        self.assertEqual(TENANT_ID, forwarded["tenantId"])
        self.assertEqual("admin-a", forwarded["requesterUserId"])
        self.assertEqual("Jane 最近七天有什么错误", forwarded["question"])
        self.assertEqual("2026-08-19T16:00:00+00:00", forwarded["dateFrom"])
        self.assertEqual("2026-08-26T16:00:00+00:00", forwarded["dateTo"])

    def test_global_evidence_request_has_separate_permission_boundary(self) -> None:
        response = self.client.post(
            "/api/admin/run-observer/evidence-requests",
            json={
                "canonicalRunKey": CANONICAL_RUN_KEY,
                "userId": "user-jane",
                "purpose": "核查超时报错",
                "component": "backend",
                "query": "timeout",
                "maxLines": 100,
                "maxBytes": 65536,
            },
        )

        self.assertEqual(200, response.status_code, response.text)
        forwarded = self.bridge.request_global_monitor_evidence.await_args.args[0]
        self.assertEqual(TENANT_ID, forwarded["tenantId"])
        self.assertEqual("admin-a", forwarded["requesterUserId"])
        self.assertEqual(CANONICAL_RUN_KEY, forwarded["canonicalRunKey"])
        self.assertEqual(100, forwarded["maxLines"])

    def test_run_list_forwards_user_device_workspace_and_environment_filters(self) -> None:
        response = self.client.get(
            "/api/admin/run-observer/runs"
            "?environment=desktop&ownerUserId=user-jane&ownerName=Jane"
            "&instanceId=instance-a&deviceId=device-a&workspaceId=workspace-a"
        )

        self.assertEqual(200, response.status_code, response.text)
        query = self.bridge.list_runs.await_args.args[0]
        self.assertEqual("desktop", query["environment"])
        self.assertEqual("user-jane", query["ownerUserId"])
        self.assertEqual("Jane", query["ownerName"])
        self.assertEqual("instance-a", query["instanceId"])
        self.assertEqual("device-a", query["deviceId"])
        self.assertEqual("workspace-a", query["workspaceId"])
        self.assertEqual(TENANT_ID, query["tenantId"])


if __name__ == "__main__":
    unittest.main()
