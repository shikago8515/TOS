import unittest
from unittest.mock import patch

from fastapi import HTTPException

from api import automation_storage_api
from api.automation_storage_api import ShippingAttemptPayload, ShippingCheckpointPayload
from utils.automation_checkpoint_capability import (
    AutomationCheckpointCapabilityError,
    issue_automation_checkpoint_capability,
    verify_automation_checkpoint_capability,
)
from utils.request_identity import DataScope


SIGNING_KEY = "checkpoint-test-signing-key-32-bytes-minimum"
OWNER_SCOPE = DataScope(
    tenant_id="11111111-1111-1111-1111-111111111111",
    user_id="22222222-2222-2222-2222-222222222222",
    username="owner@example.com",
    permissions=("tos.portal.use",),
    visibility="owner",
)


class AutomationCheckpointCapabilityTests(unittest.TestCase):
    def issue(self, *, now=1_800_000_000, run_id="run-1"):
        return issue_automation_checkpoint_capability(
            SIGNING_KEY,
            automation_id="shipping-automation",
            batch_id="batch-1",
            attempt_id="attempt-1",
            run_id=run_id,
            tenant_id=OWNER_SCOPE.tenant_id,
            user_id=OWNER_SCOPE.user_id,
            username=OWNER_SCOPE.username,
            visibility=OWNER_SCOPE.visibility,
            now=now,
        )

    def test_capability_is_owner_scoped_and_expires_after_twelve_hours(self):
        token, issued = self.issue()

        verified = verify_automation_checkpoint_capability(
            SIGNING_KEY,
            token,
            now=issued.issued_at + 1,
        )

        self.assertEqual(verified.batch_id, "batch-1")
        self.assertEqual(verified.attempt_id, "attempt-1")
        self.assertEqual(verified.user_id, OWNER_SCOPE.user_id)
        self.assertEqual(verified.expires_at - verified.issued_at, 12 * 60 * 60)

    def test_capability_rejects_tampering_and_expiry(self):
        token, issued = self.issue()
        prefix, payload, signature = token.split(".")
        tampered_payload = ("A" if payload[0] != "A" else "B") + payload[1:]
        tampered = ".".join((prefix, tampered_payload, signature))

        with self.assertRaises(AutomationCheckpointCapabilityError):
            verify_automation_checkpoint_capability(SIGNING_KEY, tampered)
        with self.assertRaises(AutomationCheckpointCapabilityError):
            verify_automation_checkpoint_capability(
                SIGNING_KEY,
                token,
                now=issued.expires_at,
            )

    def test_executor_route_reconstructs_only_the_signed_owner_scope(self):
        token, issued = self.issue()
        payload = ShippingCheckpointPayload(
            runId="run-1",
            attemptId="attempt-1",
            status="running",
            checkpoint={"totalCount": 1},
        )
        expected_response = {"ok": True, "batch": {"batchId": "batch-1"}}

        with (
            patch.object(
                automation_storage_api,
                "resolve_automation_checkpoint_signing_key",
                return_value=SIGNING_KEY,
            ),
            patch.object(
                automation_storage_api,
                "verify_automation_checkpoint_capability",
                return_value=issued,
            ),
            patch.object(
                automation_storage_api,
                "_write_shipping_checkpoint",
                return_value=expected_response,
            ) as write_checkpoint,
        ):
            response = automation_storage_api.write_shipping_executor_checkpoint(
                "shipping-automation",
                "batch-1",
                payload,
                checkpoint_token=token,
            )

        self.assertEqual(response, expected_response)
        scope = write_checkpoint.call_args.kwargs["scope"]
        self.assertEqual(scope.visibility, "owner")
        self.assertEqual(scope.tenant_id, OWNER_SCOPE.tenant_id)
        self.assertEqual(scope.user_id, OWNER_SCOPE.user_id)

    def test_authenticated_attempt_returns_a_batch_bound_capability(self):
        batch = {
            "batch_id": "batch-1",
            "automation_id": "shipping-automation",
            "run_id": "run-1",
            "status": "running",
            "checkpoint_json": "{}",
        }

        def create_attempt(record, *, scope):
            self.assertEqual(scope.user_id, OWNER_SCOPE.user_id)
            return {
                **record,
                "created_at": None,
                "updated_at": None,
            }

        with (
            patch.object(
                automation_storage_api,
                "_require_shipping_batch",
                return_value=batch,
            ),
            patch.object(
                automation_storage_api,
                "create_automation_batch_attempt",
                side_effect=create_attempt,
            ),
            patch.object(
                automation_storage_api,
                "resolve_automation_checkpoint_signing_key",
                return_value=SIGNING_KEY,
            ),
        ):
            response = automation_storage_api.create_shipping_batch_attempt(
                "shipping-automation",
                "batch-1",
                ShippingAttemptPayload(runId="run-1", mode="new"),
                scope=OWNER_SCOPE,
            )

        attempt = response["attempt"]
        self.assertTrue(attempt["checkpointToken"].startswith("toscp1."))
        self.assertEqual(
            attempt["checkpointPath"],
            "/api/automation-executor/shipping-automation/batches/batch-1/checkpoint",
        )
        claims = verify_automation_checkpoint_capability(
            SIGNING_KEY,
            attempt["checkpointToken"],
        )
        self.assertEqual(claims.batch_id, "batch-1")
        self.assertEqual(claims.attempt_id, attempt["attemptId"])
        self.assertEqual(claims.run_id, "run-1")

    def test_executor_route_rejects_missing_or_wrongly_bound_capability(self):
        token, issued = self.issue()
        payload = ShippingCheckpointPayload(
            runId="wrong-run",
            attemptId="attempt-1",
            status="running",
        )

        with patch.object(
            automation_storage_api,
            "resolve_automation_checkpoint_signing_key",
            return_value=SIGNING_KEY,
        ):
            with self.assertRaises(HTTPException) as missing:
                automation_storage_api.write_shipping_executor_checkpoint(
                    "shipping-automation",
                    "batch-1",
                    payload,
                    checkpoint_token="",
                )
            self.assertEqual(missing.exception.status_code, 401)

        with (
            patch.object(
                automation_storage_api,
                "resolve_automation_checkpoint_signing_key",
                return_value=SIGNING_KEY,
            ),
            patch.object(
                automation_storage_api,
                "verify_automation_checkpoint_capability",
                return_value=issued,
            ),
            self.assertRaises(HTTPException) as mismatch,
        ):
            automation_storage_api.write_shipping_executor_checkpoint(
                "shipping-automation",
                "batch-1",
                payload,
                checkpoint_token=token,
            )
        self.assertEqual(mismatch.exception.status_code, 403)


if __name__ == "__main__":
    unittest.main()
