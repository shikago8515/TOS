from __future__ import annotations

import hashlib
import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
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
from modules.run_observer_bridge.helper_token_identity import (  # noqa: E402
    HELPER_EVIDENCE_SUBMIT_SCOPE,
    HELPER_POLL_SCOPE,
    HelperIdentity,
    require_helper_identity,
)
from utils.request_identity import DataScope, require_portal_data_scope  # noqa: E402


TENANT_A = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
TENANT_B = "8d9a8530-2da6-4108-8a02-1fb8dcf7d94f"
USER_A = "9b37e26f-c98a-4f6e-850a-e2a21078306b"
USER_B = "4d115378-55d2-40a3-8b74-22103186017b"
BINDING_A = "1f350278-ed47-4c64-849c-24a476e388cb"
BINDING_B = "3de74d3e-5b70-4dd0-bbc8-e30eb8e0389d"
DEVICE_A = "91743e68-1072-45fd-8734-e0942687bbcd"
DEVICE_B = "73374e95-41d6-4d8e-9b0b-b6f11b25c023"
DYNAMIC_LOG_SOURCE = "automation.shipping-automation-demo-local-cache.err"


def data_scope(tenant_id: str, user_id: str, username: str) -> DataScope:
    return DataScope(
        tenant_id=tenant_id,
        user_id=user_id,
        username=username,
        permissions=("tos.portal.use",),
        visibility="tenant",
    )


