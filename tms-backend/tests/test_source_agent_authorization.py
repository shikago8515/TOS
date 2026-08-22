from __future__ import annotations

import base64
import hashlib
import secrets
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api import run_observer_api  # noqa: E402
from modules.run_observer_bridge import source_agent_authorization  # noqa: E402
from modules.run_observer_bridge.source_agent_authorization import (  # noqa: E402
    SourceAgentAuthorizationError,
    SourceAgentAuthorizationExchange,
    SourceAgentAuthorizationRequest,
    exchange_source_agent_authorization_code,
    issue_source_agent_authorization_code,
)
from modules.run_observer_bridge.source_agent_credentials import (  # noqa: E402
    authenticate_source_agent_proxy,
)
from utils.request_identity import DataScope  # noqa: E402


SIGNING_KEY = "source-agent-authorization-signing-root-at-least-32-bytes"
CALLBACK = "http://127.0.0.1:8642/api/plugins/source-diagnostics/oauth/callback"


def b64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def request_and_verifier() -> tuple[SourceAgentAuthorizationRequest, str]:
    verifier = b64url(secrets.token_bytes(48))
    request = SourceAgentAuthorizationRequest(
        agentId="luenthai-test-agent",
        state=b64url(secrets.token_bytes(32)),
        codeChallenge=b64url(hashlib.sha256(verifier.encode("ascii")).digest()),
        redirectUri=CALLBACK,
        workspaces=[{"repoAlias": "tos-main", "modules": ["shipping", "identity"]}],
    )
    return request, verifier


class SourceAgentAuthorizationTests(unittest.TestCase):
    def setUp(self) -> None:
        source_agent_authorization._consumed_codes.clear()

    def test_pkce_exchange_issues_scoped_credential_and_rejects_replay(self) -> None:
        request, verifier = request_and_verifier()
        now = int(time.time())
        code, _ = issue_source_agent_authorization_code(
            SIGNING_KEY,
            request,
            source_system="tos",
            environment="dongguan-test",
            scope_kind="tenant",
            scope_id="3b8a4ed7-5592-4692-af4a-e15c8e711ff3",
            now=now,
        )
        exchange = SourceAgentAuthorizationExchange(
            authorizationCode=code,
            codeVerifier=verifier,
            redirectUri=CALLBACK,
        )
        credential, claims = exchange_source_agent_authorization_code(
            SIGNING_KEY,
            exchange,
            now=now,
        )
        authorization = authenticate_source_agent_proxy(
            SIGNING_KEY,
            f"Bearer {credential}",
            environment="dongguan-test",
            now=now,
        )

        self.assertEqual("tenant", claims.scopeKind)
        self.assertEqual("3b8a4ed7-5592-4692-af4a-e15c8e711ff3", claims.scopeId)
        self.assertEqual("luenthai-test-agent", authorization.claims.agentId)
        with self.assertRaisesRegex(SourceAgentAuthorizationError, "already used"):
            exchange_source_agent_authorization_code(
                SIGNING_KEY,
                exchange,
                now=now,
            )

    def test_wrong_verifier_and_non_loopback_callback_are_rejected(self) -> None:
        request, verifier = request_and_verifier()
        code, _ = issue_source_agent_authorization_code(
            SIGNING_KEY,
            request,
            source_system="tos",
            environment="local",
            scope_kind="instance",
            scope_id="tos-local",
        )
        with self.assertRaisesRegex(SourceAgentAuthorizationError, "PKCE"):
            exchange_source_agent_authorization_code(
                SIGNING_KEY,
                SourceAgentAuthorizationExchange(
                    authorizationCode=code,
                    codeVerifier=f"{verifier[:-1]}A",
                    redirectUri=CALLBACK,
                ),
            )
        with self.assertRaises(ValueError):
            SourceAgentAuthorizationRequest(
                **{
                    **request.model_dump(mode="json"),
                    "redirectUri": "https://attacker.example/callback",
                }
            )

    def test_approval_uses_logged_in_tenant_and_exchange_is_identity_free(self) -> None:
        request, verifier = request_and_verifier()
        tenant_id = "3b8a4ed7-5592-4692-af4a-e15c8e711ff3"
        scope = DataScope(
            tenant_id=tenant_id,
            user_id="7f1f1940-2fd3-49c2-92b1-b13b5ca17bde",
            username="agent.approver",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )
        bridge = SimpleNamespace(
            source_agent_token=SIGNING_KEY,
            source_system="tos",
            environment="beijing-prod",
        )
        app = FastAPI()
        app.dependency_overrides[run_observer_api.require_portal_data_scope] = lambda: scope
        app.include_router(run_observer_api.router, prefix="/api")
        with patch.object(run_observer_api, "bridge", bridge), TestClient(app) as client:
            approved = client.post(
                "/api/run-observer/v1/source-agent-authorizations/approve",
                json={
                    **request.model_dump(mode="json"),
                    "requestedScopeKind": "instance",
                    "requestedScopeId": "caller-controlled",
                },
            )
            self.assertEqual(200, approved.status_code, approved.text)
            exchanged = client.post(
                "/api/run-observer/v1/source-agent-authorizations/exchange",
                json={
                    "authorizationCode": approved.json()["authorizationCode"],
                    "codeVerifier": verifier,
                    "redirectUri": CALLBACK,
                },
            )
            self.assertEqual(200, exchanged.status_code, exchanged.text)
            self.assertEqual("tenant", exchanged.json()["scopeKind"])
            self.assertEqual(tenant_id, exchanged.json()["scopeId"])
            self.assertTrue(exchanged.json()["credential"].startswith("lsa1."))
            self.assertNotIn(SIGNING_KEY, exchanged.text)


if __name__ == "__main__":
    unittest.main()
