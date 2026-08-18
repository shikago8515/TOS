from __future__ import annotations

import asyncio
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api import run_observer_api  # noqa: E402
from modules.run_observer_bridge.client import RunObserverBridgeClient  # noqa: E402
from utils.request_identity import DataScope, require_admin_data_scope  # noqa: E402


CANONICAL_RUN_KEY = "a" * 64
TENANT_ID = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
FINGERPRINT = "b" * 64
GLOBAL_SCOPE = DataScope(
    tenant_id=TENANT_ID,
    user_id="9b37e26f-c98a-4f6e-850a-e2a21078306b",
    username="platform-admin",
    permissions=("iam.user.manage",),
    visibility="global",
)


class RunObserverAdminWireContractTests(unittest.TestCase):
    """Exercise the real TOS HTTP bridge against an Observer wire-level mock."""

    def setUp(self) -> None:
        self.environment = patch.dict(
            os.environ,
            {
                "RUN_OBSERVER_URL": "http://observer.internal:8090",
                "RUN_OBSERVER_INTERNAL_TOKEN": "internal-test-token",
                "RUN_OBSERVER_INCIDENT_ID_SECRET": "incident-id-test-secret",
            },
            clear=False,
        )
        self.environment.start()
        self.outbound: list[httpx.Request] = []
        self.bridge = RunObserverBridgeClient()
        self.bridge._client = httpx.AsyncClient(
            transport=httpx.MockTransport(self._observer_response)
        )
        self.bridge_patch = patch.object(run_observer_api, "bridge", self.bridge)
        self.bridge_patch.start()

        app = FastAPI()
        app.include_router(run_observer_api.router, prefix="/api")
        app.dependency_overrides[require_admin_data_scope] = lambda: GLOBAL_SCOPE
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.client.close()
        asyncio.run(self.bridge.close())
        self.bridge_patch.stop()
        self.environment.stop()

    def _run(self) -> dict[str, object]:
        return {
            "canonicalRunKey": CANONICAL_RUN_KEY,
            "scopeKind": "tenant",
            "scopeId": TENANT_ID,
            "sourceSystem": "tos",
            "environment": "desktop",
            "instanceId": "desktop-1",
            "runId": "run-42",
            "moduleId": "shipping",
            "tenantId": TENANT_ID,
            "status": "failed",
            "outcomeCategory": "business_incomplete",
        }

    def _observer_response(self, request: httpx.Request) -> httpx.Response:
        self.outbound.append(request)
        path = request.url.path
        if path == "/internal/v1/model-config":
            return httpx.Response(
                200,
                json={
                    "provider": "rules",
                    "endpoint": "",
                    "model": "",
                    "timeoutSeconds": 12,
                    "hasApiKey": False,
                    "keyHint": "",
                },
            )
        if path == "/internal/v1/model-config/deepseek-balance":
            return httpx.Response(
                200,
                json={"ok": True, "isAvailable": True, "balanceInfos": []},
            )
        if path == "/internal/v1/runs":
            return httpx.Response(200, json={"ok": True, "items": [self._run()], "total": 1})
        if path == f"/internal/v1/runs/by-key/{CANONICAL_RUN_KEY}":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "run": self._run(),
                    "events": [],
                    "diagnostics": [],
                    "analyses": [],
                    "agentTraces": [],
                },
            )
        if path == f"/internal/v1/runs/by-key/{CANONICAL_RUN_KEY}/business-follow-up":
            return httpx.Response(
                200,
                json={"ok": True, "run": {**self._run(), "businessStatus": "acknowledged"}},
            )
        if path.endswith("/analysis:retry"):
            return httpx.Response(200, json={"ok": True, "analysis": {"analysisId": "a-1"}})
        if path.endswith("/assistant:answer"):
            return httpx.Response(
                200,
                json={"ok": True, "answer": {"analysisId": "q-1", "answer": "selector changed"}},
            )
        if path == "/internal/v1/incidents":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "items": [{
                        "sourceSystem": "tos",
                        "environment": "desktop",
                        "scopeKind": "tenant",
                        "scopeId": TENANT_ID,
                        "tenantId": TENANT_ID,
                        "fingerprint": FINGERPRINT,
                        "component": "renderer",
                        "kind": "frontend.backend_5xx",
                        "severity": "error",
                        "status": "open",
                        "message": "request failed",
                        "occurrenceCount": 1,
                    }],
                    "total": 1,
                },
            )
        if path == "/internal/v1/source-investigations":
            return httpx.Response(200, json={"ok": True, "items": [], "total": 0})
        if path == "/internal/v1/daily/2026-08-13":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "summary": {
                        "schemaVersion": "2.0",
                        "date": "2026-08-13",
                        "metrics": {"total": 1},
                        "activity": {
                            "runs": {"total": 1, "hourly": [{"hour": 9, "total": 1}]},
                            "incidents": {"total": 1, "hourly": [{"hour": 9, "total": 1}]},
                        },
                    },
                },
            )
        return httpx.Response(404, json={"detail": "not found"})

    def test_admin_routes_preserve_canonical_scope_and_wire_paths(self) -> None:
        base = f"/api/admin/run-observer/runs/by-key/{CANONICAL_RUN_KEY}"
        responses = [
            self.client.get("/api/admin/run-observer/model-config"),
            self.client.post(
                "/api/admin/run-observer/model-config/deepseek-balance",
                json={"provider": "rules"},
            ),
            self.client.get("/api/admin/run-observer/runs?status=failed&outcomeCategory=business_incomplete&businessStatus=pending"),
            self.client.get(base),
            self.client.post(f"{base}/analysis-retry"),
            self.client.post(f"{base}/assistant", json={"question": "why?"}),
            self.client.post(f"{base}/business-follow-up", json={"status": "acknowledged", "note": "reviewed"}),
            self.client.get("/api/admin/run-observer/incidents?status=open"),
            self.client.get(
                "/api/admin/run-observer/source-investigations"
                f"?subjectKind=run&canonicalRunKey={CANONICAL_RUN_KEY}"
            ),
            self.client.get("/api/admin/run-observer/daily/2026-08-13"),
        ]

        self.assertTrue(all(response.status_code == 200 for response in responses))
        self.assertEqual(CANONICAL_RUN_KEY, responses[3].json()["run"]["canonicalRunKey"])
        self.assertEqual("selector changed", responses[5].json()["answer"]["answer"])
        self.assertEqual("acknowledged", responses[6].json()["run"]["businessStatus"])
        self.assertEqual("open", responses[7].json()["items"][0]["status"])
        self.assertEqual(1, responses[9].json()["summary"]["activity"]["incidents"]["total"])

        requests_by_path = {request.url.path: request for request in self.outbound}
        self.assertEqual("failed", requests_by_path["/internal/v1/runs"].url.params["status"])
        self.assertEqual("business_incomplete", requests_by_path["/internal/v1/runs"].url.params["outcomeCategory"])
        self.assertEqual("pending", requests_by_path["/internal/v1/runs"].url.params["businessStatus"])
        self.assertEqual("open", requests_by_path["/internal/v1/incidents"].url.params["status"])
        source_query = requests_by_path["/internal/v1/source-investigations"].url.params
        self.assertEqual(CANONICAL_RUN_KEY, source_query["canonicalRunKey"])
        self.assertEqual("tenant", source_query["scopeKind"])
        self.assertEqual(TENANT_ID, source_query["scopeId"])
        self.assertTrue(all(
            request.headers["authorization"] == "Bearer internal-test-token"
            for request in self.outbound
        ))


if __name__ == "__main__":
    unittest.main()
