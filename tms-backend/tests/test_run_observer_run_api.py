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
from utils.request_identity import DataScope, require_admin_data_scope  # noqa: E402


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
            get_run_by_key=AsyncMock(),
            update_business_follow_up_by_key=AsyncMock(),
            retry_analysis_by_key=AsyncMock(),
            ask_assistant_by_key=AsyncMock(),
        )
        self.bridge_patch = patch.object(run_observer_api, "bridge", self.bridge)
        self.bridge_patch.start()
        app = FastAPI()
        app.include_router(run_observer_api.router, prefix="/api")
        app.dependency_overrides[require_admin_data_scope] = lambda: TENANT_SCOPE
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


if __name__ == "__main__":
    unittest.main()
