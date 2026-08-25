from __future__ import annotations

import base64
import json
import sys
import time
import unittest
from dataclasses import replace
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.source_investigation.credentials import (  # noqa: E402
    SourceAgentCredentialClaims,
    SourceAgentCredentialError,
    issue_source_agent_credential,
    verify_source_agent_credential,
)
from app.source_investigation.credential_cli import _parse_workspace_manifest  # noqa: E402
from app.store import MemoryEventStore  # noqa: E402


SIGNING_KEY = "source-agent-root-signing-key-32-bytes-minimum"


def claims(
    *,
    agent_id: str = "luenthai-agent-a",
    scope_id: str = "tenant-a",
    now: int | None = None,
) -> SourceAgentCredentialClaims:
    issued_at = int(time.time()) if now is None else now
    return SourceAgentCredentialClaims.model_validate(
        {
            "version": 1,
            "agentId": agent_id,
            "sourceSystem": "tos",
            "environment": "server",
            "scopeKind": "tenant",
            "scopeId": scope_id,
            "workspaces": [
                {"repoAlias": "tos-main", "modules": ["shipping", "identity"]},
                {"repoAlias": "tos-connectors", "modules": ["sap-btp"]},
            ],
            "issuedAt": issued_at,
            "expiresAt": issued_at + 3_600,
        }
    )


def registration(
    *,
    agent_id: str = "luenthai-agent-a",
    scope_id: str = "tenant-a",
    module: str = "shipping",
) -> dict[str, object]:
    return {
        "agentId": agent_id,
        "agentVersion": "1.0.0",
        "bindings": [
            {
                "sourceSystem": "tos",
                "environment": "server",
                "scopeKind": "tenant",
                "scopeId": scope_id,
                "workspaces": [{"repoAlias": "tos-main", "modules": [module]}],
            }
        ],
    }