def helper_identity(
    tenant_id: str,
    user_id: str,
    username: str,
    binding_id: str,
    device_id: str,
    scopes: tuple[str, ...] = (HELPER_POLL_SCOPE, HELPER_EVIDENCE_SUBMIT_SCOPE),
) -> HelperIdentity:
    return HelperIdentity(
        tenant_id=tenant_id,
        user_id=user_id,
        username=username,
        binding_id=binding_id,
        device_id=device_id,
        scopes=scopes,
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=10),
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
        self.current_helper_identity = helper_identity(
            TENANT_A, USER_A, "alice", BINDING_A, DEVICE_A
        )
        app = FastAPI()
        app.include_router(run_observer_api.router, prefix="/api")
        app.dependency_overrides[require_portal_data_scope] = lambda: self.current_scope
        app.dependency_overrides[require_helper_identity] = (
            lambda: self.current_helper_identity
        )
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.client.close()
        self.bridge_patch.stop()

    def registration(self, instance_id: str = "desktop-a") -> dict[str, object]:
        return {
            "instanceId": instance_id,
            "bindingId": self.current_helper_identity.binding_id,
            "deviceId": self.current_helper_identity.device_id,
            "helperVersion": "1.2.3",
            "capabilities": {"search": True, "maxBytesPerPage": 2 * 1024 * 1024},
            "logicalSources": [
                {
                    "sourceId": "electron.backend",
                    "kind": "text",
                    "component": "backend",
                    "label": "TOS desktop backend",
                    "capabilities": ["search", "time-range"],
                },
                {
                    "sourceId": "helper.runtime",
                    "kind": "text",
                    "component": "helper-runtime",
                    "label": "Current helper binding runtime",
                    "capabilities": ["search", "timeRange"],
                },
                {
                    "sourceId": DYNAMIC_LOG_SOURCE,
                    "kind": "text",
                    "component": DYNAMIC_LOG_SOURCE.removeprefix("automation."),
                    "label": "Shipping local cache stderr",
                    "capabilities": [
                        "search",
                        "time-range",
                        "full-log-attachment",
                    ],
                },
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
            {
                "system": "tos",
                "instanceId": "desktop-a",
                "environment": "desktop-test",
                "deviceId": DEVICE_A,
            },
        )
        self.assertEqual(
            registration["scope"],
            {
                "tenantId": TENANT_A,
                "organizationId": "",
                "ownerUserId": USER_A,
                "ownerName": "alice",
                "workspaceId": "",
            },
        )
        self.assertNotIn("localPath", registration["logicalSources"][0])
        session = registration["bindingSession"]
        self.assertEqual("trusted-device-binding-v1", session["scopeMarker"])
        self.assertEqual(
            hashlib.sha256(
                f"tos-helper-binding-session-v1:{BINDING_A}".encode("utf-8")
            ).hexdigest(),
            session["sessionId"],
        )
        self.assertNotEqual(BINDING_A, session["sessionId"])
        self.assertIsNotNone(datetime.fromisoformat(session["startedAt"]).tzinfo)

        self.observer.poll_evidence_requests.return_value = {
            "ok": True,
            "requests": [
                {
                    "requestId": "request-1",
                    "leaseId": "lease-1",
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
                    "levels": ["error"],
                }
            ],
        }
        polled = self.client.get(
            "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=25"
        )
        self.assertEqual(polled.status_code, 200)
        self.assertEqual(polled.json()["requests"][0]["levels"], ["error"])
        query = self.observer.poll_evidence_requests.await_args.args[0]
        self.assertEqual(
            query,
            {
                "sourceSystem": "tos",
                "environment": "desktop-test",
                "instanceId": "desktop-a",
                "deviceId": DEVICE_A,
                "tenantId": TENANT_A,
                "ownerUserId": USER_A,
                "workspaceId": "",
                "waitSeconds": 25.0,
            },
        )

        response_body = {
            "requestId": "request-1",
            "leaseId": "lease-1",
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
                "sourceAvailability": {
                    "available": True,
                    "fileExists": True,
                    "emptyReason": "",
                    "lastModifiedAt": "2026-08-30T08:00:00Z",
                },
            },
        }
        responded = self.client.post(
            "/api/run-observer/evidence-responses?instanceId=desktop-a", json=response_body
        )
        self.assertEqual(responded.status_code, 200)
        envelope = self.observer.ingest_evidence_response.await_args.args[0]
        self.assertEqual(envelope["source"]["instanceId"], "desktop-a")
        self.assertEqual(envelope["source"]["deviceId"], DEVICE_A)
        self.assertEqual(envelope["scope"]["tenantId"], TENANT_A)
        self.assertEqual(envelope["scope"]["ownerUserId"], USER_A)
        self.assertEqual(envelope["response"]["leaseId"], "lease-1")
        self.assertEqual(envelope["response"]["requestId"], "request-1")
        self.assertTrue(
            envelope["response"]["evidence"]["sourceAvailability"]["fileExists"]
        )

    def test_poll_forwards_bounded_dynamic_automation_attachment_requests(self) -> None:
        request = {
            "requestId": "request-log-file",
            "leaseId": "lease-log-file",
            "instanceId": "desktop-a",
            "component": DYNAMIC_LOG_SOURCE,
            "maxLines": 500,
            "maxBytes": 131_072,
            "attachment": {"format": "text", "maxBytes": 20 * 1024 * 1024},
        }
        self.observer.poll_evidence_requests.return_value = {
            "ok": True,
            "requests": [request],
        }

        response = self.client.get(
            "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=0"
        )

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual(
            {"format": "text", "maxBytes": 20 * 1024 * 1024},
            response.json()["requests"][0]["attachment"],
        )

        invalid_requests = [
            {**request, "attachment": {"format": "binary", "maxBytes": 4096}},
            {
                **request,
                "attachment": {"format": "text", "maxBytes": 20 * 1024 * 1024 + 1},
            },
            {**request, "component": "backend"},
            {**request, "component": "automation../private"},
            {**request, "path": "C:/private/runtime.log"},
        ]
        for invalid_request in invalid_requests:
            with self.subTest(request=invalid_request):
                self.observer.poll_evidence_requests.return_value = {
                    "ok": True,
                    "requests": [invalid_request],
                }
                rejected = self.client.get(
                    "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=0"
                )
                self.assertEqual(503, rejected.status_code)

    def test_complete_redacted_log_attachment_is_forwarded_with_twenty_mib_contract(self) -> None:
        content = "launcher started [redacted]\ntask failed [redacted]\n"
        excerpt = "task failed [redacted]"
        source = {
            "sourceId": DYNAMIC_LOG_SOURCE,
            "kind": "text",
            "component": DYNAMIC_LOG_SOURCE.removeprefix("automation."),
            "label": "Shipping local cache stderr",
            "capabilities": ["read", "full-log-attachment"],
        }
        body = {
            "requestId": "request-log-file",
            "leaseId": "lease-log-file",
            "status": "fulfilled",
            "reason": "",
            "nextCursor": "",
            "previousCursor": "",
            "hasMore": False,
            "returnedBytes": len(content.encode("utf-8")) + len(excerpt.encode("utf-8")),
            "evidence": {
                "source": source,
                "lines": [
                    {
                        "lineNumber": 2,
                        "level": "error",
                        "message": excerpt,
                        "sourceId": DYNAMIC_LOG_SOURCE,
                    }
                ],
                "refs": [],
                "sourceTruncated": False,
                "sourceAvailability": {
                    "available": True,
                    "fileExists": True,
                    "emptyReason": "",
                    "lastModifiedAt": "2026-08-30T08:00:00+00:00",
                },
                "attachment": {
                    "filename": "shipping-automation-demo-local-cache.err.log",
                    "content": content,
                    "contentType": "text/plain; charset=utf-8",
                    "lineCount": 2,
                    "sizeBytes": len(content.encode("utf-8")),
                    "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
                    "truncated": False,
                    "redacted": True,
                },
            },
        }

        response = self.client.post(
            "/api/run-observer/evidence-responses?instanceId=desktop-a",
            json=body,
        )

        self.assertEqual(200, response.status_code, response.text)
        attachment = self.observer.ingest_evidence_response.await_args.args[0][
            "response"
        ]["evidence"]["attachment"]
        self.assertEqual(content, attachment["content"])
        self.assertEqual(len(content.encode("utf-8")), attachment["sizeBytes"])
        self.assertTrue(attachment["redacted"])
        self.assertFalse(attachment["truncated"])
        evidence = self.observer.ingest_evidence_response.await_args.args[0]["response"][
            "evidence"
        ]
        self.assertEqual(excerpt, evidence["lines"][0]["message"])

    def test_log_attachment_preserves_truncated_flag(self) -> None:
        content = "latest redacted tail\n"
        body = {
            "requestId": "request-log-file-truncated",
            "leaseId": "lease-log-file-truncated",
            "status": "fulfilled",
            "returnedBytes": len(content.encode("utf-8")),
            "evidence": {
                "source": {
                    "sourceId": DYNAMIC_LOG_SOURCE,
                    "kind": "text",
                    "component": DYNAMIC_LOG_SOURCE.removeprefix("automation."),
                    "label": "Shipping local cache stderr",
                    "capabilities": ["read", "full-log-attachment"],
                },
                "lines": [],
                "refs": [],
                "sourceTruncated": False,
                "attachment": {
                    "filename": "shipping-automation-demo-local-cache.err.log",
                    "content": content,
                    "contentType": "text/plain; charset=utf-8",
                    "lineCount": 1,
                    "sizeBytes": len(content.encode("utf-8")),
                    "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
                    "truncated": True,
                    "redacted": True,
                },
            },
        }

        response = self.client.post(
            "/api/run-observer/evidence-responses?instanceId=desktop-a",
            json=body,
        )

        self.assertEqual(200, response.status_code, response.text)
        attachment = self.observer.ingest_evidence_response.await_args.args[0][
            "response"
        ]["evidence"]["attachment"]
        self.assertTrue(attachment["truncated"])

    def test_log_attachment_rejects_untrusted_source_integrity_and_oversized_claim(self) -> None:
        content = "safe [redacted]\n"
        base = {
            "requestId": "request-log-file",
            "leaseId": "lease-log-file",
            "status": "fulfilled",
            "returnedBytes": len(content),
            "evidence": {
                "source": {
                    "sourceId": DYNAMIC_LOG_SOURCE,
                    "kind": "text",
                    "component": DYNAMIC_LOG_SOURCE.removeprefix("automation."),
                    "label": "Shipping local cache stderr",
                    "capabilities": ["read", "full-log-attachment"],
                },
                "lines": [],
                "refs": [],
                "sourceTruncated": False,
                "attachment": {
                    "filename": "shipping-automation-demo-local-cache.err.log",
                    "content": content,
                    "contentType": "text/plain; charset=utf-8",
                    "lineCount": 1,
                    "sizeBytes": len(content),
                    "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest(),
                    "truncated": False,
                    "redacted": True,
                },
            },
        }
        invalid_bodies = []
        untrusted = json.loads(json.dumps(base))
        untrusted["evidence"]["source"]["sourceId"] = "electron.private-module"
        invalid_bodies.append(untrusted)
        missing_capability = json.loads(json.dumps(base))
        missing_capability["evidence"]["source"]["capabilities"] = ["read"]
        invalid_bodies.append(missing_capability)
        bad_digest = json.loads(json.dumps(base))
        bad_digest["evidence"]["attachment"]["sha256"] = "0" * 64
        invalid_bodies.append(bad_digest)
        oversized_claim = json.loads(json.dumps(base))
        oversized_claim["returnedBytes"] = 22 * 1024 * 1024 + 1
        oversized_claim["evidence"]["attachment"]["sizeBytes"] = 20 * 1024 * 1024 + 1
        invalid_bodies.append(oversized_claim)
        string_truncated = json.loads(json.dumps(base))
        string_truncated["evidence"]["attachment"]["truncated"] = "true"
        invalid_bodies.append(string_truncated)
        mismatched_line_count = json.loads(json.dumps(base))
        mismatched_line_count["evidence"]["attachment"]["lineCount"] = 2
        invalid_bodies.append(mismatched_line_count)

        for invalid_body in invalid_bodies:
            with self.subTest(source=invalid_body["evidence"]["source"]["sourceId"]):
                response = self.client.post(
                    "/api/run-observer/evidence-responses?instanceId=desktop-a",
                    json=invalid_body,
                )
                self.assertEqual(422, response.status_code)
        self.observer.ingest_evidence_response.assert_not_awaited()

    def test_zero_byte_dynamic_log_attachment_is_forwarded_and_downloadable(self) -> None:
        body = {
            "requestId": "request-empty-log-file",
            "leaseId": "lease-empty-log-file",
            "status": "fulfilled",
            "returnedBytes": 0,
            "evidence": {
                "source": self.registration()["logicalSources"][2],
                "lines": [],
                "refs": [],
                "sourceTruncated": False,
                "sourceAvailability": {
                    "available": True,
                    "fileExists": True,
                    "emptyReason": "",
                    "lastModifiedAt": "2026-08-30T08:00:00Z",
                },
                "attachment": {
                    "filename": "shipping-automation-demo-local-cache.err.log",
                    "content": "",
                    "contentType": "text/plain; charset=utf-8",
                    "lineCount": 0,
                    "sizeBytes": 0,
                    "sha256": hashlib.sha256(b"").hexdigest(),
                    "truncated": False,
                    "redacted": True,
                },
            },
        }

        response = self.client.post(
            "/api/run-observer/evidence-responses?instanceId=desktop-a",
            json=body,
        )

        self.assertEqual(200, response.status_code, response.text)
        forwarded = self.observer.ingest_evidence_response.await_args.args[0][
            "response"
        ]
        self.assertEqual(0, forwarded["returnedBytes"])
        self.assertEqual("", forwarded["evidence"]["attachment"]["content"])
        self.assertEqual(0, forwarded["evidence"]["attachment"]["sizeBytes"])

    def test_registration_rejects_full_attachment_capability_on_non_automation_source(self) -> None:
        payload = self.registration()
        payload["logicalSources"][0]["capabilities"].append(  # type: ignore[index,union-attr]
            "full-log-attachment"
        )

        response = self.client.post(
            "/api/run-observer/helpers/register", json=payload
        )

        self.assertEqual(422, response.status_code, response.text)
        self.observer.register_helper.assert_not_awaited()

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

    def test_registration_rejects_claims_from_another_device(self) -> None:
        forged = self.registration()
        forged["bindingId"] = BINDING_B
        forged["deviceId"] = DEVICE_B

        response = self.client.post(
            "/api/run-observer/helpers/register", json=forged
        )

        self.assertEqual(response.status_code, 403)
        self.observer.register_helper.assert_not_awaited()

    def test_helper_token_scopes_are_independent(self) -> None:
        self.current_helper_identity = helper_identity(
            TENANT_A,
            USER_A,
            "alice",
            BINDING_A,
            DEVICE_A,
            scopes=(HELPER_POLL_SCOPE,),
        )

        response = self.client.post(
            "/api/run-observer/evidence-responses?instanceId=desktop-a",
            json={
                "requestId": "request-1",
                "leaseId": "lease-1",
                "status": "denied",
                "reason": "not available",
            },
        )
        self.assertEqual(response.status_code, 403)
        self.observer.ingest_evidence_response.assert_not_awaited()

    def test_browser_or_helper_payload_cannot_override_server_binding_session(self) -> None:
        payload = self.registration()
        payload["bindingSession"] = {
            "scopeMarker": "trusted-device-binding-v1",
            "sessionId": "0" * 64,
            "startedAt": "2020-01-01T00:00:00Z",
        }
        response = self.client.post(
            "/api/run-observer/helpers/register", json=payload
        )
        self.assertEqual(422, response.status_code)
        self.observer.register_helper.assert_not_awaited()

    def test_response_survives_fastapi_bridge_restart_and_uses_token_scope(self) -> None:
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
                    "leaseId": "lease-before-restart",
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
        # FastAPI 重启后没有本地 pending map；Observer 的持久租约仍是事实源。
        with patch.object(
            run_observer_api,
            "helper_evidence_bridge",
            HelperEvidenceBridge(self.observer),
        ):
            response = self.client.post(
                "/api/run-observer/evidence-responses?instanceId=desktop-a",
                json={
                    "requestId": "request-before-account-switch",
                    "leaseId": "lease-before-restart",
                    "status": "denied",
                    "reason": "source unavailable",
                },
            )
        self.assertEqual(response.status_code, 200)
        envelope = self.observer.ingest_evidence_response.await_args.args[0]
        self.assertEqual(envelope["scope"]["tenantId"], TENANT_A)
        self.assertEqual(envelope["scope"]["ownerUserId"], USER_A)
        self.assertEqual(envelope["source"]["deviceId"], DEVICE_A)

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
                    "leaseId": "lease-2",
                    "instanceId": "desktop-a",
                    "component": "backend",
                }
            ],
        }
        self.client.get(
            "/api/run-observer/evidence-requests/poll?instanceId=desktop-a&waitSeconds=0"
        )
        response = self.client.post(
            "/api/run-observer/evidence-responses?instanceId=desktop-a",
            json={
                "requestId": "request-2",
                "leaseId": "lease-2",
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
            "/api/run-observer/evidence-responses?instanceId=desktop-a",
            json={
                "requestId": "request-large",
                "leaseId": "lease-large",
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
