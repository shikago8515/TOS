from __future__ import annotations

import base64
import hashlib
import hmac
import json
import sys
import time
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
from modules.run_observer_bridge.source_agent_credentials import (  # noqa: E402
    SourceAgentCredentialClaims,
)


TOKEN = "source-agent-test-token"
SIGNING_KEY = "source-agent-test-signing-key-32-bytes-minimum"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def registration() -> dict[str, object]:
    return {
        "agentId": "agent-1",
        "agentVersion": "1.0.0",
        "bindings": [{
            "sourceSystem": "tos",
            "environment": "local",
            "scopeKind": "tenant",
            "scopeId": "tenant-a",
            "workspaces": [{"repoAlias": "tos", "modules": ["shipping"]}],
        }],
    }


def signed_credential(claims: SourceAgentCredentialClaims) -> str:
    payload = json.dumps(
        claims.model_dump(mode="json"),
        ensure_ascii=True,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    payload_segment = base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")
    signed = f"lsa1.{payload_segment}".encode("ascii")
    signature = hmac.new(SIGNING_KEY.encode(), signed, hashlib.sha256).digest()
    signature_segment = (
        base64.urlsafe_b64encode(signature).decode("ascii").rstrip("=")
    )
    return f"{signed.decode('ascii')}.{signature_segment}"


class SourceAgentProxyApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.bridge = SimpleNamespace(
            source_agent_token=TOKEN,
            register_source_agent=AsyncMock(return_value={"ok": True}),
            poll_source_investigations_as_agent=AsyncMock(
                return_value={"ok": True, "jobs": []}
            ),
            heartbeat_source_investigation_as_agent=AsyncMock(
                return_value={"ok": True}
            ),
            complete_source_investigation_as_agent=AsyncMock(
                return_value={"ok": True}
            ),
            authorize_source_investigation_file_as_agent=AsyncMock(),
            get_source_investigation=AsyncMock(return_value={"ok": True, "job": {}}),
        )
        self.bridge_patch = patch.object(run_observer_api, "bridge", self.bridge)
        self.bridge_patch.start()
        app = FastAPI()
        app.include_router(run_observer_api.router, prefix="/api")
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.client.close()
        self.bridge_patch.stop()

    def test_missing_and_wrong_tokens_are_rejected_without_forwarding(self) -> None:
        url = "/api/run-observer/v1/source-agents/register"
        missing = self.client.post(url, json=registration())
        wrong = self.client.post(
            url,
            json=registration(),
            headers={"Authorization": "Bearer wrong-token"},
        )
        self.assertEqual(401, missing.status_code)
        self.assertEqual("Bearer", missing.headers.get("www-authenticate"))
        self.assertEqual(401, wrong.status_code)
        self.bridge.register_source_agent.assert_not_awaited()

    def test_disabled_channel_returns_503(self) -> None:
        self.bridge.source_agent_token = ""
        response = self.client.post(
            "/api/run-observer/v1/source-agents/register",
            json=registration(),
            headers=AUTH,
        )
        self.assertEqual(503, response.status_code)
        self.bridge.register_source_agent.assert_not_awaited()

    def test_register_and_poll_forward_only_validated_contract_fields(self) -> None:
        self.bridge.poll_source_investigations_as_agent.return_value = {
            "ok": True,
            "job": {
                "jobId": "job-1",
                "leaseId": "lease-1",
                "evidenceFiles": [{"fileId": "17", "fileName": "input.xlsx"}],
            },
        }
        registered = self.client.post(
            "/api/run-observer/v1/source-agents/register",
            json=registration(),
            headers=AUTH,
        )
        polled = self.client.get(
            "/api/run-observer/v1/source-investigations/poll"
            "?agentId=agent-1&waitSeconds=25",
            headers=AUTH,
        )
        self.assertEqual(200, registered.status_code)
        self.assertEqual(200, polled.status_code)
        self.bridge.register_source_agent.assert_awaited_once_with(
            registration(), credential=TOKEN
        )
        self.bridge.poll_source_investigations_as_agent.assert_awaited_once_with(
            {"agentId": "agent-1", "waitSeconds": 25.0}, credential=TOKEN
        )
        evidence = polled.json()["job"]["evidenceFiles"][0]
        self.assertEqual(
            "/api/run-observer/v1/source-investigations/job-1/evidence-files/17/download",
            evidence["downloadPath"],
        )
        self.assertEqual("lease-1", evidence["requiredHeaders"]["X-LuenThai-Job-Lease"])

    def test_heartbeat_and_completion_use_safe_job_id_and_strict_models(self) -> None:
        job_id = "b0e5a1d5-99dd-4a58-9877-3b6a3e2b4402"
        heartbeat = {"agentId": "agent-1", "leaseId": "lease-1"}
        completion = {
            "agentId": "agent-1",
            "leaseId": "lease-1",
            "outcome": "completed",
            "result": {
                "summary": "Selector is outdated.",
                "confidence": 0.8,
                "proposal": {
                    "summary": "Review the selector update.",
                    "approvalRequired": True,
                },
                "sourceRefs": [{
                    "repoAlias": "tos",
                    "relativePath": "modules/shipping.py",
                    "startLine": 12,
                    "endLine": 15,
                    "symbol": "run_shipping",
                    "contentHash": "a" * 64,
                }],
            },
        }
        heartbeat_response = self.client.post(
            f"/api/run-observer/v1/source-investigations/{job_id}/heartbeat",
            json=heartbeat,
            headers=AUTH,
        )
        completion_response = self.client.post(
            f"/api/run-observer/v1/source-investigations/{job_id}/complete",
            json=completion,
            headers=AUTH,
        )
        unsafe_path = self.client.post(
            "/api/run-observer/v1/source-investigations/job$bad/heartbeat",
            json=heartbeat,
            headers=AUTH,
        )
        self.assertEqual(200, heartbeat_response.status_code)
        self.assertEqual(200, completion_response.status_code)
        self.assertEqual(422, unsafe_path.status_code)
        self.bridge.heartbeat_source_investigation_as_agent.assert_awaited_once_with(
            job_id, {**heartbeat, "progress": None}, credential=TOKEN
        )
        self.bridge.complete_source_investigation_as_agent.assert_awaited_once_with(
            job_id,
            {
                **completion,
                "result": {
                    **completion["result"],
                    "resultMode": "review",
                    "executedByLocalAgent": False,
                    "executionStatus": "review_only",
                    "changeSummary": "",
                    "verificationSummary": "",
                    "verificationPassed": False,
                },
                "error": "",
            },
            credential=TOKEN,
        )

    def test_extra_fields_and_oversized_bodies_are_rejected_locally(self) -> None:
        invalid = {**registration(), "browserScope": "admin"}
        extra_field = self.client.post(
            "/api/run-observer/v1/source-agents/register",
            json=invalid,
            headers=AUTH,
        )
        oversized = self.client.post(
            "/api/run-observer/v1/source-agents/register",
            content=b"{}",
            headers={**AUTH, "Content-Type": "application/json", "Content-Length": "262145"},
        )
        self.assertEqual(422, extra_field.status_code)
        self.assertEqual(413, oversized.status_code)
        self.bridge.register_source_agent.assert_not_awaited()

    def test_completion_rejects_source_bodies_paths_and_secrets(self) -> None:
        response = self.client.post(
            "/api/run-observer/v1/source-investigations/job-1/complete",
            json={
                "agentId": "agent-1",
                "leaseId": "lease-1",
                "outcome": "failed",
                "error": "Bearer abcdefghijklmnop at C:\\private\\source.py",
            },
            headers=AUTH,
        )
        self.assertEqual(422, response.status_code)
        self.bridge.complete_source_investigation_as_agent.assert_not_awaited()


class SourceAgentSignedProxyApiTests(unittest.TestCase):
    def setUp(self) -> None:
        now = int(time.time())
        observer_claims = SourceAgentCredentialClaims.model_validate(
            {
                "version": 1,
                "agentId": "agent-1",
                "sourceSystem": "tos",
                "environment": "server",
                "scopeKind": "tenant",
                "scopeId": "tenant-a",
                "workspaces": [
                    {"repoAlias": "tos", "modules": ["shipping", "identity"]}
                ],
                "issuedAt": now,
                "expiresAt": now + 3600,
            }
        )
        self.credential = signed_credential(observer_claims)
        self.headers = {"Authorization": f"Bearer {self.credential}"}
        self.bridge = SimpleNamespace(
            source_agent_token=SIGNING_KEY,
            environment="server",
            register_source_agent=AsyncMock(return_value={"ok": True}),
            poll_source_investigations_as_agent=AsyncMock(
                return_value={"ok": True, "jobs": []}
            ),
            heartbeat_source_investigation_as_agent=AsyncMock(
                return_value={"ok": True}
            ),
            complete_source_investigation_as_agent=AsyncMock(
                return_value={"ok": True}
            ),
            authorize_source_investigation_file_as_agent=AsyncMock(),
            get_source_investigation=AsyncMock(return_value={"ok": True, "job": {}}),
        )
        self.bridge_patch = patch.object(run_observer_api, "bridge", self.bridge)
        self.bridge_patch.start()
        app = FastAPI()
        app.include_router(run_observer_api.router, prefix="/api")
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.client.close()
        self.bridge_patch.stop()

    def test_signed_credential_is_forwarded_unchanged(self) -> None:
        body = registration()
        body["bindings"][0]["environment"] = "server"  # type: ignore[index]
        response = self.client.post(
            "/api/run-observer/v1/source-agents/register",
            json=body,
            headers=self.headers,
        )
        self.assertEqual(200, response.status_code, response.text)
        self.bridge.register_source_agent.assert_awaited_once_with(
            body, credential=self.credential
        )

    def test_signed_credential_cannot_change_agent_scope_or_module(self) -> None:
        wrong_scope = registration()
        wrong_scope["bindings"][0]["environment"] = "server"  # type: ignore[index]
        wrong_scope["bindings"][0]["scopeId"] = "tenant-b"  # type: ignore[index]
        wrong_module = registration()
        wrong_module["bindings"][0]["environment"] = "server"  # type: ignore[index]
        wrong_module["bindings"][0]["workspaces"][0]["modules"] = ["billing"]  # type: ignore[index]
        wrong_agent = registration() | {"agentId": "agent-2"}
        wrong_agent["bindings"][0]["environment"] = "server"  # type: ignore[index]

        for body in (wrong_agent, wrong_scope, wrong_module):
            response = self.client.post(
                "/api/run-observer/v1/source-agents/register",
                json=body,
                headers=self.headers,
            )
            self.assertEqual(403, response.status_code, response.text)
        self.bridge.register_source_agent.assert_not_awaited()

    def test_production_root_token_is_rejected_at_proxy(self) -> None:
        body = registration()
        body["bindings"][0]["environment"] = "server"  # type: ignore[index]
        response = self.client.post(
            "/api/run-observer/v1/source-agents/register",
            json=body,
            headers={"Authorization": f"Bearer {SIGNING_KEY}"},
        )
        self.assertEqual(401, response.status_code)
        self.bridge.register_source_agent.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