class SourceAgentCredentialUnitTests(unittest.TestCase):
    def test_workspace_manifest_generates_exact_deduplicated_module_allowlist(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            manifest = Path(directory) / "agent-capabilities.json"
            manifest.write_text(
                json.dumps(
                    {
                        "capabilities": [
                            {"module": "shipping-automation"},
                            {"module": "shipping-automation"},
                            {"module": "packing-list-auto-download"},
                            {"module": "../not-a-module"},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            workspace = _parse_workspace_manifest(f"tos-main={manifest}")

        self.assertEqual("tos-main", workspace["repoAlias"])
        self.assertEqual(
            ["shipping-automation", "packing-list-auto-download"],
            workspace["modules"],
        )

    def test_signed_claims_round_trip_and_tampering_is_rejected(self) -> None:
        now = int(time.time())
        token = issue_source_agent_credential(SIGNING_KEY, claims(now=now))
        verified = verify_source_agent_credential(SIGNING_KEY, token, now=now)
        self.assertEqual("luenthai-agent-a", verified.agentId)
        self.assertEqual("tenant-a", verified.scopeId)
        self.assertEqual(["shipping", "identity"], verified.workspaces[0].modules)

        alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        signature_segment = token.rsplit(".", maxsplit=1)[1]
        final_index = alphabet.index(signature_segment[-1])
        self.assertEqual(0, final_index % 4)
        replacement = alphabet[final_index + 1]
        tampered = token[:-1] + replacement
        self.assertEqual(
            base64.urlsafe_b64decode(signature_segment + "=="),
            base64.urlsafe_b64decode(tampered.rsplit(".", maxsplit=1)[1] + "=="),
        )
        with self.assertRaises(SourceAgentCredentialError):
            verify_source_agent_credential(SIGNING_KEY, tampered, now=now)

    def test_expired_future_and_overlong_credentials_are_rejected(self) -> None:
        now = int(time.time())
        expired = claims(now=now - 3_601).model_copy(
            update={"expiresAt": now - 1}
        )
        with self.assertRaisesRegex(SourceAgentCredentialError, "expired"):
            issue_source_agent_credential(SIGNING_KEY, expired)

        future = claims(now=now + 301)
        with self.assertRaisesRegex(SourceAgentCredentialError, "not active"):
            issue_source_agent_credential(SIGNING_KEY, future)

        too_long = claims(now=now).model_copy(
            update={"expiresAt": now + 90 * 24 * 60 * 60 + 1}
        )
        with self.assertRaisesRegex(SourceAgentCredentialError, "lifetime"):
            issue_source_agent_credential(SIGNING_KEY, too_long)

    def test_duplicate_workspace_aliases_are_rejected(self) -> None:
        payload = claims().model_dump(mode="json")
        payload["workspaces"].append(
            {"repoAlias": "tos-main", "modules": ["shipping"]}
        )
        with self.assertRaises(ValueError):
            SourceAgentCredentialClaims.model_validate(payload)


class SourceAgentCredentialApiTests(unittest.TestCase):
    def _settings(self, *, environment: str = "server") -> Settings:
        return replace(
            Settings.from_env(),
            environment=environment,
            ingest_token="ingest-token",
            internal_token="internal-token",
            source_agent_token=SIGNING_KEY,
            ingest_source_system="tos",
        )

    def test_production_registration_can_only_narrow_signed_allowlist(self) -> None:
        token = issue_source_agent_credential(SIGNING_KEY, claims())
        headers = {"Authorization": f"Bearer {token}"}
        with TestClient(
            create_app(settings=self._settings(), store=MemoryEventStore())
        ) as client:
            accepted = client.post(
                "/v1/source-agents/register",
                headers=headers,
                json=registration(),
            )
            self.assertEqual(200, accepted.status_code, accepted.text)

            wrong_agent = client.post(
                "/v1/source-agents/register",
                headers=headers,
                json=registration(agent_id="luenthai-agent-b"),
            )
            self.assertEqual(403, wrong_agent.status_code)

            wrong_scope = client.post(
                "/v1/source-agents/register",
                headers=headers,
                json=registration(scope_id="tenant-b"),
            )
            self.assertEqual(403, wrong_scope.status_code)

            extra_module = client.post(
                "/v1/source-agents/register",
                headers=headers,
                json=registration(module="billing"),
            )
            self.assertEqual(403, extra_module.status_code)

            extra_binding = registration()
            extra_binding["bindings"].append(  # type: ignore[union-attr]
                {
                    "sourceSystem": "tos",
                    "environment": "server",
                    "scopeKind": "tenant",
                    "scopeId": "tenant-a",
                    "workspaces": [
                        {"repoAlias": "tos-main", "modules": ["identity"]}
                    ],
                }
            )
            widened = client.post(
                "/v1/source-agents/register",
                headers=headers,
                json=extra_binding,
            )
            self.assertEqual(403, widened.status_code)

    def test_production_root_token_is_not_a_client_bearer(self) -> None:
        with TestClient(
            create_app(settings=self._settings(), store=MemoryEventStore())
        ) as client:
            response = client.post(
                "/v1/source-agents/register",
                headers={"Authorization": f"Bearer {SIGNING_KEY}"},
                json=registration(),
            )
            self.assertEqual(401, response.status_code)

    def test_signed_identity_is_enforced_on_poll(self) -> None:
        token = issue_source_agent_credential(SIGNING_KEY, claims())
        headers = {"Authorization": f"Bearer {token}"}
        with TestClient(
            create_app(settings=self._settings(), store=MemoryEventStore())
        ) as client:
            self.assertEqual(
                200,
                client.post(
                    "/v1/source-agents/register",
                    headers=headers,
                    json=registration(),
                ).status_code,
            )
            denied = client.get(
                "/v1/source-investigations/poll",
                headers=headers,
                params={"agentId": "luenthai-agent-b", "waitSeconds": 0},
            )
            self.assertEqual(403, denied.status_code)
            allowed = client.get(
                "/v1/source-investigations/poll",
                headers=headers,
                params={"agentId": "luenthai-agent-a", "waitSeconds": 0},
            )
            self.assertEqual(200, allowed.status_code, allowed.text)

    def test_shared_root_token_remains_compatible_only_in_local_test(self) -> None:
        local_registration = registration()
        local_registration["bindings"][0]["environment"] = "local"  # type: ignore[index]
        with TestClient(
            create_app(settings=self._settings(environment="local"), store=MemoryEventStore())
        ) as client:
            response = client.post(
                "/v1/source-agents/register",
                headers={"Authorization": f"Bearer {SIGNING_KEY}"},
                json=local_registration,
            )
            self.assertEqual(200, response.status_code, response.text)


if __name__ == "__main__":
    unittest.main()
