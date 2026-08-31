from __future__ import annotations

import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from modules.run_observer_bridge import helper_token_identity as subject  # noqa: E402


ACTIVE_PAYLOAD = {
    "active": True,
    "tenantId": "61e7980c-6616-47ec-a8fc-83d44d33ae67",
    "userId": "9b37e26f-c98a-4f6e-850a-e2a21078306b",
    "username": "alice",
    "bindingId": "1f350278-ed47-4c64-849c-24a476e388cb",
    "deviceId": "91743e68-1072-45fd-8734-e0942687bbcd",
    "scopes": [subject.HELPER_POLL_SCOPE, subject.HELPER_EVIDENCE_SUBMIT_SCOPE],
    "expiresAt": (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat(),
}


class HelperTokenIdentityTests(unittest.TestCase):
    def test_active_identity_is_strictly_normalized(self) -> None:
        identity = subject._parse_active_identity(ACTIVE_PAYLOAD)

        self.assertEqual(identity.username, "alice")
        self.assertEqual(identity.device_id, ACTIVE_PAYLOAD["deviceId"])
        self.assertEqual(identity.scopes, tuple(ACTIVE_PAYLOAD["scopes"]))

    def test_revoked_and_expired_tokens_are_rejected(self) -> None:
        with self.assertRaisesRegex(Exception, "已失效或被撤销") as revoked:
            subject._parse_active_identity({"active": False, "scopes": []})
        self.assertEqual(revoked.exception.status_code, 401)

        expired = {
            **ACTIVE_PAYLOAD,
            "expiresAt": (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat(),
        }
        with self.assertRaisesRegex(Exception, "无效响应") as invalid:
            subject._parse_active_identity(expired)
        self.assertEqual(invalid.exception.status_code, 503)

    def test_malformed_claims_never_become_a_partial_identity(self) -> None:
        for replacement in (
            {"tenantId": "not-a-uuid"},
            {"username": ""},
            {"scopes": [subject.HELPER_POLL_SCOPE, "INVALID SCOPE"]},
            {"bindingId": "91743e68-1072-45fd-8734-e0942687bbc"},
        ):
            with self.subTest(replacement=replacement):
                with self.assertRaisesRegex(Exception, "无效响应"):
                    subject._parse_active_identity({**ACTIVE_PAYLOAD, **replacement})

    def test_portal_bearer_is_not_accepted_on_helper_channel(self) -> None:
        app = FastAPI()

        @app.get("/helper")
        async def helper_only(
            identity: subject.HelperIdentity = Depends(subject.require_helper_identity),
        ) -> dict[str, str]:
            return {"deviceId": identity.device_id}

        with (
            TestClient(app) as client,
            patch.object(subject, "introspect_helper_token", new=AsyncMock()) as introspect,
        ):
            response = client.get(
                "/helper", headers={"Authorization": "Bearer portal-session-token"}
            )

        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.headers.get("www-authenticate"), "Helper")
        introspect.assert_not_awaited()

    def test_helper_scheme_passes_only_opaque_token_to_introspection(self) -> None:
        identity = subject._parse_active_identity(ACTIVE_PAYLOAD)
        app = FastAPI()

        @app.get("/helper")
        async def helper_only(
            current: subject.HelperIdentity = Depends(subject.require_helper_identity),
        ) -> dict[str, str]:
            return {"deviceId": current.device_id}

        token = "opaque_device_token_1234567890"
        with (
            TestClient(app) as client,
            patch.object(
                subject,
                "introspect_helper_token",
                new=AsyncMock(return_value=identity),
            ) as introspect,
        ):
            response = client.get(
                "/helper", headers={"Authorization": f"Helper {token}"}
            )

        self.assertEqual(response.status_code, 200)
        introspect.assert_awaited_once_with(token)


if __name__ == "__main__":
    unittest.main()
