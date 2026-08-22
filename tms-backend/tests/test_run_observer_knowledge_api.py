from __future__ import annotations

import asyncio
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.run_observer_knowledge_api import (  # noqa: E402
    build_knowledge_admin_router,
    require_knowledge_admin_data_scope,
)
from modules.run_observer_bridge.client import RunObserverBridgeClient  # noqa: E402
from utils.request_identity import DataScope, RequestIdentity  # noqa: E402


TENANT_ID = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
ITEM_ID = "knowledge-item-1"
FINGERPRINT = "a" * 64
TENANT_SCOPE = DataScope(
    tenant_id=TENANT_ID,
    user_id="user-1",
    username="tenant-admin",
    permissions=("iam.user.manage",),
    visibility="tenant",
)
GLOBAL_SCOPE = DataScope(
    tenant_id=TENANT_ID,
    user_id="platform-1",
    username="platform-admin",
    permissions=("iam.user.manage",),
    visibility="global",
)


def knowledge_item(**overrides: object) -> dict[str, object]:
    item: dict[str, object] = {
        "itemId": ITEM_ID,
        "revision": 7,
        "sourceSystem": "tos",
        "environment": "prod",
        "scopeKind": "tenant",
        "scopeId": TENANT_ID,
        "fingerprint": FINGERPRINT,
        "component": "identity-api",
        "incidentKind": "http.503",
        "sourceVersion": "1.2.3",
        "status": "candidate",
        "verificationStatus": "pending",
        "title": "Avatar storage unavailable",
        "diagnosis": "Object storage could not be reached.",
        "remediation": ["Check storage health."],
        "confidence": 0.91,
        "originAnalysisId": "analysis-1",
        "reviewedBy": "",
        "reviewedAt": None,
        "verifiedBy": "",
        "verifiedAt": None,
        "supersededByItemId": None,
        "createdAt": "2026-08-13T00:00:00Z",
        "changedAt": "2026-08-13T00:00:00Z",
        "internalToken": "must-not-leak",
    }
    item.update(overrides)
    return item


class RunObserverKnowledgeApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.environment = patch.dict(os.environ, {
            "RUN_OBSERVER_URL": "http://observer.internal:8090",
            "RUN_OBSERVER_INTERNAL_TOKEN": "internal-test-token",
            "RUN_OBSERVER_SOURCE_SYSTEM": "tos",
            "RUN_OBSERVER_ENVIRONMENT": "prod",
        }, clear=False)
        self.environment.start()
        self.outbound: list[httpx.Request] = []
        self.bridge = RunObserverBridgeClient()
        self.bridge._client = httpx.AsyncClient(transport=httpx.MockTransport(self._response))
        app = FastAPI()
        app.include_router(build_knowledge_admin_router(self.bridge), prefix="/api")
        app.dependency_overrides[require_knowledge_admin_data_scope] = lambda: TENANT_SCOPE
        self.app = app
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.client.close()
        asyncio.run(self.bridge.close())
        self.environment.stop()

    def _response(self, request: httpx.Request) -> httpx.Response:
        self.outbound.append(request)
        path = request.url.path
        if path == "/internal/v1/knowledge":
            return httpx.Response(200, json={"items": [knowledge_item(
                sourceSystem=request.url.params["sourceSystem"],
                environment=request.url.params["environment"],
                scopeKind=request.url.params["scopeKind"],
                scopeId=request.url.params["scopeId"],
            )], "total": 1})
        if path == "/internal/v1/knowledge/search":
            scope = json.loads(request.content)["scope"]
            return httpx.Response(200, json={"items": [knowledge_item(
                sourceSystem=scope["sourceSystem"],
                environment=scope["environment"],
                scopeKind=scope["scopeKind"],
                scopeId=scope["scopeId"],
            )], "degraded": False})
        if path.endswith("/review"):
            return httpx.Response(200, json={"ok": True, "item": knowledge_item(
                revision=8, status="reviewed", reviewedBy="tenant-admin"
            )})
        if path.endswith("/verify"):
            return httpx.Response(200, json={"ok": True, "item": knowledge_item(
                revision=8, status="reviewed", verificationStatus="passed"
            )})
        if path.endswith("/promote"):
            return httpx.Response(200, json={"ok": True, "item": knowledge_item(
                revision=8, status="active", verificationStatus="passed"
            )})
        if path.endswith("/invalidate"):
            return httpx.Response(200, json={"ok": True, "item": knowledge_item(
                revision=8, status="stale"
            )})
        if path.endswith(f"/{ITEM_ID}"):
            return httpx.Response(200, json={
                "item": knowledge_item(),
                "evidence": [{
                    "evidenceId": "e-1",
                    "itemId": ITEM_ID,
                    "revision": 1,
                    "evidenceType": "run_analysis",
                    "referenceId": "run-1",
                    "claim": "A scoped run analysis identified the failure.",
                    "contentSha256": "b" * 64,
                    "rawLog": "must-not-leak",
                    "createdAt": "2026-08-13T00:00:00Z",
                }],
                "events": [{
                    "eventId": "event-1",
                    "itemId": ITEM_ID,
                    "revision": 1,
                    "eventType": "candidate.created",
                    "actor": "ai-analyzer",
                    "reason": "Candidate created",
                    "createdAt": "2026-08-13T00:00:00Z",
                    "databaseId": 99,
                }],
            })
        return httpx.Response(404, json={"detail": "not found"})

    def test_tenant_scope_overrides_all_client_scope_fields_and_dto_drops_internal_fields(self) -> None:
        response = self.client.get(
            "/api/admin/run-observer/knowledge"
            "?sourceSystem=attacker&environment=other&scopeKind=owner&scopeId=another-user"
        )

        self.assertEqual(response.status_code, 200)
        request = self.outbound[-1]
        self.assertEqual(request.url.params["sourceSystem"], "tos")
        self.assertEqual(request.url.params["environment"], "prod")
        self.assertEqual(request.url.params["scopeKind"], "tenant")
        self.assertEqual(request.url.params["scopeId"], TENANT_ID)
        self.assertNotIn("internalToken", response.json()["items"][0])

        detail = self.client.get(
            f"/api/admin/run-observer/knowledge/{ITEM_ID}?scopeId=another-tenant"
        )
        self.assertEqual(detail.status_code, 200)
        body = detail.json()
        self.assertNotIn("contentSha256", body["evidence"][0])
        self.assertNotIn("rawLog", body["evidence"][0])
        self.assertNotIn("databaseId", body["events"][0])

    def test_platform_scope_may_select_an_explicit_owner_scope(self) -> None:
        self.app.dependency_overrides[require_knowledge_admin_data_scope] = lambda: GLOBAL_SCOPE
        response = self.client.get(
            "/api/admin/run-observer/knowledge"
            "?sourceSystem=other-system&environment=staging&scopeKind=owner&scopeId=owner-1"
        )

        self.assertEqual(response.status_code, 200)
        request = self.outbound[-1]
        self.assertEqual(request.url.params["sourceSystem"], "other-system")
        self.assertEqual(request.url.params["environment"], "staging")
        self.assertEqual(request.url.params["scopeKind"], "owner")
        self.assertEqual(request.url.params["scopeId"], "owner-1")

        invalid = self.client.get(
            "/api/admin/run-observer/knowledge"
            "?sourceSystem=other/system&environment=staging&scopeKind=owner&scopeId=owner-1"
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertIn("范围标识无效", invalid.json()["detail"])

    def test_only_a_trusted_platform_role_retains_global_visibility(self) -> None:
        request = Request({"type": "http", "headers": []})
        request.state.tos_identity = RequestIdentity(
            user_id="user-1",
            tenant_id=TENANT_ID,
            username="tenant-admin",
            roles=("TENANT_ADMIN",),
            permissions=("iam.user.manage",),
            source="trusted_proxy",
        )
        tenant_scope = require_knowledge_admin_data_scope(request, GLOBAL_SCOPE)
        self.assertEqual(tenant_scope.visibility, "tenant")
        self.assertEqual(tenant_scope.tenant_id, TENANT_ID)

        request.state.tos_identity = RequestIdentity(
            user_id="platform-1",
            tenant_id=TENANT_ID,
            username="platform-admin",
            roles=("PLATFORM_ADMIN",),
            permissions=("iam.user.manage",),
            source="trusted_proxy",
        )
        platform_scope = require_knowledge_admin_data_scope(request, GLOBAL_SCOPE)
        self.assertEqual(platform_scope.visibility, "global")

    def test_review_requires_if_match_and_forces_actor_from_trusted_scope(self) -> None:
        path = f"/api/admin/run-observer/knowledge/{ITEM_ID}/review"
        missing = self.client.post(path, json={"decision": "approve", "reason": "Checked"})
        self.assertEqual(missing.status_code, 428)

        response = self.client.post(
            path,
            headers={"If-Match": 'W/"7"'},
            json={"decision": "approve", "reason": "  Checked against evidence.  "},
        )
        self.assertEqual(response.status_code, 200)
        payload = json.loads(self.outbound[-1].content)
        self.assertEqual(payload["expectedRevision"], 7)
        self.assertEqual(payload["actor"], "user-1")
        self.assertEqual(payload["reason"], "Checked against evidence.")

        forged = self.client.post(
            path,
            headers={"If-Match": "7"},
            json={"decision": "approve", "reason": "Checked", "actor": "forged"},
        )
        self.assertEqual(forged.status_code, 422)

    def test_verification_pass_requires_a_safe_run_reference(self) -> None:
        path = f"/api/admin/run-observer/knowledge/{ITEM_ID}/verify"
        missing = self.client.post(
            path,
            headers={"If-Match": "7"},
            json={"result": "passed", "reason": "Reproduced"},
        )
        self.assertEqual(missing.status_code, 422)

        response = self.client.post(
            path,
            headers={"If-Match": "7"},
            json={"result": "passed", "reason": "Reproduced", "runReference": "a" * 64},
        )
        self.assertEqual(response.status_code, 200)
        payload = json.loads(self.outbound[-1].content)
        self.assertEqual(payload["evidence"][0]["referenceId"], "a" * 64)
        self.assertNotIn("contentSha256", payload["evidence"][0])

    def test_upstream_conflict_and_outage_have_stable_admin_messages(self) -> None:
        async def conflict_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(409, json={"detail": "revision mismatch"})

        asyncio.run(self.bridge._client.aclose())
        self.bridge._client = httpx.AsyncClient(transport=httpx.MockTransport(conflict_handler))
        response = self.client.post(
            f"/api/admin/run-observer/knowledge/{ITEM_ID}/review",
            headers={"If-Match": "7"},
            json={"decision": "approve", "reason": "Checked"},
        )
        self.assertEqual(response.status_code, 409)
        self.assertIn("刷新", response.json()["detail"])

        def unavailable(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("offline", request=request)

        asyncio.run(self.bridge._client.aclose())
        self.bridge._client = httpx.AsyncClient(transport=httpx.MockTransport(unavailable))
        unavailable_response = self.client.get(
            f"/api/admin/run-observer/knowledge?scopeId={TENANT_ID}"
        )
        self.assertEqual(unavailable_response.status_code, 503)
        self.assertIn("故障知识服务暂时不可用", unavailable_response.json()["detail"])

    def test_cross_scope_list_payload_is_rejected_instead_of_leaked(self) -> None:
        async def mismatched_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json={
                "items": [knowledge_item(scopeId="another-tenant")],
                "total": 1,
            })

        asyncio.run(self.bridge._client.aclose())
        self.bridge._client = httpx.AsyncClient(transport=httpx.MockTransport(mismatched_handler))
        response = self.client.get("/api/admin/run-observer/knowledge")
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("another-tenant", response.text)


if __name__ == "__main__":
    unittest.main()
