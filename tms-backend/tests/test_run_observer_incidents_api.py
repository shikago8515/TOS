from __future__ import annotations

import os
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
from modules.run_observer_bridge.incident_codec import (  # noqa: E402
    IncidentIdError,
    IncidentKey,
    decode_incident_id,
    encode_incident_id,
)
from utils.request_identity import (  # noqa: E402
    DataScope,
    require_admin_data_scope,
    require_portal_data_scope,
    require_run_evidence_data_scope,
    require_run_monitor_data_scope,
)


TENANT_ID = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
OTHER_TENANT_ID = "8d9a8530-2da6-4108-8a02-1fb8dcf7d94f"
FINGERPRINT = "a" * 64
CODEC_SECRET = "test-only-incident-codec-secret"
TENANT_SCOPE = DataScope(
    tenant_id=TENANT_ID,
    user_id="9b37e26f-c98a-4f6e-850a-e2a21078306b",
    username="tenant-admin",
    permissions=("iam.user.manage",),
    visibility="tenant",
)
GLOBAL_SCOPE = DataScope(
    tenant_id=TENANT_ID,
    user_id="9b37e26f-c98a-4f6e-850a-e2a21078306b",
    username="platform-admin",
    permissions=("iam.user.manage",),
    visibility="global",
)


def incident_payload(tenant_id: str = TENANT_ID) -> dict[str, object]:
    return {
        "sourceSystem": "tos backend",
        "environment": "production/cn",
        "scopeKind": "tenant",
        "scopeId": tenant_id,
        "fingerprint": FINGERPRINT,
        "latestIncidentId": "raw-observer-id",
        "instanceId": "backend-1",
        "tenantId": tenant_id,
        "component": "fastapi",
        "kind": "process.exception",
        "severity": "error",
        "message": "database timeout",
        "occurrenceCount": 3,
        "firstSeenAt": "2026-08-13T01:00:00+00:00",
        "lastSeenAt": "2026-08-13T02:00:00+00:00",
        "runId": "run-42",
        "storageKey": "must-not-leak",
    }


def detail_payload(tenant_id: str = TENANT_ID) -> dict[str, object]:
    return {
        "ok": True,
        "incident": incident_payload(tenant_id),
        "occurrences": [
            {
                "incidentId": "occurrence-1",
                "occurredAt": "2026-08-13T02:00:00+00:00",
                "message": "database timeout",
                "kind": "process.exception",
                "source": {
                    "system": "tos backend",
                    "environment": "production/cn",
                    "instanceId": "backend-1",
                },
                "runRef": {"runId": "run-42"},
                "details": {"password": "must-not-leak"},
            }
        ],
        "analyses": [
            {
                "analysisId": "analysis-1",
                "provider": "incident-rules",
                "summary": "upstream database unavailable",
                "suggestions": ["check database health"],
                "evidence": ["timeout"],
                "createdAt": "2026-08-13T02:01:00+00:00",
                "storageKey": "must-not-leak",
            }
        ],
    }


class IncidentCodecTests(unittest.TestCase):
    def test_round_trip_is_url_safe_and_tampering_is_rejected(self) -> None:
        key = IncidentKey(
            "tos backend", "production/cn", "tenant", TENANT_ID, FINGERPRINT.upper()
        )

        encoded = encode_incident_id(key, CODEC_SECRET)
        decoded = decode_incident_id(encoded, CODEC_SECRET)

        self.assertRegex(encoded, r"^[A-Za-z0-9_.-]+$")
        self.assertEqual(
            decoded,
            IncidentKey("tos backend", "production/cn", "tenant", TENANT_ID, FINGERPRINT),
        )
        payload, separator, signature = encoded.rpartition(".")
        replacement = "A" if signature[-1] != "A" else "B"
        tampered = f"{payload}{separator}{signature[:-1]}{replacement}"
        with self.assertRaises(IncidentIdError):
            decode_incident_id(tampered, CODEC_SECRET)

    def test_same_fingerprint_in_two_tenants_has_distinct_opaque_ids(self) -> None:
        tenant_a = encode_incident_id(
            IncidentKey("tos backend", "production/cn", "tenant", TENANT_ID, FINGERPRINT),
            CODEC_SECRET,
        )
        tenant_b = encode_incident_id(
            IncidentKey(
                "tos backend", "production/cn", "tenant", OTHER_TENANT_ID, FINGERPRINT
            ),
            CODEC_SECRET,
        )
        self.assertNotEqual(tenant_a, tenant_b)
        self.assertEqual(OTHER_TENANT_ID, decode_incident_id(tenant_b, CODEC_SECRET).scope_id)


class RunObserverIncidentApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.bridge = SimpleNamespace(
            internal_token=CODEC_SECRET,
            source_system="tos",
            environment="test",
            get_model_config=AsyncMock(),
            update_model_config=AsyncMock(),
            test_model_config=AsyncMock(),
            get_deepseek_balance=AsyncMock(),
            list_incidents=AsyncMock(),
            get_incident=AsyncMock(),
            retry_incident_analysis=AsyncMock(),
            ask_incident_assistant=AsyncMock(),
        )
        self.bridge_patch = patch.object(run_observer_api, "bridge", self.bridge)
        self.bridge_patch.start()
        self.environment = patch.dict(
            os.environ,
            {"RUN_OBSERVER_INCIDENT_ID_SECRET": CODEC_SECRET},
            clear=False,
        )
        self.environment.start()
        app = FastAPI()
        app.include_router(run_observer_api.router, prefix="/api")
        app.dependency_overrides[require_admin_data_scope] = lambda: TENANT_SCOPE
        app.dependency_overrides[require_portal_data_scope] = lambda: TENANT_SCOPE
        app.dependency_overrides[require_run_monitor_data_scope] = lambda: TENANT_SCOPE
        app.dependency_overrides[require_run_evidence_data_scope] = lambda: TENANT_SCOPE
        self.app = app
        self.client = TestClient(app)
        self.incident_id = encode_incident_id(
            IncidentKey("tos backend", "production/cn", "tenant", TENANT_ID, FINGERPRINT),
            CODEC_SECRET,
        )

    def tearDown(self) -> None:
        self.client.close()
        self.environment.stop()
        self.bridge_patch.stop()

    def test_list_forces_tenant_scope_and_adapts_the_stable_dto(self) -> None:
        self.bridge.list_incidents.return_value = {
            "ok": True,
            "items": [incident_payload()],
            "total": 1,
            "page": 2,
            "pageSize": 10,
        }

        response = self.client.get(
            f"/api/admin/run-observer/incidents?page=2&pageSize=10&status=open&severity=error,fatal&tenantId={OTHER_TENANT_ID}"
        )

        self.assertEqual(response.status_code, 200)
        query = self.bridge.list_incidents.await_args.args[0]
        self.assertEqual(query["status"], "open")
        self.assertEqual(query["severity"], "error,fatal")
        self.assertEqual(query["tenantId"], TENANT_ID)
        item = response.json()["items"][0]
        self.assertEqual(item["summary"], "database timeout")
        self.assertEqual(item["count"], 3)
        self.assertEqual(item["status"], "open")
        self.assertEqual(item["runRef"]["scopeKind"], "tenant")
        self.assertEqual(item["runRef"]["scopeId"], TENANT_ID)
        self.assertNotEqual(item["incidentId"], "raw-observer-id")
        self.assertNotIn("message", item)
        self.assertNotIn("occurrenceCount", item)
        self.assertNotIn("tenantId", item)

    def test_portal_incident_forwards_classification_fields(self) -> None:
        self.bridge.ingest_incidents = AsyncMock(return_value={"ok": True})

        response = self.client.post(
            "/api/run-observer/incidents",
            json={
                "incidentId": "incident-1",
                "source": {"instanceId": "desktop-1", "version": "1.0.0"},
                "occurredAt": "2026-08-13T02:00:00Z",
                "type": "renderer.http_error",
                "component": "profile",
                "severity": "error",
                "summary": "avatar endpoint unavailable",
                "initiator": "user",
                "failureDomain": "business",
                "completionReason": "business_data_missing",
            },
        )

        self.assertEqual(200, response.status_code, response.text)
        incident = self.bridge.ingest_incidents.await_args.args[0][0]
        self.assertEqual("user", incident["initiator"])
        self.assertEqual("business", incident["failureDomain"])
        self.assertEqual("business_data_missing", incident["completionReason"])

    def test_optional_observer_incident_is_disabled_without_503_noise(self) -> None:
        self.bridge.ingest_incidents = AsyncMock(side_effect=HTTPException(
            status_code=503,
            detail="运行监控服务尚未配置。",
        ))

        response = self.client.post(
            "/api/run-observer/incidents",
            json={
                "incidentId": "incident-1",
                "source": {"instanceId": "desktop-1", "version": "1.0.0"},
                "occurredAt": "2026-08-13T02:00:00Z",
                "type": "renderer.http_error",
                "component": "profile",
                "severity": "error",
                "summary": "observer is optional",
            },
        )

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual(
            {"ok": True, "enabled": False, "reason": "run_observer_not_configured"},
            response.json(),
        )

    def test_list_same_fingerprint_for_two_tenants_produces_two_ids(self) -> None:
        self.app.dependency_overrides[require_admin_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_monitor_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_evidence_data_scope] = lambda: GLOBAL_SCOPE
        self.bridge.list_incidents.return_value = {
            "items": [incident_payload(TENANT_ID), incident_payload(OTHER_TENANT_ID)],
            "total": 2,
        }
        response = self.client.get("/api/admin/run-observer/incidents")
        self.assertEqual(200, response.status_code)
        ids = [item["incidentId"] for item in response.json()["items"]]
        self.assertEqual(2, len(set(ids)))

    def test_model_config_rejects_tenant_admin_and_uses_stable_platform_paths(self) -> None:
        denied = self.client.get("/api/admin/run-observer/model-config")
        self.assertEqual(denied.status_code, 403)
        self.bridge.get_model_config.assert_not_awaited()

        self.app.dependency_overrides[require_admin_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_monitor_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_evidence_data_scope] = lambda: GLOBAL_SCOPE
        self.bridge.get_model_config.return_value = {"provider": "rules", "hasApiKey": False}
        self.bridge.update_model_config.return_value = {"provider": "rules", "hasApiKey": False}
        self.bridge.test_model_config.return_value = {"ok": True, "provider": "rules"}
        self.bridge.get_deepseek_balance.return_value = {
            "ok": True, "isAvailable": True, "balanceInfos": []
        }
        payload = {"provider": "rules", "clearApiKey": True}

        fetched = self.client.get("/api/admin/run-observer/model-config")
        updated = self.client.put("/api/admin/run-observer/model-config", json=payload)
        tested = self.client.post("/api/admin/run-observer/model-config/test", json=payload)
        balance = self.client.post(
            "/api/admin/run-observer/model-config/deepseek-balance", json=payload
        )

        self.assertEqual(fetched.status_code, 200)
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(tested.status_code, 200)
        self.assertEqual(balance.status_code, 200)
        self.bridge.update_model_config.assert_awaited_once_with(payload)
        self.bridge.test_model_config.assert_awaited_once_with(payload)
        self.bridge.get_deepseek_balance.assert_awaited_once_with(payload)

        invalid = self.client.put(
            "/api/admin/run-observer/model-config",
            json={"provider": "rules", "unexpected": "must-not-forward"},
        )
        oversized = self.client.post(
            "/api/admin/run-observer/model-config/test",
            json={"provider": "rules", "apiKey": "x" * 2049},
        )
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(oversized.status_code, 422)
        self.assertEqual(self.bridge.update_model_config.await_count, 1)
        self.assertEqual(self.bridge.test_model_config.await_count, 1)

    def test_platform_global_scope_can_query_without_a_tenant_filter(self) -> None:
        self.app.dependency_overrides[require_admin_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_monitor_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_evidence_data_scope] = lambda: GLOBAL_SCOPE
        self.bridge.list_incidents.return_value = {"items": [], "total": 0}

        response = self.client.get("/api/admin/run-observer/incidents")

        self.assertEqual(response.status_code, 200)
        query = self.bridge.list_incidents.await_args.args[0]
        self.assertNotIn("tenantId", query)

    def test_detail_decodes_composite_path_and_only_returns_safe_fields(self) -> None:
        self.bridge.get_incident.return_value = detail_payload()

        response = self.client.get(f"/api/admin/run-observer/incidents/{self.incident_id}")

        self.assertEqual(response.status_code, 200)
        self.bridge.get_incident.assert_awaited_once_with(
            "tos backend", "production/cn", "tenant", TENANT_ID, FINGERPRINT
        )
        body = response.json()
        self.assertEqual(body["incident"]["incidentId"], self.incident_id)
        self.assertEqual(body["occurrences"][0]["occurrenceId"], "occurrence-1")
        self.assertNotIn("details", body["occurrences"][0])
        self.assertEqual(body["analyses"][0]["analysisId"], "analysis-1")
        self.assertNotIn("storageKey", body["analyses"][0])

    def test_reanalyze_rejects_an_incident_owned_by_another_tenant(self) -> None:
        payload = detail_payload(OTHER_TENANT_ID)
        payload["incident"]["scopeId"] = TENANT_ID
        self.bridge.get_incident.return_value = payload

        response = self.client.post(
            f"/api/admin/run-observer/incidents/{self.incident_id}/reanalyze",
            json={},
        )

        self.assertEqual(response.status_code, 404)
        self.bridge.retry_incident_analysis.assert_not_awaited()

    def test_reanalyze_and_assistant_use_stable_paths_and_safe_dtos(self) -> None:
        self.bridge.get_incident.return_value = detail_payload()
        self.bridge.retry_incident_analysis.return_value = {
            "ok": True,
            "analysis": {
                "analysisId": "analysis-2",
                "summary": "retry complete",
                "storageKey": "must-not-leak",
            },
        }
        self.bridge.ask_incident_assistant.return_value = {
            "ok": True,
            "answer": {
                "answerId": "answer-1",
                "answer": "check the database",
                "evidence": ["timeout"],
                "createdAt": "2026-08-13T02:02:00+00:00",
                "storageKey": "must-not-leak",
            },
        }

        retry = self.client.post(
            f"/api/admin/run-observer/incidents/{self.incident_id}/reanalyze",
            json={},
        )
        assistant = self.client.post(
            f"/api/admin/run-observer/incidents/{self.incident_id}/assistant",
            json={"question": "  what happened?  "},
        )

        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json()["analysis"]["analysisId"], "analysis-2")
        self.assertNotIn("storageKey", retry.json()["analysis"])
        self.assertEqual(assistant.status_code, 200)
        self.bridge.ask_incident_assistant.assert_awaited_once_with(
            "tos backend",
            "production/cn",
            "tenant",
            TENANT_ID,
            FINGERPRINT,
            "what happened?",
        )
        self.assertEqual(assistant.json()["answer"]["analysisId"], "answer-1")
        self.assertNotIn("storageKey", assistant.json()["answer"])

    def test_assistant_question_is_limited_to_2000_characters(self) -> None:
        response = self.client.post(
            f"/api/admin/run-observer/incidents/{self.incident_id}/assistant",
            json={"question": "x" * 2_001},
        )

        self.assertEqual(response.status_code, 422)
        self.bridge.get_incident.assert_not_awaited()
        self.bridge.ask_incident_assistant.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
