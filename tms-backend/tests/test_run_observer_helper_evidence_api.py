from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api import run_observer_api  # noqa: E402
from modules.run_observer_bridge.helper_evidence_bridge import HelperEvidenceBridge  # noqa: E402
from utils.request_identity import DataScope, require_portal_data_scope  # noqa: E402


TENANT_A = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
TENANT_B = "8d9a8530-2da6-4108-8a02-1fb8dcf7d94f"
USER_A = "9b37e26f-c98a-4f6e-850a-e2a21078306b"
USER_B = "4d115378-55d2-40a3-8b74-22103186017b"


def data_scope(tenant_id: str, user_id: str, username: str) -> DataScope:
    return DataScope(
        tenant_id=tenant_id,
        user_id=user_id,
        username=username,
        permissions=("tos.portal.use",),
        visibility="tenant",
    )


class RunObserverHelperEvidenceApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.observer = SimpleNamespace(
            source_system="tos",
            environment="desktop-test",
            register_helper=AsyncMock(return_value={"ok": True, "registered": True}),
            poll_evidence_requests=AsyncMock(return_value={"ok": True, "requests": []}),
            ingest_evidence_response=AsyncMock(return_value={"ok": True, "accepted": True}),
        )
        self.helper_bridge = HelperEvidenceBridge(self.observer)
        self.bridge_patch = patch.object(
            run_observer_api, "helper_evidence_bridge", self.helper_bridge
        )
        self.bridge_patch.start()
        self.current_scope = data_scope(TENANT_A, USER_A, "alice")
        app = FastAPI()
        app.include_router(run_observer_api.router, prefix="/api")
        app.dependency_overrides[require_portal_data_scope] = lambda: self.current_scope
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.client.close()
        self.bridge_patch.stop()

    @staticmethod
    def registration(instance_id: str = "desktop-a") -> dict[str, object]:
        return {
            "instanceId": instance_id,
            "helperVersion": "1.2.3",
            "capabilities": {"search": True, "maxBytesPerPage": 2 * 1024 * 1024},
            "logicalSources": [
                {
                    "sourceId": "electron.backend",
                    "kind": "text",
                    "component": "backend",
                    "label": "TOS desktop backend",
                    "capabilities": ["search", "time-range"],
                }
            ],
        }

    def test_observer_envelopes_use_only_configured_source_and_trusted_scope(self) -> None:
        registered = self.client.post(
            "/api/run-observer/helpers/register", json=self.registration()
        )
        self.assertEqual(registered.status_code, 200)
        registration = self.observer.register_helper.await_args.args[0]
        self.assertEqual(
            registration["source"],
            {"system": "tos", "instanceId": "desktop-a", "environment": "desktop-test"},
        )
        self.assertEqual(
            registration["scope"],
            {
                "tenantId": TENANT_A,
                "organizationId": "",
                "ownerUserId": USER_A,
                "ownerName": "alice",
            },
        )
        self.assertNotIn("localPath", registration["logicalSources"][0])

        self.observer.poll_evidence_requests.return_value = {
            "ok": True,
            "requests": [
                {
                    "requestId": "request-1",
                    "instanceId": "desktop-a",
                    "runId": "run-1",
                    "attemptId": "attempt-1",
                    "stepId": "step-1",
                    "component": "backend",
                    "timeRange": {"start": "", "end": ""},
                    "cursor": "",
                    "direction": "both",
                    "maxLines": 500,
                    "maxBytes": 262144,
                    "query": "timeout",
                }
            ],
        }
        polled = self.client.get(
            "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=25"
        )
        self.assertEqual(polled.status_code, 200)
        query = self.observer.poll_evidence_requests.await_args.args[0]
        self.assertEqual(
            query,
            {
                "sourceSystem": "tos",
                "environment": "desktop-test",
                "instanceId": "desktop-a",
                "tenantId": TENANT_A,
                "ownerUserId": USER_A,
                "waitSeconds": 25.0,
            },
        )

        response_body = {
            "requestId": "request-1",
            "status": "fulfilled",
            "reason": "",
            "nextCursor": "",
            "previousCursor": "",
            "hasMore": False,
            "returnedBytes": 64,
            "evidence": {
                "source": self.registration()["logicalSources"][0],
                "lines": [
                    {
                        "lineNumber": 1,
                        "level": "error",
                        "message": "upstream timeout",
                        "sourceId": "electron.backend",
                    }
                ],
                "refs": [],
                "sourceTruncated": False,
            },
        }
        responded = self.client.post(
            "/api/run-observer/evidence-responses", json=response_body
        )
        self.assertEqual(responded.status_code, 200)
        envelope = self.observer.ingest_evidence_response.await_args.args[0]
        self.assertEqual(envelope["source"]["instanceId"], "desktop-a")
        self.assertEqual(envelope["scope"]["tenantId"], TENANT_A)
        self.assertEqual(envelope["scope"]["ownerUserId"], USER_A)
        self.assertEqual(envelope["response"]["requestId"], "request-1")

    def test_optional_observer_registration_is_disabled_without_503_noise(self) -> None:
        self.observer.register_helper.side_effect = HTTPException(
            status_code=503,
            detail="运行监控服务尚未配置。",
        )

        response = self.client.post(
            "/api/run-observer/helpers/register", json=self.registration()
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "ok": True,
                "enabled": False,
                "reason": "run_observer_not_configured",
            },
        )

    def test_other_scope_cannot_poll_or_respond_for_registered_instance(self) -> None:
        self.assertEqual(
            self.client.post(
                "/api/run-observer/helpers/register", json=self.registration()
            ).status_code,
            200,
        )
        self.current_scope = data_scope(TENANT_B, USER_B, "bob")

        polled = self.client.get(
            "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=0"
        )
        responded = self.client.post(
            "/api/run-observer/evidence-responses",
            json={"requestId": "request-1", "status": "denied", "reason": "no access"},
        )

        self.assertEqual(polled.status_code, 409)
        self.assertEqual(responded.status_code, 409)
        self.observer.poll_evidence_requests.assert_not_awaited()
        self.observer.ingest_evidence_response.assert_not_awaited()

    def test_shared_browser_instance_can_be_rebound_after_account_switch(self) -> None:
        self.assertEqual(
            self.client.post(
                "/api/run-observer/helpers/register", json=self.registration()
            ).status_code,
            200,
        )
        self.observer.poll_evidence_requests.return_value = {
            "ok": True,
            "requests": [
                {
                    "requestId": "request-before-account-switch",
                    "instanceId": "desktop-a",
                    "component": "backend",
                }
            ],
        }
        self.assertEqual(
            self.client.get(
                "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=0"
            ).status_code,
            200,
        )

        self.current_scope = data_scope(TENANT_B, USER_B, "bob")
        rebound = self.client.post(
            "/api/run-observer/helpers/register", json=self.registration()
        )
        self.assertEqual(rebound.status_code, 200)
        self.assertEqual(
            self.observer.register_helper.await_args.args[0]["scope"]["ownerUserId"],
            USER_B,
        )

        stale_response = self.client.post(
            "/api/run-observer/evidence-responses",
            json={
                "requestId": "request-before-account-switch",
                "status": "denied",
                "reason": "stale account response",
            },
        )
        self.assertEqual(stale_response.status_code, 409)
        self.observer.poll_evidence_requests.return_value = {"ok": True, "requests": []}
        self.assertEqual(
            self.client.get(
                "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=0"
            ).status_code,
            200,
        )

        self.current_scope = data_scope(TENANT_A, USER_A, "alice")
        old_owner_poll = self.client.get(
            "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=0"
        )
        self.assertEqual(old_owner_poll.status_code, 409)
        self.observer.ingest_evidence_response.assert_not_awaited()

    def test_identity_path_sql_url_and_unknown_fields_are_rejected(self) -> None:
        for field, value in (
            ("localPath", "C:/private/backend.log"),
            ("sql", "select * from users"),
            ("url", "http://127.0.0.1/private"),
        ):
            body = self.registration()
            body["logicalSources"][0][field] = value  # type: ignore[index]
            response = self.client.post(
                "/api/run-observer/helpers/register", json=body
            )
            self.assertEqual(response.status_code, 422, field)

        forged = self.registration()
        forged["source"] = {"system": "other", "instanceId": "victim"}
        forged["scope"] = {"tenantId": TENANT_B, "ownerUserId": USER_B}
        response = self.client.post("/api/run-observer/helpers/register", json=forged)
        self.assertEqual(response.status_code, 422)
        self.observer.register_helper.assert_not_awaited()

    def test_response_lines_reject_path_and_unknown_fields(self) -> None:
        self.client.post("/api/run-observer/helpers/register", json=self.registration())
        self.observer.poll_evidence_requests.return_value = {
            "ok": True,
            "requests": [
                {
                    "requestId": "request-2",
                    "instanceId": "desktop-a",
                    "component": "backend",
                }
            ],
        }
        self.client.get(
            "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=0"
        )
        response = self.client.post(
            "/api/run-observer/evidence-responses",
            json={
                "requestId": "request-2",
                "status": "fulfilled",
                "returnedBytes": 1,
                "evidence": {
                    "source": self.registration()["logicalSources"][0],
                    "lines": [
                        {
                            "lineNumber": 1,
                            "level": "info",
                            "message": "safe",
                            "sourceId": "electron.backend",
                            "localPath": "C:/private/backend.log",
                        }
                    ],
                    "refs": [],
                },
            },
        )
        self.assertEqual(response.status_code, 422)
        self.observer.ingest_evidence_response.assert_not_awaited()

    def test_evidence_page_larger_than_two_mib_is_rejected(self) -> None:
        oversized_lines = [
            {
                "lineNumber": index + 1,
                "level": "info",
                "message": "x" * 16_384,
                "sourceId": "electron.backend",
            }
            for index in range(130)
        ]
        response = self.client.post(
            "/api/run-observer/evidence-responses",
            json={
                "requestId": "request-large",
                "status": "fulfilled",
                "returnedBytes": 2 * 1024 * 1024,
                "evidence": {
                    "source": self.registration()["logicalSources"][0],
                    "lines": oversized_lines,
                    "refs": [],
                },
            },
        )

        self.assertEqual(response.status_code, 422)
        self.observer.ingest_evidence_response.assert_not_awaited()

    def test_diagnostic_bundle_replaces_client_scope_with_authenticated_scope(self) -> None:
        observer_bridge = SimpleNamespace(
            source_system="tos",
            environment="desktop-test",
            ingest_diagnostic_bundle=AsyncMock(return_value={"ok": True}),
        )
        forged_scope = {
            "tenantId": TENANT_B,
            "organizationId": "forged-org",
            "ownerUserId": USER_B,
            "ownerName": "bob",
        }
        bundle = {
            "schemaVersion": "1.0",
            "bundleId": "bundle-scope-boundary",
            "source": {
                "system": "forged-system",
                "instanceId": "desktop-a",
                "environment": "forged-environment",
                "version": "1.2.3",
            },
            "run": {
                "runId": "run-1",
                "moduleId": "forged-module",
                "attemptId": "attempt-1",
                "trigger": "manual",
            },
            "scope": forged_scope,
            "capturedAt": "2026-08-13T00:00:00Z",
            "trigger": "failed",
            "steps": [],
            "logs": [],
            "artifacts": [],
            "error": {},
            "context": {},
            "truncated": False,
        }

        with (
            patch.object(run_observer_api, "bridge", observer_bridge),
            patch.object(
                run_observer_api,
                "_require_owned_run",
                return_value={"run_id": "run-1", "module_id": "shipping"},
            ),
        ):
            response = self.client.post(
                "/api/run-observer/diagnostic-bundles", json=bundle
            )

        self.assertEqual(response.status_code, 200)
        forwarded = observer_bridge.ingest_diagnostic_bundle.await_args.args[0]
        self.assertEqual(
            forwarded["scope"],
            {
                "tenantId": TENANT_A,
                "organizationId": "",
                "ownerUserId": USER_A,
                "ownerName": "alice",
            },
        )
        self.assertEqual(
            forwarded["source"],
            {
                "system": "tos",
                "instanceId": "desktop-a",
                "environment": "desktop-test",
                "version": "1.2.3",
            },
        )
        self.assertEqual(forwarded["run"]["moduleId"], "shipping")
        self.assertNotEqual(forwarded["scope"], forged_scope)


if __name__ == "__main__":
    unittest.main()
