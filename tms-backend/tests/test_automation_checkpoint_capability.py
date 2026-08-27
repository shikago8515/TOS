import base64
import hashlib
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from api import automation_storage_api
from api.automation_storage_api import (
    ShippingAttemptPayload,
    ShippingCheckpointPayload,
    ShippingScheduleCapabilityPayload,
    ShippingScheduledRunPayload,
)
from utils.automation_checkpoint_capability import (
    AutomationCheckpointCapabilityError,
    issue_automation_checkpoint_capability,
    issue_automation_schedule_capability,
    verify_automation_checkpoint_capability,
    verify_automation_schedule_capability,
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

    def test_schedule_capability_is_bound_to_plan_source_and_owner(self):
        source_sha256 = hashlib.sha256(b"scheduled workbook").hexdigest()
        token, issued = issue_automation_schedule_capability(
            SIGNING_KEY,
            automation_id="xinlongtai-shipping-automation",
            schedule_id="schedule-1",
            source_file_sha256=source_sha256,
            tenant_id=OWNER_SCOPE.tenant_id,
            user_id=OWNER_SCOPE.user_id,
            username=OWNER_SCOPE.username,
            visibility=OWNER_SCOPE.visibility,
            now=1_800_000_000,
        )

        verified = verify_automation_schedule_capability(
            SIGNING_KEY,
            token,
            now=issued.issued_at + 1,
        )
        self.assertEqual(verified.schedule_id, "schedule-1")
        self.assertEqual(verified.source_file_sha256, source_sha256)
        self.assertEqual(verified.user_id, OWNER_SCOPE.user_id)
        self.assertEqual(verified.expires_at - verified.issued_at, 365 * 24 * 60 * 60)

    def test_schedule_capability_hashes_the_uploaded_workbook_on_the_backend(self):
        source = b"scheduled workbook from an insecure HTTP page"
        payload = ShippingScheduleCapabilityPayload(
            scheduleId="schedule-http-1",
            sourceFileName="shipping.xlsx",
            sourceFileBase64=base64.b64encode(source).decode("ascii"),
        )
        with patch.object(
            automation_storage_api,
            "resolve_automation_checkpoint_signing_key",
            return_value=SIGNING_KEY,
        ):
            response = automation_storage_api.create_shipping_scheduled_run_capability(
                "xinlongtai-shipping-automation",
                payload,
                scope=OWNER_SCOPE,
            )

        token = response["scheduledRun"]["capabilityToken"]
        claims = verify_automation_schedule_capability(SIGNING_KEY, token)
        self.assertEqual(claims.schedule_id, "schedule-http-1")
        self.assertEqual(claims.source_file_sha256, hashlib.sha256(source).hexdigest())

    def test_scheduled_run_creates_deterministic_beijing_run_batch_attempt(self):
        source = b"scheduled workbook"
        source_sha256 = hashlib.sha256(source).hexdigest()
        schedule_token, schedule_claims = issue_automation_schedule_capability(
            SIGNING_KEY,
            automation_id="xinlongtai-shipping-automation",
            schedule_id="schedule-1",
            source_file_sha256=source_sha256,
            tenant_id=OWNER_SCOPE.tenant_id,
            user_id=OWNER_SCOPE.user_id,
            username=OWNER_SCOPE.username,
            visibility=OWNER_SCOPE.visibility,
        )
        payload = ShippingScheduledRunPayload(
            scheduleId="schedule-1",
            executionId="execution-1",
            scheduleName="nightly YUEN TAI",
            sourceFileName="shipping.xlsx",
            sourceFileBase64=base64.b64encode(source).decode("ascii"),
        )
        created_ids = {}

        def create_run(record, *, scope):
            created_ids["run"] = record["run_id"]
            return {**record, "created_at": None, "updated_at": None}

        def create_batch(*_args, **kwargs):
            created_ids["batch"] = kwargs["batch_id"]
            return {
                "row": {
                    "batch_id": kwargs["batch_id"],
                    "automation_id": "xinlongtai-shipping-automation",
                    "run_id": kwargs["run_id"],
                    "status": "pending",
                    "checkpoint_json": "{}",
                    "source_file_json": "{}",
                    "created_at": None,
                    "updated_at": None,
                },
                "source_file": {},
                "file_row": None,
            }

        def create_attempt(record, *, scope):
            created_ids["attempt"] = record["attempt_id"]
            return {**record, "created_at": None, "updated_at": None}

        with (
            patch.object(
                automation_storage_api,
                "resolve_automation_checkpoint_signing_key",
                return_value=SIGNING_KEY,
            ),
            patch.object(
                automation_storage_api,
                "verify_automation_schedule_capability",
                return_value=schedule_claims,
            ),
            patch.object(automation_storage_api, "create_automation_run", side_effect=create_run),
            patch.object(
                automation_storage_api,
                "_create_shipping_batch_from_bytes",
                side_effect=create_batch,
            ),
            patch.object(
                automation_storage_api,
                "create_automation_batch_attempt",
                side_effect=create_attempt,
            ),
        ):
            response = automation_storage_api.create_shipping_scheduled_run(
                "xinlongtai-shipping-automation",
                payload,
                schedule_token=schedule_token,
            )

        self.assertTrue(created_ids["run"].startswith("scheduled-"))
        self.assertIn("-scheduled-", created_ids["batch"])
        self.assertIn("-attempt-", created_ids["attempt"])
        self.assertEqual(response["attempt"]["checkpointToken"].split(".")[0], "toscp1")
        self.assertTrue(response["attempt"]["checkpointPath"].endswith("/checkpoint"))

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
