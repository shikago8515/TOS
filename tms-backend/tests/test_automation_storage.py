import os
import base64
import json
import tempfile
import unittest
from contextlib import ExitStack
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException, Request
from openpyxl import load_workbook

from api import automation_storage_api
from utils import credential_crypto, minio_storage, mysql_store
from utils.credential_crypto import decrypt_secret, encrypt_secret
from utils.mysql_store import SCHEMA_DDL
from utils.request_identity import DataScope, RequestIdentity
from api.automation_storage_api import (
    PackingListCheckpointFilePayload,
    PackingListCheckpointPayload,
    RunFilePayload,
    RunUpdatePayload,
    ShippingCheckpointPayload,
    TicketOwnerAttemptPayload,
    TicketOwnerCheckpointPayload,
    TicketOwnerInterruptPayload,
    _attachment_content_disposition,
    _credential_lookup_ids,
    _normalize_account_key,
    _run_file_payload,
    _store_remote_result_file,
    _template_payload,
)
from scripts.seed_automation_templates import AUTOMATION_TEMPLATES, read_template_content


class AutomationStorageTests(unittest.TestCase):
    def test_ticket_owner_database_result_is_compact_but_keeps_summary(self):
        result = {
            "ok": True,
            "loginSuccess": True,
            "message": "done",
            "workflowResult": {
                "rowCount": 1166,
                "attemptedTicketCount": 1161,
                "failedTicketCount": 6,
                "selectedTaskTypes": ["Provide Feedback", "Handle Request"],
                "candidateCoverage": {
                    "complete": True,
                    "discoveredCount": 1223,
                    "candidateCount": 1161,
                    "ignoredTaskCount": 62,
                },
                "rows": [{"payload": "x" * 10000} for _ in range(50)],
                "ticketResults": [{"payload": "y" * 10000} for _ in range(50)],
            },
        }

        compact = automation_storage_api.compact_ticket_owner_database_result(result)

        self.assertTrue(compact["resultArchived"])
        self.assertEqual(compact["resultSummary"]["rowCount"], 1166)
        self.assertEqual(compact["resultSummary"]["attemptedTicketCount"], 1161)
        self.assertEqual(compact["resultSummary"]["failedTicketCount"], 6)
        self.assertEqual(
            compact["resultSummary"]["candidateCoverage"]["discoveredCount"],
            1223,
        )
        self.assertLess(len(json.dumps(compact)), 5000)
        self.assertNotIn("workflowResult", compact)

    def test_schema_contains_new_tos_business_tables(self):
        schema_text = "\n".join(SCHEMA_DDL)

        self.assertIn("tos_people", schema_text)
        self.assertIn("tos_modules", schema_text)
        self.assertIn("tos_activity_records", schema_text)
        self.assertIn("tos_activity_files", schema_text)
        self.assertIn("tos_module_templates", schema_text)
        self.assertIn("tos_login_accounts", schema_text)
        self.assertIn("tos_release_records", schema_text)
        self.assertNotIn("CREATE TABLE IF NOT EXISTS automation_runs", schema_text)
        self.assertNotIn("CREATE TABLE IF NOT EXISTS excel_templates", schema_text)

    def test_list_automation_batches_can_use_lightweight_columns(self):
        executed_sql: list[str] = []

        class CursorContext:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def execute(self, sql, _params=()):
                executed_sql.append(sql)

            def fetchall(self):
                return []

        class ConnectionContext:
            def __enter__(self):
                return SimpleNamespace(cursor=lambda: CursorContext())

            def __exit__(self, *_args):
                return False

        with patch.object(mysql_store, "ensure_schema"), \
             patch.object(mysql_store, "mysql_connection", return_value=ConnectionContext()):
            rows = mysql_store.list_automation_batches(
                "packing-list-auto-download",
                limit=20,
                include_payloads=False,
            )

        self.assertEqual(rows, [])
        self.assertEqual(len(executed_sql), 1)
        sql = executed_sql[0].lower()
        self.assertNotIn("checkpoint_json", sql)
        self.assertNotIn("source_file_json", sql)
        self.assertIn("total_count", sql)

    def test_get_automation_run_file_returns_owning_automation_id(self):
        executed_sql: list[str] = []
        cursor = MagicMock()
        cursor.fetchone.return_value = {
            "id": 11,
            "automation_id": "ticket-owner-statistics",
        }

        def capture_execute(sql, _params=()):
            executed_sql.append(str(sql))

        cursor.execute.side_effect = capture_execute
        connection = MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        connection_context = MagicMock()
        connection_context.__enter__.return_value = connection

        with patch.object(mysql_store, "ensure_schema"), patch.object(
            mysql_store,
            "mysql_connection",
            return_value=connection_context,
        ):
            row = mysql_store.get_automation_run_file(11)

        self.assertEqual(row["automation_id"], "ticket-owner-statistics")
        self.assertEqual(len(executed_sql), 1)
        self.assertIn(
            "coalesce(ar.module_id, ab.automation_id) as automation_id",
            " ".join(executed_sql[0].lower().split()),
        )

    def test_attempt_id_cannot_be_rebound_to_another_batch(self):
        cursor = MagicMock()
        cursor.fetchone.side_effect = [
            {"batch_id": "batch-owned"},
            {"batch_id": "batch-other"},
        ]
        connection = MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        connection_context = MagicMock()
        connection_context.__enter__.return_value = connection
        scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="owner@example.com",
            permissions=("tos.portal.use",),
            visibility="owner",
        )

        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(mysql_store, "mysql_connection", return_value=connection_context),
            self.assertRaises(PermissionError),
        ):
            mysql_store.create_automation_batch_attempt(
                {
                    "attempt_id": "attempt-collision",
                    "batch_id": "batch-owned",
                    "run_id": "run-owned",
                },
                scope=scope,
            )

        executed = [str(call.args[0]).upper() for call in cursor.execute.call_args_list]
        self.assertFalse(any("INSERT INTO TOS_AUTOMATION_BATCH_ATTEMPTS" in sql for sql in executed))

    def test_checkpoint_file_can_use_an_owned_batch_as_its_scoped_parent(self):
        cursor = MagicMock()
        cursor.lastrowid = 91
        cursor.fetchone.side_effect = [
            None,
            None,
            {"batch_id": "batch-owned"},
            {
                "id": 91,
                "run_id": "batch-owned",
                "file_role": "result_file",
                "bucket": "test-bucket",
                "object_key": "checkpoint/result.pdf",
            },
        ]
        connection = MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        connection_context = MagicMock()
        connection_context.__enter__.return_value = connection
        scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="owner@example.com",
            permissions=("tos.portal.use",),
            visibility="owner",
        )

        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(mysql_store, "mysql_connection", return_value=connection_context),
        ):
            row = mysql_store.insert_automation_run_file(
                {
                    "run_id": "batch-owned",
                    "file_role": "result_file",
                    "bucket": "test-bucket",
                    "object_key": "checkpoint/result.pdf",
                    "original_filename": "result.pdf",
                    "content_type": "application/pdf",
                    "file_size": 128,
                    "sha256": "a" * 64,
                },
                scope=scope,
            )

        self.assertEqual(row["id"], 91)
        executed = [str(call.args[0]).upper() for call in cursor.execute.call_args_list]
        self.assertTrue(any("FROM TOS_AUTOMATION_BATCHES" in sql for sql in executed))
        self.assertTrue(any("INSERT INTO TOS_ACTIVITY_FILES" in sql for sql in executed))

    def test_checkpoint_file_rejects_an_unowned_batch_parent(self):
        cursor = MagicMock()
        cursor.fetchone.side_effect = [None, None, None]
        connection = MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        connection_context = MagicMock()
        connection_context.__enter__.return_value = connection
        scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="owner@example.com",
            permissions=("tos.portal.use",),
            visibility="owner",
        )

        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(mysql_store, "mysql_connection", return_value=connection_context),
            self.assertRaises(ValueError),
        ):
            mysql_store.insert_automation_run_file(
                {
                    "run_id": "batch-other",
                    "file_role": "result_file",
                    "bucket": "test-bucket",
                    "object_key": "checkpoint/result.pdf",
                },
                scope=scope,
            )

        executed = [str(call.args[0]).upper() for call in cursor.execute.call_args_list]
        self.assertFalse(any("INSERT INTO TOS_ACTIVITY_FILES" in sql for sql in executed))

    def test_latest_packing_list_batch_only_loads_full_resumable_batch(self):
        lightweight_rows = [
            {
                "batch_id": "completed-batch",
                "automation_id": "packing-list-auto-download",
                "module_id": "packing-list-auto-download",
                "run_id": "run-1",
                "batch_name": "done",
                "source_file_name": "done.xlsx",
                "source_file_sha256": "",
                "status": "success",
                "message": "",
                "total_count": 1,
                "completed_count": 1,
                "failed_count": 0,
                "pending_count": 0,
                "bucket": "tos-packing-list-auto-download",
                "object_prefix": "",
                "created_at": datetime(2026, 7, 1, 8, 0, 0),
                "updated_at": datetime(2026, 7, 1, 8, 0, 0),
            },
            {
                "batch_id": "resumable-batch",
                "automation_id": "packing-list-auto-download",
                "module_id": "packing-list-auto-download",
                "run_id": "run-2",
                "batch_name": "pending",
                "source_file_name": "pending.xlsx",
                "source_file_sha256": "",
                "status": "pending",
                "message": "",
                "total_count": 10,
                "completed_count": 3,
                "failed_count": 0,
                "pending_count": 7,
                "bucket": "tos-packing-list-auto-download",
                "object_prefix": "",
                "created_at": datetime(2026, 7, 1, 9, 0, 0),
                "updated_at": datetime(2026, 7, 1, 9, 0, 0),
            },
        ]
        full_row = packing_list_batch_row({
            **lightweight_rows[1],
            "source_file": {"downloadPath": "/download/source.xlsx"},
            "checkpoint": {"items": [{"no": "NO-001", "status": "pending"}]},
        })

        with patch.object(automation_storage_api, "list_automation_batches", return_value=lightweight_rows) as list_batches, \
             patch.object(automation_storage_api, "get_automation_batch", return_value=full_row) as get_batch:
            response = automation_storage_api.read_latest_packing_list_batch()

        list_batches.assert_called_once_with(
            "packing-list-auto-download",
            limit=20,
            include_payloads=False,
        )
        get_batch.assert_called_once_with("resumable-batch")
        self.assertEqual(response["batch"]["batchId"], "resumable-batch")
        self.assertEqual(response["batch"]["checkpoint"]["items"][0]["no"], "NO-001")

    def test_credentials_encrypt_and_decrypt_with_local_key_file(self):
        original_key_file = os.environ.get(credential_crypto.CREDENTIAL_KEY_FILE_ENV)
        original_key = os.environ.get(credential_crypto.CREDENTIAL_KEY_ENV)
        try:
            os.environ.pop(credential_crypto.CREDENTIAL_KEY_ENV, None)
            with tempfile.TemporaryDirectory() as temp_dir:
                key_file = Path(temp_dir) / "credential.key"
                os.environ[credential_crypto.CREDENTIAL_KEY_FILE_ENV] = str(key_file)

                encrypted = encrypt_secret("plain-password")

                self.assertNotEqual(encrypted, "plain-password")
                self.assertEqual(decrypt_secret(encrypted), "plain-password")
                self.assertTrue(key_file.exists())
        finally:
            restore_env(credential_crypto.CREDENTIAL_KEY_FILE_ENV, original_key_file)
            restore_env(credential_crypto.CREDENTIAL_KEY_ENV, original_key)

    def test_required_credential_key_file_is_never_generated_silently(self):
        original_key_file = os.environ.get(credential_crypto.CREDENTIAL_KEY_FILE_ENV)
        original_key = os.environ.get(credential_crypto.CREDENTIAL_KEY_ENV)
        original_required = os.environ.get(credential_crypto.CREDENTIAL_KEY_REQUIRED_ENV)
        try:
            os.environ.pop(credential_crypto.CREDENTIAL_KEY_ENV, None)
            with tempfile.TemporaryDirectory() as temp_dir:
                key_file = Path(temp_dir) / "missing.key"
                os.environ[credential_crypto.CREDENTIAL_KEY_FILE_ENV] = str(key_file)
                os.environ[credential_crypto.CREDENTIAL_KEY_REQUIRED_ENV] = "1"

                with self.assertRaises(FileNotFoundError):
                    encrypt_secret("must-not-be-written")

                self.assertFalse(key_file.exists())
        finally:
            restore_env(credential_crypto.CREDENTIAL_KEY_FILE_ENV, original_key_file)
            restore_env(credential_crypto.CREDENTIAL_KEY_ENV, original_key)
            restore_env(credential_crypto.CREDENTIAL_KEY_REQUIRED_ENV, original_required)

    def test_public_credential_payload_reports_safe_password_status_without_plaintext(self):
        row = {
            "username": "safe-user",
            "password_ciphertext": "ciphertext",
        }
        with patch.object(automation_storage_api, "decrypt_secret", return_value="plain-password"):
            payload = automation_storage_api._credential_public_payload(
                "shipping-automation",
                "default",
                row,
            )

        self.assertEqual(payload["credentialStatus"], "ready")
        self.assertTrue(payload["passwordAvailable"])
        self.assertNotIn("password", payload)
        self.assertNotIn("password_ciphertext", payload)

    def test_public_credential_payload_reports_unreadable_ciphertext(self):
        row = {
            "username": "safe-user",
            "password_ciphertext": "bad-ciphertext",
        }
        with patch.object(automation_storage_api, "decrypt_secret", side_effect=ValueError("wrong key")):
            payload = automation_storage_api._credential_public_payload(
                "shipping-automation",
                "default",
                row,
            )

        self.assertEqual(payload["credentialStatus"], "unreadable")
        self.assertFalse(payload["passwordAvailable"])

    def test_saving_existing_profile_with_blank_password_keeps_ciphertext(self):
        existing = {
            "username": "old-user",
            "password_ciphertext": "existing-ciphertext",
        }
        saved_row = {
            "username": "new-user",
            "password_ciphertext": "existing-ciphertext",
        }
        payload = automation_storage_api.CredentialPayload(
            username="new-user",
            password="",
            accountKey="default",
        )
        with patch.object(automation_storage_api, "get_automation_credentials", return_value=existing), \
             patch.object(automation_storage_api, "decrypt_secret", return_value="plain-password"), \
             patch.object(automation_storage_api, "upsert_automation_credentials", return_value=saved_row) as upsert:
            response = automation_storage_api.save_credentials("shipping-automation", payload)

        upsert.assert_called_once_with(
            "shipping-automation",
            "default",
            "new-user",
            "existing-ciphertext",
        )
        self.assertEqual(response["credentialStatus"], "ready")

    def test_saving_new_profile_with_blank_password_is_rejected(self):
        payload = automation_storage_api.CredentialPayload(
            username="new-user",
            password="",
            accountKey="default",
        )
        with patch.object(automation_storage_api, "get_automation_credentials", return_value=None):
            with self.assertRaises(HTTPException) as context:
                automation_storage_api.save_credentials("shipping-automation", payload)

        self.assertEqual(context.exception.status_code, 400)

    def test_xinlongtai_shipping_template_is_registered_from_source_file(self):
        template = next(
            item for item in AUTOMATION_TEMPLATES
            if item["module_id"] == "xinlongtai-shipping-automation"
        )

        content = read_template_content(template)

        self.assertEqual(template["filename"], "新龙泰-shipping-自动化模板.XLS")
        self.assertGreater(len(content), 0)

    def test_wandai_shipping_template_is_registered_from_source_file(self):
        template = next(
            item for item in AUTOMATION_TEMPLATES
            if item["module_id"] == "shipping-automation"
        )

        content = read_template_content(template)

        self.assertEqual(template["filename"], "万代-shipping-自动化模板.xlsx")
        self.assertEqual(template["display_name"], "万代 Shipping 自动化 Excel 模板")
        self.assertGreater(len(content), 0)

    def test_sample_automation_starts_from_an_independent_vent_template_record(self):
        vent_template = next(
            item for item in AUTOMATION_TEMPLATES
            if item["module_id"] == "shipping-automation"
        )
        sample_template = next(
            item for item in AUTOMATION_TEMPLATES
            if item["module_id"] == "dispatch-automation"
        )

        self.assertEqual(sample_template["template_key"], "default")
        self.assertEqual(sample_template["source_path"], vent_template["source_path"])
        self.assertEqual(read_template_content(sample_template), read_template_content(vent_template))

    def test_template_download_header_supports_chinese_filename(self):
        header = _attachment_content_disposition("新龙泰-shipping-自动化模板.XLS")

        self.assertIn('filename="', header)
        self.assertIn("filename*=UTF-8''", header)
        self.assertIn("%E6%96%B0%E9%BE%99%E6%B3%B0", header)

    def test_template_download_reports_missing_minio_object(self):
        class MissingObjectError(Exception):
            code = "NoSuchKey"

        row = {
            "bucket": "tos-templates",
            "object_key": "templates/missing.xlsx",
            "original_filename": "template.xlsx",
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }
        with patch.object(automation_storage_api, "get_excel_template", return_value=row), \
             patch.object(automation_storage_api, "get_object_response", side_effect=MissingObjectError()):
            with self.assertRaises(automation_storage_api.HTTPException) as context:
                automation_storage_api.download_template(1)

        self.assertEqual(context.exception.status_code, 404)
        self.assertIn("模板文件不存在", context.exception.detail)

    def test_template_download_reports_storage_unavailable(self):
        row = {
            "bucket": "tos-templates",
            "object_key": "templates/template.xlsx",
            "original_filename": "template.xlsx",
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }
        with patch.object(automation_storage_api, "get_excel_template", return_value=row), \
             patch.object(automation_storage_api, "get_object_response", side_effect=RuntimeError("storage down")):
            with self.assertRaises(automation_storage_api.HTTPException) as context:
                automation_storage_api.download_template(1)

        self.assertEqual(context.exception.status_code, 503)
        self.assertIn("MinIO", context.exception.detail)

    def test_automation_credentials_are_isolated_by_page(self):
        lookup_ids = _credential_lookup_ids("shipping-automation-demo")
        released_bulk_lookup_ids = _credential_lookup_ids("shipping-automation-2")
        packing_list_lookup_ids = _credential_lookup_ids("packing-list-auto-download")

        self.assertEqual(lookup_ids, ["shipping-automation-demo"])
        self.assertEqual(released_bulk_lookup_ids, ["shipping-automation-2"])
        self.assertEqual(packing_list_lookup_ids, ["packing-list-auto-download"])

    def test_resolve_credentials_does_not_fallback_to_another_page(self):
        rows = {
            "packing-list-auto-download": {
                "account_key": "default",
                "username": "broken-user",
                "password_ciphertext": "bad-ciphertext",
            },
            "po-auto-download": {
                "account_key": "default",
                "username": "shared-user",
                "password_ciphertext": "good-ciphertext",
            },
        }
        lookup_calls: list[tuple[str, str]] = []

        def fake_decrypt_secret(ciphertext):
            if ciphertext == "bad-ciphertext":
                raise ValueError("wrong key")
            return "plain-password"

        def fake_get_automation_credentials(automation_id, account_key):
            lookup_calls.append((automation_id, account_key))
            return rows.get(automation_id)

        with patch.object(
            automation_storage_api,
            "get_automation_credentials",
            side_effect=fake_get_automation_credentials,
        ), \
             patch.object(automation_storage_api, "decrypt_secret", side_effect=fake_decrypt_secret):
            with self.assertRaises(automation_storage_api.HTTPException) as context:
                automation_storage_api.resolve_credentials(
                    "packing-list-auto-download",
                    accountKey="default",
                )

        self.assertEqual(context.exception.status_code, 409)
        self.assertEqual(lookup_calls, [("packing-list-auto-download", "default")])

    def test_microsoft_credentials_are_isolated_by_page(self):
        lookup_ids = _credential_lookup_ids("ticket-owner-statistics")
        microsoft_lookup_ids = _credential_lookup_ids("microsoft-login-n8n")

        self.assertEqual(lookup_ids, ["ticket-owner-statistics"])
        self.assertEqual(microsoft_lookup_ids, ["microsoft-login-n8n"])

    def test_credential_account_key_is_normalized_for_saved_profiles(self):
        self.assertEqual(_normalize_account_key("  Lily  "), "Lily")
        self.assertEqual(_normalize_account_key(""), "default")
        self.assertEqual(len(_normalize_account_key("x" * 160)), 120)

    def test_create_run_continues_when_source_file_storage_is_unavailable(self):
        row = build_run_row("run-1")

        with patch.object(automation_storage_api, "create_automation_run", return_value=row), \
             patch.object(
                 automation_storage_api,
                 "_store_upload_file",
                 new=AsyncMock(side_effect=RuntimeError("storage backend detail")),
             ):
            response = run_async(automation_storage_api.create_run(
                automation_id="infornexus-auto-add",
                module_id="",
                run_name="debug",
                message="started",
                source_file=SimpleNamespace(filename="source.xlsx"),
            ))

        self.assertTrue(response["ok"])
        self.assertEqual(response["run"]["runId"], "run-1")
        self.assertEqual(response["files"], [])
        self.assertEqual(len(response["warnings"]), 1)
        self.assertNotIn("storage backend detail", response["warnings"][0])

    def test_finish_run_updates_status_when_result_file_storage_is_unavailable(self):
        existing_row = build_run_row("run-2", status="running")
        updated_row = build_run_row("run-2", status="failed", message="executor failed")
        payload = RunUpdatePayload(
            status="failed",
            message="executor failed",
            result={"ok": False, "message": "executor failed"},
            resultFiles=[],
        )

        with patch.object(automation_storage_api, "get_automation_run", return_value=existing_row), \
             patch.object(automation_storage_api, "update_automation_run", return_value=updated_row), \
             patch.object(
                 automation_storage_api,
                 "_store_result_json",
                 side_effect=RuntimeError("storage backend detail"),
             ):
            response = run_async(automation_storage_api.finish_run("run-2", payload))

        self.assertTrue(response["ok"])
        self.assertEqual(response["run"]["status"], "failed")
        self.assertEqual(response["files"], [])
        self.assertEqual(len(response["warnings"]), 1)
        self.assertNotIn("storage backend detail", response["warnings"][0])

    def test_result_file_can_be_stored_from_base64_content(self):
        payload = RunFilePayload(
            url="http://127.0.0.1:3002/artifacts/result.xlsx",
            fileName="Ticket ownership.xlsx",
            fileRole="result_excel",
            contentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            contentBase64=base64.b64encode(b"excel-bytes").decode("ascii"),
        )
        inserted_row = {
            "id": 12,
            "run_id": "run-12",
            "file_role": "result_excel",
            "bucket": "tos-results",
            "object_key": "results/ticket-owner-statistics/run-12/result.xlsx",
            "original_filename": "Ticket ownership.xlsx",
            "content_type": payload.contentType,
            "file_size": len(b"excel-bytes"),
            "sha256": "c" * 64,
            "created_at": datetime(2026, 6, 29, 12, 0, 0),
        }

        with patch.object(automation_storage_api, "get_minio_bucket", return_value="tos-results"), \
             patch.object(automation_storage_api, "build_object_key", return_value=inserted_row["object_key"]), \
             patch.object(automation_storage_api, "put_object_bytes", return_value={
                 "file_size": len(b"excel-bytes"),
                 "sha256": "c" * 64,
             }) as put_object, \
             patch.object(automation_storage_api, "download_url_bytes") as download_url, \
             patch.object(automation_storage_api, "insert_automation_run_file", return_value=inserted_row):
            row = _store_remote_result_file("run-12", "ticket-owner-statistics", payload)

        self.assertEqual(row["id"], 12)
        put_object.assert_called_once()
        self.assertEqual(put_object.call_args.kwargs["content"], b"excel-bytes")
        download_url.assert_not_called()

    def test_invoice_pdf_uses_dedicated_module_bucket_and_object_boundary(self):
        payload = RunFilePayload(
            url="http://127.0.0.1:3002/artifacts/invoice.pdf",
            fileName="TC Invoice 88001.pdf",
            fileRole="invoice_pdf",
            contentType="application/pdf",
            contentBase64=base64.b64encode(b"%PDF-invoice").decode("ascii"),
        )

        with patch.object(automation_storage_api, "download_url_bytes") as download_url, \
             patch.object(automation_storage_api, "get_minio_bucket", return_value="tos-po-auto-download") as get_bucket, \
             patch.object(automation_storage_api, "put_object_bytes", return_value={
                 "file_size": len(b"%PDF-invoice"),
                 "sha256": "d" * 64,
             }) as put_object, \
             patch.object(automation_storage_api, "insert_automation_run_file", side_effect=lambda row: {"id": 88, **row}):
            row = _store_remote_result_file("run-88", "po-auto-download", payload)

        get_bucket.assert_called_once_with("po_auto_download")
        download_url.assert_not_called()
        self.assertEqual(row["bucket"], "tos-po-auto-download")
        self.assertEqual(put_object.call_args.kwargs["content"], b"%PDF-invoice")
        object_key = put_object.call_args.kwargs["object_key"]
        self.assertRegex(
            object_key,
            r"^po-auto-download/\d{4}-\d{2}-\d{2}/run-88/attempt-run-88/\d+-invoice_pdf-TC-Invoice-88001\.pdf$",
        )

    def test_artifact_url_validation_rejects_userinfo_and_non_loopback_before_network(self):
        rejected_urls = (
            "http://127.0.0.1:@example.invalid/internal",
            "http://192.168.1.20:3002/artifacts/result.xlsx",
            "https://127.0.0.1:3002/artifacts/result.xlsx",
            "http://localhost.example.invalid:3002/artifacts/result.xlsx",
        )

        with patch.object(minio_storage, "build_opener") as build_opener:
            for url in rejected_urls:
                with self.subTest(url=url), self.assertRaises(minio_storage.ArtifactUrlRejectedError):
                    minio_storage.download_url_bytes(url, max_bytes=1024)

        build_opener.assert_not_called()

    def test_artifact_redirect_handler_rejects_redirects(self):
        handler = minio_storage._NoArtifactRedirectHandler()

        with self.assertRaises(minio_storage.ArtifactUrlRejectedError):
            handler.redirect_request(
                None,
                None,
                302,
                "Found",
                {},
                "http://127.0.0.1:3002/redirected.xlsx",
            )

    def test_artifact_download_accepts_direct_loopback_http(self):
        class FakeResponse:
            def __init__(self):
                self.headers = {"Content-Type": "application/octet-stream"}
                self.stream = BytesIO(b"safe-local-artifact")

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self, size):
                return self.stream.read(size)

        response = FakeResponse()
        opener = SimpleNamespace(open=lambda *_args, **_kwargs: response)
        with patch.object(minio_storage, "build_opener", return_value=opener):
            content, content_type = minio_storage.download_url_bytes(
                "http://127.0.0.1:3002/artifacts/result.xlsx",
                max_bytes=1024,
            )

        self.assertEqual(content, b"safe-local-artifact")
        self.assertEqual(content_type, "application/octet-stream")

    def test_artifact_download_stream_limit_is_configurable(self):
        class FakeResponse:
            def __init__(self):
                self.headers = {}
                self.stream = BytesIO(b"12345")
                self.read_sizes = []

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def read(self, size):
                self.read_sizes.append(size)
                return self.stream.read(size)

        response = FakeResponse()
        opener = SimpleNamespace(open=lambda *_args, **_kwargs: response)
        with patch.dict(
            os.environ,
            {minio_storage.ARTIFACT_DOWNLOAD_MAX_BYTES_ENV: "4"},
        ), patch.object(minio_storage, "build_opener", return_value=opener):
            with self.assertRaises(minio_storage.ArtifactDownloadTooLargeError):
                minio_storage.download_url_bytes(
                    "http://localhost:3002/artifacts/result.xlsx",
                )

        self.assertEqual(response.read_sizes, [5])

    def test_remote_result_rejects_userinfo_url_as_400_without_storage(self):
        payload = RunFilePayload(
            url="http://127.0.0.1:@example.invalid/internal",
            fileName="result.xlsx",
            fileRole="result_excel",
        )

        with patch.object(automation_storage_api, "put_object_bytes") as put_object, patch.object(
            automation_storage_api,
            "insert_automation_run_file",
        ) as insert_file:
            with self.assertRaises(HTTPException) as context:
                _store_remote_result_file(
                    "run-rejected-url",
                    "shipping-automation",
                    payload,
                )

        self.assertEqual(context.exception.status_code, 400)
        self.assertEqual(
            context.exception.detail,
            "Only direct local executor artifact URLs are allowed.",
        )
        put_object.assert_not_called()
        insert_file.assert_not_called()

    def test_remote_result_size_limit_returns_413_without_storage(self):
        payload = RunFilePayload(
            url="http://127.0.0.1:3002/artifacts/result.xlsx",
            fileName="result.xlsx",
            fileRole="result_excel",
        )
        warnings = []

        with patch.object(
            automation_storage_api,
            "download_url_bytes",
            side_effect=minio_storage.ArtifactDownloadTooLargeError(4),
        ), patch.object(automation_storage_api, "put_object_bytes") as put_object, patch.object(
            automation_storage_api,
            "insert_automation_run_file",
        ) as insert_file:
            with self.assertRaises(HTTPException) as context:
                automation_storage_api._try_store_remote_result_file(
                    "run-size-limit",
                    "shipping-automation",
                    payload,
                    warnings,
                )

        self.assertEqual(context.exception.status_code, 413)
        self.assertEqual(
            context.exception.detail,
            "Automation result file exceeds the configured size limit.",
        )
        self.assertEqual(warnings, [])
        put_object.assert_not_called()
        insert_file.assert_not_called()

    def test_packing_list_batch_accepts_xlsm_and_uses_dedicated_bucket(self):
        stored_batch_rows = []

        class FakeUploadFile:
            filename = "source.xlsm"
            content_type = "application/vnd.ms-excel.sheet.macroEnabled.12"

            async def read(self):
                return b"excel-source"

        def fake_create_automation_batch(batch):
            row = packing_list_batch_row(batch)
            stored_batch_rows.append(row)
            return row

        with patch.object(automation_storage_api, "get_minio_bucket", return_value="tos-packing-list-auto-download") as get_bucket, \
             patch.object(automation_storage_api, "put_object_bytes", return_value={
                 "file_size": len(b"excel-source"),
                 "sha256": "f" * 64,
             }) as put_object, \
             patch.object(automation_storage_api, "create_automation_batch", side_effect=fake_create_automation_batch), \
             patch.object(automation_storage_api, "insert_automation_run_file", return_value={
                 "id": 31,
                 "run_id": "run-plad",
                 "file_role": "source_excel",
                 "bucket": "tos-packing-list-auto-download",
                 "object_key": "packing-list-auto-download/2026-07-01/plad/source/source.xlsm",
                 "original_filename": "source.xlsm",
                 "content_type": "application/vnd.ms-excel.sheet.macroEnabled.12",
                 "file_size": len(b"excel-source"),
                 "sha256": "f" * 64,
                 "created_at": datetime(2026, 7, 1, 8, 0, 0),
             }):
            response = run_async(automation_storage_api.create_packing_list_batch(
                run_id="run-plad",
                batch_name="test batch",
                source_file=FakeUploadFile(),
            ))

        self.assertTrue(response["ok"])
        get_bucket.assert_called_once_with("packing_list_auto_download")
        put_kwargs = put_object.call_args.kwargs
        self.assertEqual(put_kwargs["bucket"], "tos-packing-list-auto-download")
        self.assertEqual(
            put_kwargs["content_type"],
            "application/vnd.ms-excel.sheet.macroEnabled.12",
        )
        self.assertRegex(
            put_kwargs["object_key"],
            r"^packing-list-auto-download/\d{4}-\d{2}-\d{2}/plad-\d{14}-[a-f0-9]{8}/source/source\.xlsm$",
        )
        self.assertEqual(response["batch"]["bucket"], "tos-packing-list-auto-download")
        self.assertEqual(response["batch"]["sourceFile"]["bucket"], "tos-packing-list-auto-download")
        self.assertEqual(stored_batch_rows[0]["automation_id"], "packing-list-auto-download")

    def test_packing_list_checkpoint_marks_interrupted_and_stores_files_under_attempt(self):
        batch_row = packing_list_batch_row({
            "batch_id": "plad-20260701100000-abcd1234",
            "automation_id": "packing-list-auto-download",
            "module_id": "packing-list-auto-download",
            "run_id": "run-plad",
            "batch_name": "source.xlsx",
            "source_file_name": "source.xlsx",
            "source_file_sha256": "f" * 64,
            "source_file": {
                "bucket": "tos-packing-list-auto-download",
                "objectKey": "packing-list-auto-download/2026-07-01/plad-20260701100000-abcd1234/source/source.xlsx",
                "originalFilename": "source.xlsx",
            },
            "status": "running",
            "message": "running",
            "total_count": 3,
            "completed_count": 1,
            "failed_count": 0,
            "pending_count": 2,
            "checkpoint": {
                "items": [
                    {"no": "NO-001", "status": "success"},
                    {"no": "NO-002", "status": "pending"},
                    {"no": "NO-003", "status": "pending"},
                ],
                "groupResults": [{"no": "NO-001", "ok": True, "filePath": "Packing list NO-001.pdf"}],
            },
            "bucket": "tos-packing-list-auto-download",
            "object_prefix": "packing-list-auto-download/2026-07-01/plad-20260701100000-abcd1234",
        })
        updated_rows = []

        def fake_update_batch(_batch_id, update):
            row = packing_list_batch_row({
                **batch_row,
                "status": update["status"],
                "message": update["message"],
                "total_count": update["total_count"],
                "completed_count": update["completed_count"],
                "failed_count": update["failed_count"],
                "pending_count": update["pending_count"],
                "checkpoint": update["checkpoint"],
            })
            updated_rows.append(row)
            return row

        payload = PackingListCheckpointPayload(
            runId="run-plad",
            attemptId="pla-attempt-1",
            mode="continue",
            status="interrupted",
            message="browser closed",
            checkpoint={
                "items": [
                    {"no": "NO-001", "status": "success"},
                    {"no": "NO-002", "status": "pending"},
                    {"no": "NO-003", "status": "pending"},
                ],
                "groupResults": [{"no": "NO-001", "ok": True, "filePath": "Packing list NO-001.pdf"}],
            },
            groupResult={"no": "NO-001", "ok": True, "filePath": "Packing list NO-001.pdf"},
            files=[PackingListCheckpointFilePayload(
                fileName="Packing list NO-001.pdf",
                fileRole="packing_list_pdf",
                contentType="application/pdf",
                contentBase64=base64.b64encode(b"%PDF-1.4").decode("ascii"),
            )],
        )

        with patch.object(automation_storage_api, "get_automation_batch", return_value=batch_row), \
             patch.object(automation_storage_api, "get_automation_batch_attempt", return_value=None), \
             patch.object(automation_storage_api, "create_automation_batch_attempt") as create_attempt, \
             patch.object(automation_storage_api, "update_automation_batch_checkpoint", side_effect=fake_update_batch) as update_batch, \
             patch.object(automation_storage_api, "update_automation_batch_attempt") as update_attempt, \
             patch.object(automation_storage_api, "put_object_bytes", return_value={
                 "file_size": len(b"%PDF-1.4"),
                 "sha256": "a" * 64,
             }) as put_object, \
             patch.object(automation_storage_api, "insert_automation_run_file", return_value={
                 "id": 32,
                 "run_id": "run-plad",
                 "file_role": "packing_list_pdf",
                 "bucket": "tos-packing-list-auto-download",
                 "object_key": "packing-list-auto-download/2026-07-01/plad-20260701100000-abcd1234/pla-attempt-1/packing_list_pdf/file.pdf",
                 "original_filename": "Packing list NO-001.pdf",
                 "content_type": "application/pdf",
                 "file_size": len(b"%PDF-1.4"),
                 "sha256": "a" * 64,
                 "created_at": datetime(2026, 7, 1, 8, 0, 0),
             }):
            response = automation_storage_api.write_packing_list_checkpoint(
                "plad-20260701100000-abcd1234",
                payload,
            )

        self.assertTrue(response["ok"])
        create_attempt.assert_called_once()
        update_batch.assert_called_once()
        update_attempt.assert_called_once()
        self.assertEqual(response["batch"]["status"], "interrupted")
        self.assertTrue(response["batch"]["resumable"])
        self.assertEqual(response["batch"]["completedCount"], 1)
        self.assertEqual(response["batch"]["pendingCount"], 2)
        put_kwargs = put_object.call_args.kwargs
        self.assertEqual(put_kwargs["bucket"], "tos-packing-list-auto-download")
        self.assertRegex(
            put_kwargs["object_key"],
            r"^packing-list-auto-download/2026-07-01/plad-20260701100000-abcd1234/pla-attempt-1/packing_list_pdf/[a-f0-9]{24}-Packing-list-NO-001\.pdf$",
        )
        stored_checkpoint = _safe_json(updated_rows[0]["checkpoint_json"])
        self.assertEqual(stored_checkpoint["status"], "interrupted")
        self.assertEqual(stored_checkpoint["items"][0]["storedFiles"][0]["bucket"], "tos-packing-list-auto-download")

    def test_packing_list_checkpoint_rejects_wrong_run_and_cross_batch_attempt(self):
        batch_id = "plad-20260701110000-bindings"
        batch_row = packing_list_batch_row({
            "batch_id": batch_id,
            "run_id": "run-bound",
            "status": "running",
        })

        with patch.object(automation_storage_api, "get_automation_batch", return_value=batch_row), \
             patch.object(automation_storage_api, "get_automation_batch_attempt") as get_attempt:
            with self.assertRaises(HTTPException) as context:
                automation_storage_api.write_packing_list_checkpoint(
                    batch_id,
                    PackingListCheckpointPayload(runId="run-other", attemptId="attempt-bound"),
                )

        self.assertEqual(context.exception.status_code, 409)
        self.assertIn("runId", str(context.exception.detail))
        get_attempt.assert_not_called()

        cross_batch_attempt = {
            "attempt_id": "attempt-other-batch",
            "batch_id": "plad-another-batch",
            "run_id": "run-bound",
        }
        with patch.object(automation_storage_api, "get_automation_batch", return_value=batch_row), \
             patch.object(
                 automation_storage_api,
                 "get_automation_batch_attempt",
                 return_value=cross_batch_attempt,
             ), \
             patch.object(automation_storage_api, "update_automation_batch_checkpoint") as update_batch:
            with self.assertRaises(HTTPException) as context:
                automation_storage_api.write_packing_list_checkpoint(
                    batch_id,
                    PackingListCheckpointPayload(
                        runId="run-bound",
                        attemptId="attempt-other-batch",
                    ),
                )

        self.assertEqual(context.exception.status_code, 409)
        self.assertIn("attemptId", str(context.exception.detail))
        update_batch.assert_not_called()

    def test_packing_list_success_checkpoint_requires_pdf_artifact(self):
        batch_id = "plad-20260701111000-no-pdf"
        batch_row = packing_list_batch_row({
            "batch_id": batch_id,
            "run_id": "run-no-pdf",
            "status": "running",
        })
        payload = PackingListCheckpointPayload(
            runId="run-no-pdf",
            groupResult={
                "no": "NO-NO-PDF",
                "ok": True,
                "filePath": "Packing list NO-NO-PDF.pdf",
            },
            files=[],
        )

        with patch.object(automation_storage_api, "get_automation_batch", return_value=batch_row), \
             patch.object(automation_storage_api, "put_object_bytes") as put_object, \
             patch.object(automation_storage_api, "update_automation_batch_checkpoint") as update_batch:
            with self.assertRaises(HTTPException) as context:
                automation_storage_api.write_packing_list_checkpoint(batch_id, payload)

        self.assertEqual(context.exception.status_code, 422)
        self.assertIn("PDF", str(context.exception.detail))
        put_object.assert_not_called()
        update_batch.assert_not_called()

    def test_packing_list_repeated_pdf_checkpoint_keeps_stable_object_key(self):
        storage = PackingListStorageHarness(
            batch_id="plad-20260701112000-idempotent",
            run_id="run-idempotent",
            attempt_id="attempt-idempotent",
            total_count=1,
        )
        pdf_content = b"%PDF-1.7\nidentical-packing-list"
        payload = PackingListCheckpointPayload(
            runId=storage.run_id,
            attemptId=storage.attempt_id,
            status="success",
            checkpoint={"totalCount": 1},
            groupResult={
                "no": "NO-IDEMPOTENT",
                "ok": True,
                "filePath": "Packing list NO-IDEMPOTENT.pdf",
            },
            files=[PackingListCheckpointFilePayload(
                fileName="Packing list NO-IDEMPOTENT.pdf",
                contentBase64=base64.b64encode(pdf_content).decode("ascii"),
            )],
        )

        with storage.patched_api():
            first = automation_storage_api.write_packing_list_checkpoint(storage.batch_id, payload)
            second = automation_storage_api.write_packing_list_checkpoint(storage.batch_id, payload)

        first_file = first["storedFiles"][0]
        second_file = second["storedFiles"][0]
        self.assertEqual(first_file["objectKey"], second_file["objectKey"])
        self.assertEqual(first_file["id"], second_file["id"])
        self.assertEqual(len(storage.objects), 1)
        self.assertEqual(len(storage.run_files), 1)
        self.assertEqual(storage.put_object_calls, 2)

    def test_packing_list_checkpoint_without_run_id_still_returns_downloadable_file(self):
        storage = PackingListStorageHarness(
            batch_id="plad-20260701113000-empty-run",
            run_id="run-bound-fallback",
            attempt_id="attempt-empty-run",
            total_count=1,
        )
        payload = PackingListCheckpointPayload(
            runId="",
            attemptId=storage.attempt_id,
            status="success",
            checkpoint={"totalCount": 1},
            groupResult={
                "no": "NO-EMPTY-RUN",
                "ok": True,
                "filePath": "Packing list NO-EMPTY-RUN.pdf",
            },
            files=[PackingListCheckpointFilePayload(
                fileName="Packing list NO-EMPTY-RUN.pdf",
                contentBase64=base64.b64encode(b"%PDF-1.7\nempty-run").decode("ascii"),
            )],
        )

        with storage.patched_api():
            response = automation_storage_api.write_packing_list_checkpoint(storage.batch_id, payload)

        stored_file = response["storedFiles"][0]
        self.assertEqual(stored_file["runId"], "run-bound-fallback")
        self.assertGreater(stored_file["id"], 0)
        self.assertEqual(
            stored_file["downloadPath"],
            f"/api/automation/run-files/{stored_file['id']}/download",
        )
        item_file = response["batch"]["checkpoint"]["items"][0]["storedFiles"][0]
        self.assertEqual(item_file["downloadPath"], stored_file["downloadPath"])

    def test_packing_list_attempt_result_json_keeps_checkpoint_stored_files(self):
        storage = PackingListStorageHarness(
            batch_id="plad-20260701114000-result-json",
            run_id="run-result-json",
            attempt_id="attempt-result-json",
            total_count=1,
        )
        group_result = {
            "no": "NO-RESULT-JSON",
            "ok": True,
            "filePath": "Packing list NO-RESULT-JSON.pdf",
        }
        payload = PackingListCheckpointPayload(
            runId=storage.run_id,
            attemptId=storage.attempt_id,
            status="success",
            checkpoint={"totalCount": 1},
            groupResult=group_result,
            result={
                "ok": True,
                "totalPackingListCount": 1,
                "groupResults": [group_result],
            },
            files=[PackingListCheckpointFilePayload(
                fileName="Packing list NO-RESULT-JSON.pdf",
                contentBase64=base64.b64encode(b"%PDF-1.7\nresult-json").decode("ascii"),
            )],
        )

        with storage.patched_api():
            response = automation_storage_api.write_packing_list_checkpoint(storage.batch_id, payload)

        attempt_result = json.loads(storage.attempts[storage.attempt_id]["result_json"])
        self.assertTrue(attempt_result["ok"])
        self.assertIn("checkpoint", attempt_result)
        checkpoint_files = attempt_result["checkpoint"]["storedFiles"]
        self.assertEqual(len(checkpoint_files), 1)
        self.assertEqual(
            checkpoint_files[0]["objectKey"],
            response["storedFiles"][0]["objectKey"],
        )
        self.assertTrue(checkpoint_files[0]["downloadPath"])

    def test_packing_list_500_incremental_checkpoints_store_500_unique_pdfs(self):
        storage = PackingListStorageHarness(
            batch_id="plad-20260701115000-scale-500",
            run_id="run-scale-500",
            attempt_id="attempt-scale-500",
            total_count=500,
        )
        response = None

        with storage.patched_api():
            for index in range(500):
                no = f"NO-{index + 1:04d}"
                pdf_content = f"%PDF-1.7\npacking-list-{index + 1:04d}".encode("ascii")
                response = automation_storage_api.write_packing_list_checkpoint(
                    storage.batch_id,
                    PackingListCheckpointPayload(
                        runId=storage.run_id,
                        attemptId=storage.attempt_id,
                        status="success" if index == 499 else "running",
                        checkpoint={"totalCount": 500},
                        groupResult={
                            "no": no,
                            "ok": True,
                            "filePath": f"Packing list {no}.pdf",
                        },
                        files=[PackingListCheckpointFilePayload(
                            fileName=f"Packing list {no}.pdf",
                            contentBase64=base64.b64encode(pdf_content).decode("ascii"),
                        )],
                    ),
                )

        self.assertIsNotNone(response)
        self.assertEqual(response["batch"]["status"], "success")
        self.assertEqual(response["batch"]["totalCount"], 500)
        self.assertEqual(response["batch"]["completedCount"], 500)
        self.assertEqual(response["batch"]["failedCount"], 0)
        self.assertEqual(response["batch"]["pendingCount"], 0)
        self.assertEqual(len(storage.objects), 500)
        self.assertEqual(len(storage.run_files), 500)
        self.assertEqual(storage.put_object_calls, 500)

        object_keys = set(storage.objects)
        self.assertEqual(len(object_keys), 500)
        self.assertTrue(all(content.startswith(b"%PDF") for content in storage.objects.values()))
        checkpoint = _safe_json(storage.batch["checkpoint_json"])
        self.assertEqual(len(checkpoint["items"]), 500)
        self.assertEqual(len(checkpoint["groupResults"]), 500)
        item_file_keys = {
            item["storedFiles"][0]["objectKey"]
            for item in checkpoint["items"]
        }
        self.assertEqual(item_file_keys, object_keys)
        self.assertTrue(all(
            item["storedFiles"][0]["downloadPath"]
            for item in checkpoint["items"]
        ))
        attempt_result = json.loads(storage.attempts[storage.attempt_id]["result_json"])
        attempt_file_keys = {
            file_item["objectKey"]
            for file_item in attempt_result["checkpoint"]["storedFiles"]
        }
        self.assertEqual(attempt_file_keys, object_keys)

    def test_shipping_batches_use_module_specific_buckets_and_prefixes(self):
        class FakeUploadFile:
            filename = "shipping.xlsx"
            content_type = automation_storage_api.EXCEL_CONTENT_TYPE

            async def read(self):
                return b"shipping-excel-source"

        cases = (
            (
                "shipping-automation",
                "shipping_automation",
                "tos-shipping-automation",
                r"^shipping-automation/\d{4}-\d{2}-\d{2}/ship-\d{14}-[a-f0-9]{8}/source/shipping\.xlsx$",
            ),
            (
                "xinlongtai-shipping-automation",
                "xinlongtai_shipping_automation",
                "tos-xinlongtai-shipping-automation",
                r"^xinlongtai-shipping-automation/\d{4}-\d{2}-\d{2}/xlts-\d{14}-[a-f0-9]{8}/source/shipping\.xlsx$",
            ),
        )
        for automation_id, bucket_key, bucket_name, object_pattern in cases:
            with self.subTest(automation_id=automation_id), \
                 patch.object(automation_storage_api, "get_minio_bucket", return_value=bucket_name) as get_bucket, \
                 patch.object(automation_storage_api, "put_object_bytes", return_value={
                     "file_size": len(b"shipping-excel-source"),
                     "sha256": "a" * 64,
                 }) as put_object, \
                 patch.object(
                     automation_storage_api,
                     "create_automation_batch",
                     side_effect=lambda batch: packing_list_batch_row(batch),
                 ), \
                 patch.object(automation_storage_api, "insert_automation_run_file", return_value={
                     "id": 91,
                     "run_id": f"run-{automation_id}",
                     "file_role": "source_excel",
                     "bucket": bucket_name,
                     "object_key": "source",
                     "original_filename": "shipping.xlsx",
                     "content_type": automation_storage_api.EXCEL_CONTENT_TYPE,
                     "file_size": len(b"shipping-excel-source"),
                     "sha256": "a" * 64,
                     "created_at": datetime(2026, 8, 4, 8, 0, 0),
                 }):
                response = run_async(automation_storage_api.create_shipping_batch(
                    automation_id,
                    run_id=f"run-{automation_id}",
                    batch_name="shipping.xlsx",
                    source_file=FakeUploadFile(),
                ))

            self.assertTrue(response["ok"])
            get_bucket.assert_called_once_with(bucket_key)
            self.assertEqual(put_object.call_args.kwargs["bucket"], bucket_name)
            self.assertRegex(put_object.call_args.kwargs["object_key"], object_pattern)
            self.assertEqual(response["batch"]["automationId"], automation_id)
            self.assertEqual(response["batch"]["bucket"], bucket_name)

    def test_shipping_checkpoint_merges_150_incremental_business_items(self):
        items = [
            {
                "itemKey": f"po:{index + 2}:PO-{index + 1:03d}",
                "kind": "po",
                "poNo": f"PO-{index + 1:03d}",
                "rowIndex": index + 2,
                "status": "pending",
            }
            for index in range(120)
        ] + [
            {
                "itemKey": f"equipment:EQ-{index + 1:03d}",
                "kind": "equipment",
                "changeEquipmentId": f"EQ-{index + 1:03d}",
                "status": "pending",
            }
            for index in range(30)
        ]
        checkpoint = automation_storage_api._merge_shipping_checkpoint(
            existing={},
            payload=ShippingCheckpointPayload(
                runId="run-shipping-150",
                attemptId="attempt-shipping-150",
                status="running",
                checkpoint={"totalCount": 150, "items": items},
            ),
            stored_files=[],
        )
        for index, item in enumerate(items):
            checkpoint = automation_storage_api._merge_shipping_checkpoint(
                existing=checkpoint,
                payload=ShippingCheckpointPayload(
                    runId="run-shipping-150",
                    attemptId="attempt-shipping-150",
                    status="success" if index == 149 else "running",
                    checkpoint={"totalCount": 150},
                    itemResult={
                        **item,
                        "status": "success",
                        "result": {"ok": True},
                    },
                ),
                stored_files=[],
            )

        self.assertEqual(checkpoint["status"], "success")
        self.assertEqual(checkpoint["totalCount"], 150)
        self.assertEqual(checkpoint["completedCount"], 150)
        self.assertEqual(checkpoint["failedCount"], 0)
        self.assertEqual(checkpoint["pendingCount"], 0)
        self.assertEqual(len(checkpoint["items"]), 150)

    def test_shipping_checkpoint_route_persists_terminal_attempt_result(self):
        storage = PackingListStorageHarness(
            batch_id="ship-20260804100000-abcdef12",
            run_id="run-shipping-final",
            attempt_id="ship-attempt-final",
            total_count=2,
        )
        storage.batch.update({
            "automation_id": "shipping-automation",
            "module_id": "shipping-automation",
            "bucket": "tos-shipping-automation",
            "object_prefix": "shipping-automation/2026-08-04/ship-20260804100000-abcdef12",
        })
        items = [
            {
                "itemKey": "po:2:PO-001",
                "kind": "po",
                "poNo": "PO-001",
                "rowIndex": 2,
                "status": "success",
                "result": {"ok": True},
            },
            {
                "itemKey": "equipment:EQ-001",
                "kind": "equipment",
                "changeEquipmentId": "EQ-001",
                "status": "success",
                "result": {"ok": True},
            },
        ]

        with storage.patched_api():
            response = automation_storage_api.write_shipping_checkpoint(
                "shipping-automation",
                storage.batch_id,
                ShippingCheckpointPayload(
                    runId=storage.run_id,
                    attemptId=storage.attempt_id,
                    mode="new",
                    status="success",
                    message="completed",
                    checkpoint={"totalCount": 2, "items": items},
                    result={"ok": True, "completedPoCount": 1},
                ),
            )

        self.assertTrue(response["ok"])
        self.assertEqual(response["batch"]["status"], "success")
        self.assertEqual(response["batch"]["completedCount"], 2)
        self.assertEqual(storage.attempts[storage.attempt_id]["status"], "success")
        self.assertEqual(len(storage.run_updates), 1)
        self.assertEqual(storage.run_updates[0]["run_id"], storage.run_id)
        self.assertEqual(storage.run_updates[0]["status"], "success")
        self.assertEqual(len(storage.objects), 1)
        self.assertIn(
            "/ship-attempt-final/result_json/result.json",
            next(iter(storage.objects)),
        )

    def test_ticket_owner_result_excel_is_built_on_server(self):
        existing_row = build_run_row("run-ticket", status="running")
        existing_row["automation_id"] = "ticket-owner-statistics"
        existing_row["module_id"] = "ticket-owner-statistics"
        updated_row = {
            **existing_row,
            "status": "success",
            "message": "done",
            "finished_at": datetime(2026, 6, 29, 12, 0, 0),
        }
        result = {
            "ok": True,
            "workflowResult": {
                "failedTicketCount": 1,
                "selectedTaskTypes": [
                    "Provide Feedback",
                    "Handle Request",
                    "Provide Information",
                ],
                "candidateCoverage": {
                    "filteredCount": 5,
                    "discoveredCount": 8,
                    "ignoredTaskCount": 3,
                },
            },
            "rows": [{
                "Case Number": "10682971",
                "Task Type": "Provide Feedback",
                "Request": "Transport Mode Change",
                "PO Number": "0902793368",
                "Working Number": "RC2606OW001",
                "Factory": "3LP001",
                "Merch": "Rosa",
                "Original MOT": "Ocean",
                "CRD": "2026-09-30",
                "PODD": "2026-10-30",
                "Request Reason": "Customer requested earlier shipment",
                "Requested MOT": "Air Collect",
                "Requested PODD": "2026-10-15",
                "Customer Comments": "Please prioritize this order.",
            }],
        }
        payload = RunUpdatePayload(
            status="success",
            message="done",
            result=result,
            resultFiles=[RunFilePayload(
                url="http://127.0.0.1:3002/artifacts/local.xlsx",
                fileName="Ticket ownership.xlsx",
                fileRole="result_excel",
            )],
        )
        inserted_excel_row = {
            "id": 22,
            "run_id": "run-ticket",
            "file_role": "result_excel",
            "bucket": "tos-results",
            "object_key": "results/ticket-owner-statistics/run-ticket/result_excel/Ticket ownership.xlsx",
            "original_filename": "Ticket ownership.xlsx",
            "content_type": automation_storage_api.EXCEL_CONTENT_TYPE,
            "file_size": 1,
            "sha256": "d" * 64,
            "created_at": datetime(2026, 6, 29, 12, 0, 0),
        }

        with patch.object(automation_storage_api, "get_automation_run", return_value=existing_row), \
             patch.object(automation_storage_api, "update_automation_run", return_value=updated_row), \
             patch.object(automation_storage_api, "_store_result_json", return_value={
                 "id": 21,
                 "run_id": "run-ticket",
                 "file_role": "result_json",
                 "bucket": "tos-results",
                 "object_key": "results/ticket-owner-statistics/run-ticket/result.json",
                 "original_filename": "result.json",
                 "content_type": "application/json; charset=utf-8",
                 "file_size": 100,
                 "sha256": "e" * 64,
                 "created_at": datetime(2026, 6, 29, 12, 0, 0),
             }), \
             patch.object(automation_storage_api, "get_minio_bucket", return_value="tos-results"), \
             patch.object(automation_storage_api, "build_object_key", return_value=inserted_excel_row["object_key"]), \
             patch.object(automation_storage_api, "put_object_bytes", return_value={
                 "file_size": 2048,
                 "sha256": "d" * 64,
             }) as put_object, \
             patch.object(automation_storage_api, "insert_automation_run_file", return_value=inserted_excel_row), \
             patch.object(automation_storage_api, "_store_remote_result_file") as remote_store:
            response = run_async(automation_storage_api.finish_run("run-ticket", payload))

        self.assertEqual([file["fileRole"] for file in response["files"]], ["result_json", "result_excel"])
        self.assertEqual(response["files"][1]["downloadPath"], "/api/automation/run-files/22/download")
        remote_store.assert_not_called()
        excel_content = put_object.call_args.kwargs["content"]
        workbook = load_workbook(BytesIO(excel_content))
        sheet = workbook["Ticket ownership"]
        self.assertEqual(sheet["A1"].value, "Case Number")
        self.assertEqual(sheet["D2"].value, "0902793368")
        self.assertEqual(sheet["A1"].fill.fgColor.rgb, "FF5B9BD5")
        self.assertEqual(sheet["A2"].fill.fgColor.rgb, "FFDDEBF7")
        self.assertEqual(sheet["H1"].value, "Original MOT")
        self.assertEqual(sheet["N1"].value, "Customer Comments")
        self.assertEqual(sheet["H2"].value, "Ocean")
        self.assertEqual(sheet["I2"].value, "2026-09-30")
        self.assertEqual(sheet["J2"].value, "2026-10-30")
        self.assertEqual(sheet["K2"].value, "Customer requested earlier shipment")
        self.assertEqual(sheet["L2"].value, "Air Collect")
        self.assertEqual(sheet["M2"].value, "2026-10-15")
        self.assertEqual(sheet["N2"].value, "Please prioritize this order.")
        self.assertEqual(sheet["N1"].fill.fgColor.rgb, "FF5B9BD5")
        self.assertEqual(sheet["N2"].fill.fgColor.rgb, "FFDDEBF7")
        self.assertEqual(sheet.auto_filter.ref, "A1:N2")
        summary_sheet = workbook["执行汇总"]
        self.assertEqual(summary_sheet["A1"].value, "Ticket 导出执行汇总")
        self.assertEqual(summary_sheet["A3"].value, 5)
        self.assertEqual(summary_sheet["C3"].value, 1)
        self.assertEqual(summary_sheet["E3"].value, 4)
        self.assertEqual(summary_sheet["A7"].value, "Provide Feedback")
        self.assertEqual(summary_sheet["F7"].value, "已勾选")
        self.assertEqual(summary_sheet["A9"].value, "Provide Information")
        self.assertEqual(summary_sheet["F9"].value, "已勾选")
        self.assertEqual(summary_sheet["A13"].value, "Provide Feedback")
        self.assertEqual(summary_sheet["F13"].value, "已做")
        self.assertEqual(summary_sheet["A14"].value, "Review Main Ticket Resolution")
        self.assertEqual(summary_sheet["F14"].value, "已做")
        workbook.close()

    def test_ticket_owner_result_excel_uses_workflow_result_rows(self):
        result = {
            "ok": True,
            "workflowResult": {
                "rowCount": 1,
                "rows": [{
                    "Case Number": "GTS82967-1",
                    "Task Type": "Review Sub-Ticket Resolution",
                    "Request": "Bulk - Additional Support on WFM",
                    "PO Number": "0901943835",
                    "Working Number": "RC2610OM005",
                    "Factory": "3LP001",
                    "Merch": "Maggie",
                }],
            },
        }

        rows = automation_storage_api._extract_ticket_owner_rows(result)

        self.assertIsNotNone(rows)
        self.assertEqual(rows[0]["Case Number"], "GTS82967-1")
        content = automation_storage_api._build_ticket_owner_workbook_bytes(rows, result)
        workbook = load_workbook(BytesIO(content))
        sheet = workbook["Ticket ownership"]
        self.assertEqual(sheet["A2"].value, "GTS82967-1")
        self.assertEqual(sheet["G2"].value, "Maggie")
        summary_sheet = workbook["执行汇总"]
        self.assertEqual(summary_sheet["A3"].value, 1)
        self.assertEqual(summary_sheet["C3"].value, 1)
        self.assertEqual(summary_sheet["E3"].value, 0)
        workbook.close()

    def test_ticket_owner_result_excel_sorts_task_types_without_losing_styles(self):
        rows = [
            {"Case Number": "C-HANDLE", "Task Type": "Handle Request"},
            {"Case Number": "C-REVIEW-1", "Task Type": " review sub-ticket\nresolution "},
            {"Case Number": "C-UNKNOWN", "Task Type": "Custom Review"},
            {"Case Number": "C-FEEDBACK", "Task Type": "provide feedback"},
            {"Case Number": "C-REVIEW-2", "Task Type": "Review Sub-Ticket Resolution"},
        ]

        content = automation_storage_api._build_ticket_owner_workbook_bytes(rows)

        workbook = load_workbook(BytesIO(content))
        sheet = workbook["Ticket ownership"]
        self.assertEqual(
            [sheet.cell(row, 1).value for row in range(2, 7)],
            ["C-FEEDBACK", "C-REVIEW-1", "C-REVIEW-2", "C-HANDLE", "C-UNKNOWN"],
        )
        self.assertEqual(sheet["B2"].value, "Provide Feedback")
        self.assertEqual(sheet["B3"].value, "Review Sub-Ticket Resolution")
        self.assertEqual(sheet["A1"].fill.fgColor.rgb, "FF5B9BD5")
        self.assertEqual(sheet["A2"].fill.fgColor.rgb, "FFDDEBF7")
        self.assertEqual(sheet["A3"].fill.fgColor.rgb, "FFFFFFFF")
        self.assertEqual(sheet.auto_filter.ref, "A1:N6")
        self.assertIn("执行汇总", workbook.sheetnames)
        workbook.close()

    def test_ticket_owner_checkpoint_interruption_and_resume_flow(self):
        current_row = ticket_owner_batch_row({
            "batch_id": "tos-20260702100000-abcd1234",
            "run_id": "run-ticket-owner",
            "batch_name": "Ticket ownership",
            "status": "pending",
            "total_count": 2,
            "completed_count": 0,
            "failed_count": 0,
            "pending_count": 2,
            "checkpoint": {
                "batchId": "tos-20260702100000-abcd1234",
                "status": "pending",
                "totalCount": 2,
                "completedCount": 0,
                "failedCount": 0,
                "pendingCount": 2,
                "items": [],
            },
            "bucket": "tos-ticket-owner-statistics",
            "object_prefix": "ticket-owner-statistics/2026-07-02/tos-20260702100000-abcd1234",
        })
        attempts: dict[str, dict] = {}
        inserted_files: list[dict] = []

        def fake_get_batch(_batch_id):
            return current_row

        def fake_create_attempt(payload):
            row = {
                "attempt_id": payload["attempt_id"],
                "batch_id": payload["batch_id"],
                "run_id": payload.get("run_id", ""),
                "mode": payload.get("mode", "new"),
                "status": payload.get("status", "running"),
                "message": payload.get("message", ""),
                "started_at": payload.get("started_at") or datetime(2026, 7, 2, 10, 0, 0),
                "finished_at": None,
                "created_at": datetime(2026, 7, 2, 10, 0, 0),
                "updated_at": datetime(2026, 7, 2, 10, 0, 0),
            }
            attempts[row["attempt_id"]] = row
            return row

        def fake_get_attempt(attempt_id):
            return attempts.get(attempt_id)

        def fake_update_attempt(attempt_id, update):
            row = attempts.setdefault(attempt_id, {
                "attempt_id": attempt_id,
                "batch_id": current_row["batch_id"],
                "run_id": "",
                "mode": "new",
                "status": "running",
                "message": "",
                "started_at": datetime(2026, 7, 2, 10, 0, 0),
                "finished_at": None,
                "created_at": datetime(2026, 7, 2, 10, 0, 0),
                "updated_at": datetime(2026, 7, 2, 10, 0, 0),
            })
            row.update(update)
            return row

        def fake_update_batch(_batch_id, update):
            nonlocal current_row
            current_row = ticket_owner_batch_row({
                **current_row,
                "status": update["status"],
                "message": update["message"],
                "total_count": update["total_count"],
                "completed_count": update["completed_count"],
                "failed_count": update["failed_count"],
                "pending_count": update["pending_count"],
                "checkpoint": update["checkpoint"],
            })
            return current_row

        def fake_insert_file(row):
            file_id = len(inserted_files) + 81
            inserted = {
                "id": file_id,
                "run_id": row.get("run_id", "run-ticket-owner"),
                "file_role": row["file_role"],
                "bucket": row["bucket"],
                "object_key": row["object_key"],
                "original_filename": row["original_filename"],
                "content_type": row["content_type"],
                "file_size": row.get("file_size", 1),
                "sha256": row.get("sha256", "f" * 64),
                "created_at": datetime(2026, 7, 2, 10, 0, 0),
            }
            inserted_files.append(inserted)
            return inserted

        with patch.object(automation_storage_api, "get_automation_batch", side_effect=fake_get_batch), \
             patch.object(automation_storage_api, "get_automation_batch_attempt", side_effect=fake_get_attempt), \
             patch.object(automation_storage_api, "create_automation_batch_attempt", side_effect=fake_create_attempt), \
             patch.object(automation_storage_api, "update_automation_batch_checkpoint", side_effect=fake_update_batch), \
             patch.object(automation_storage_api, "update_automation_batch_attempt", side_effect=fake_update_attempt), \
             patch.object(automation_storage_api, "put_object_bytes", return_value={
                 "file_size": 2048,
                 "sha256": "f" * 64,
             }), \
             patch.object(automation_storage_api, "insert_automation_run_file", side_effect=fake_insert_file):
            first_checkpoint = automation_storage_api.write_ticket_owner_checkpoint(
                "tos-20260702100000-abcd1234",
                TicketOwnerCheckpointPayload(
                    runId="run-ticket-owner",
                    attemptId="tos-attempt-1",
                    mode="new",
                    status="running",
                    message="ticket 1 done",
                    checkpoint={
                        "status": "running",
                        "totalCount": 2,
                        "completedCount": 1,
                        "failedCount": 0,
                        "pendingCount": 1,
                    },
                    itemResult={
                        "itemKey": "10682971",
                        "caseNumber": "10682971",
                        "taskType": "Provide Feedback",
                        "request": "Transport Mode Change",
                        "poNumber": "0902793368",
                        "workingNumber": "RC2606OW001",
                        "ok": True,
                    },
                ),
            )

            self.assertEqual(first_checkpoint["batch"]["status"], "running")
            self.assertEqual(first_checkpoint["batch"]["completedCount"], 1)
            self.assertEqual(first_checkpoint["batch"]["pendingCount"], 1)
            self.assertEqual(attempts["tos-attempt-1"]["status"], "running")
            self.assertIsNone(attempts["tos-attempt-1"]["finished_at"])

            interrupted = automation_storage_api.interrupt_ticket_owner_batch(
                "tos-20260702100000-abcd1234",
                TicketOwnerInterruptPayload(
                    runId="run-ticket-owner",
                    attemptId="tos-attempt-1",
                    message="browser closed",
                ),
            )

            self.assertEqual(interrupted["batch"]["status"], "interrupted")
            self.assertTrue(interrupted["batch"]["resumable"])
            self.assertEqual(interrupted["batch"]["completedCount"], 1)
            self.assertEqual(interrupted["batch"]["pendingCount"], 1)

            continue_attempt = automation_storage_api.create_ticket_owner_batch_attempt(
                "tos-20260702100000-abcd1234",
                TicketOwnerAttemptPayload(runId="run-ticket-owner-resume", mode="continue"),
            )

            self.assertEqual(continue_attempt["batch"]["batchId"], "tos-20260702100000-abcd1234")
            self.assertEqual(continue_attempt["attempt"]["mode"], "continue")
            attempt2_id = continue_attempt["attempt"]["attemptId"]
            self.assertNotEqual(attempt2_id, "tos-attempt-1")

            final_checkpoint = automation_storage_api.write_ticket_owner_checkpoint(
                "tos-20260702100000-abcd1234",
                TicketOwnerCheckpointPayload(
                    runId="run-ticket-owner-resume",
                    attemptId=attempt2_id,
                    mode="continue",
                    status="success",
                    message="done",
                    checkpoint={
                        "status": "success",
                        "totalCount": 2,
                        "completedCount": 2,
                        "failedCount": 0,
                        "pendingCount": 0,
                        "items": [{
                            "itemKey": "10682971",
                            "caseNumber": "10682971",
                            "status": "success",
                        }, {
                            "itemKey": "GTS82967-1",
                            "caseNumber": "GTS82967-1",
                            "status": "success",
                        }],
                    },
                    result={
                        "ok": True,
                        "rowCount": 2,
                        "failedTicketCount": 0,
                        "attemptedTicketCount": 2,
                        "rows": [{
                            "Case Number": "10682971",
                            "Task Type": "Provide Feedback",
                            "Request": "Transport Mode Change",
                            "PO Number": "0902793368",
                            "Working Number": "RC2606OW001",
                            "Factory": "3LP001",
                            "Merch": "Rosa",
                        }, {
                            "Case Number": "GTS82967-1",
                            "Task Type": "Review Sub-Ticket Resolution",
                            "Request": "Bulk - Additional Support on WFM",
                            "PO Number": "0901943835",
                            "Working Number": "RC2610OM005",
                            "Factory": "3LP001",
                            "Merch": "Maggie",
                        }],
                    },
                ),
            )

        self.assertEqual(final_checkpoint["batch"]["status"], "success")
        self.assertFalse(final_checkpoint["batch"]["resumable"])
        self.assertEqual(final_checkpoint["batch"]["completedCount"], 2)
        self.assertEqual(final_checkpoint["batch"]["pendingCount"], 0)
        file_roles = [file["fileRole"] for file in final_checkpoint["batch"]["checkpoint"]["storedFiles"]]
        self.assertEqual(file_roles, ["result_json", "result_excel"])
        self.assertTrue(all(file["downloadPath"].startswith("/api/automation/run-files/") for file in final_checkpoint["batch"]["checkpoint"]["storedFiles"]))
        self.assertTrue(all(f"/{attempt2_id}/" in file["object_key"] for file in inserted_files))

    def test_ticket_owner_progress_checkpoint_keeps_counts_without_items(self):
        checkpoint = {
            "status": "running",
            "event": "progress",
            "totalCount": 28,
            "completedCount": 22,
            "successCount": 22,
            "failedCount": 1,
            "pendingCount": 5,
            "items": [],
        }

        counts = automation_storage_api._ticket_owner_checkpoint_counts(checkpoint)

        self.assertEqual(counts["total"], 28)
        self.assertEqual(counts["completed"], 22)
        self.assertEqual(counts["failed"], 1)
        self.assertEqual(counts["pending"], 5)

    def test_delete_ticket_owner_batch_removes_batch_record(self):
        row = ticket_owner_batch_row({
            "batch_id": "tos-ticket-delete",
            "automation_id": automation_storage_api.TICKET_OWNER_AUTOMATION_ID,
        })

        with patch.object(automation_storage_api, "get_automation_batch", return_value=row), \
             patch.object(automation_storage_api, "delete_automation_batch", return_value=True) as delete_batch:
            response = automation_storage_api.delete_ticket_owner_batch("tos-ticket-delete")

        self.assertTrue(response["ok"])
        self.assertEqual(response["batchId"], "tos-ticket-delete")
        self.assertTrue(response["deleted"])
        delete_batch.assert_called_once_with("tos-ticket-delete")

    def test_template_payload_exposes_management_fields(self):
        row = {
            "id": 7,
            "module_id": "tc-inv-automation",
            "template_key": "default",
            "display_name": "TC INV 模板",
            "original_filename": "tc-inv.xlsx",
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "file_size": 1200,
            "sha256": "a" * 64,
            "is_active": 0,
            "created_at": datetime(2026, 6, 26, 8, 0, 0),
            "updated_at": datetime(2026, 6, 26, 9, 0, 0),
            "created_at_epoch": int(
                datetime(2026, 6, 26, 0, 0, 0, tzinfo=timezone.utc).timestamp()
            ),
            "updated_at_epoch": int(
                datetime(2026, 6, 26, 1, 0, 0, tzinfo=timezone.utc).timestamp()
            ),
        }

        payload = _template_payload(row)

        self.assertEqual(payload["id"], 7)
        self.assertFalse(payload["isActive"])
        self.assertEqual(payload["downloadPath"], "/api/automation/templates/7/download")
        self.assertEqual(payload["updatedAt"], "2026-06-26T01:00:00Z")
        self.assertEqual(payload["updatedAtBeijing"], "2026-06-26 09:00:00")

    def test_run_file_payload_exposes_download_path(self):
        row = {
            "id": 11,
            "run_id": "run-11",
            "file_role": "result_excel",
            "bucket": "tos-results",
            "object_key": "results/run-11/result.xlsx",
            "original_filename": "result.xlsx",
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "file_size": 4096,
            "sha256": "b" * 64,
            "created_at": datetime(2026, 6, 26, 10, 0, 0),
            "created_at_epoch": int(
                datetime(2026, 6, 26, 2, 0, 0, tzinfo=timezone.utc).timestamp()
            ),
        }

        payload = _run_file_payload(row)

        self.assertEqual(payload["id"], 11)
        self.assertEqual(payload["fileRole"], "result_excel")
        self.assertEqual(payload["downloadPath"], "/api/automation/run-files/11/download")
        self.assertEqual(payload["createdAt"], "2026-06-26T02:00:00Z")
        self.assertEqual(payload["createdAtBeijing"], "2026-06-26 10:00:00")

    def test_ticket_owner_run_file_download_uses_jane_workspace_access(self):
        portal_scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="jane-member@example.com",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )
        row = {
            "id": 11,
            "automation_id": "ticket-owner-statistics",
            "bucket": "tos-ticket-owner-statistics",
            "object_key": "ticket-owner-statistics/run-11/result.xlsx",
            "original_filename": "Ticket ownership.xlsx",
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }
        object_response = MagicMock()
        object_response.stream.return_value = iter([b"xlsx"])
        request = Request({"type": "http", "headers": []})
        request.state.tos_identity = RequestIdentity(
            user_id=portal_scope.user_id,
            tenant_id=portal_scope.tenant_id,
            username=portal_scope.username,
            roles=("tos_business_user",),
            permissions=portal_scope.permissions,
            source="trusted_proxy",
            workspace_codes=("jane",),
        )

        with patch.object(
            automation_storage_api,
            "get_automation_run_file",
            return_value=row,
        ) as get_file, patch.object(
            automation_storage_api,
            "get_object_response",
            return_value=object_response,
        ):
            response = automation_storage_api.download_run_file(
                11,
                request=request,
                scope=portal_scope,
            )

        get_file.assert_called_once_with(11)
        self.assertIn(
            "Ticket%20ownership.xlsx",
            response.headers["content-disposition"],
        )

    def test_ticket_owner_run_file_download_rejects_non_workspace_user(self):
        portal_scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="non-jane@example.com",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )
        row = {
            "id": 12,
            "automation_id": "ticket-owner-statistics",
            "bucket": "tos-ticket-owner-statistics",
            "object_key": "ticket-owner-statistics/run-12/result.json",
        }
        request = Request({"type": "http", "headers": []})
        request.state.tos_identity = RequestIdentity(
            user_id=portal_scope.user_id,
            tenant_id=portal_scope.tenant_id,
            username=portal_scope.username,
            roles=("tos_business_user",),
            permissions=portal_scope.permissions,
            source="trusted_proxy",
            workspace_codes=("jason",),
        )

        with patch.object(
            automation_storage_api,
            "get_automation_run_file",
            return_value=row,
        ), patch.object(automation_storage_api, "get_object_response") as get_object:
            with self.assertRaises(HTTPException) as raised:
                automation_storage_api.download_run_file(
                    12,
                    request=request,
                    scope=portal_scope,
                )

        self.assertEqual(raised.exception.status_code, 403)
        get_object.assert_not_called()

    def test_ticket_owner_run_file_download_allows_platform_admin_without_assignment(self):
        portal_scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="admin@example.com",
            permissions=("tos.portal.use", "iam.user.manage"),
            visibility="tenant",
        )
        request = Request({"type": "http", "headers": []})
        request.state.tos_identity = RequestIdentity(
            user_id=portal_scope.user_id,
            tenant_id=portal_scope.tenant_id,
            username=portal_scope.username,
            roles=("platform_admin",),
            permissions=portal_scope.permissions,
            source="trusted_proxy",
            workspace_codes=(),
        )
        row = {
            "id": 14,
            "automation_id": "ticket-owner-statistics",
            "bucket": "tos-ticket-owner-statistics",
            "object_key": "ticket-owner-statistics/run-14/result.json",
            "original_filename": "result.json",
            "content_type": "application/json",
        }
        object_response = MagicMock()
        object_response.stream.return_value = iter([b"{}"])

        with patch.object(
            automation_storage_api,
            "get_automation_run_file",
            return_value=row,
        ) as get_file, patch.object(
            automation_storage_api,
            "get_object_response",
            return_value=object_response,
        ):
            response = automation_storage_api.download_run_file(
                14,
                request=request,
                scope=portal_scope,
            )

        get_file.assert_called_once_with(14)
        self.assertEqual(response.media_type, "application/json")

    def test_other_run_file_download_keeps_owner_scope(self):
        portal_scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="jane-member@example.com",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )
        candidate = {
            "id": 13,
            "automation_id": "shipping-automation",
            "bucket": "tos-results",
            "object_key": "shipping/run-13/result.xlsx",
        }

        with patch.object(
            automation_storage_api,
            "get_automation_run_file",
            side_effect=[candidate, None],
        ) as get_file, patch.object(
            automation_storage_api,
            "require_workspace_data_scope",
        ) as require_workspace, patch.object(
            automation_storage_api,
            "get_object_response",
        ) as get_object:
            with self.assertRaises(HTTPException) as raised:
                automation_storage_api.download_run_file(
                    13,
                    request=object(),
                    scope=portal_scope,
                )

        self.assertEqual(raised.exception.status_code, 404)
        self.assertEqual(get_file.call_count, 2)
        self.assertEqual(get_file.call_args_list[0].args, (13,))
        owner_scope = get_file.call_args_list[1].kwargs["scope"]
        self.assertEqual(owner_scope.visibility, "owner")
        self.assertEqual(owner_scope.user_id, portal_scope.user_id)
        require_workspace.assert_not_called()
        get_object.assert_not_called()

    def test_other_run_file_download_still_allows_its_owner(self):
        portal_scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="owner@example.com",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )
        row = {
            "id": 15,
            "automation_id": "shipping-automation",
            "bucket": "tos-results",
            "object_key": "shipping/run-15/result.xlsx",
            "original_filename": "shipping-result.xlsx",
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }
        object_response = MagicMock()
        object_response.stream.return_value = iter([b"xlsx"])

        with patch.object(
            automation_storage_api,
            "get_automation_run_file",
            side_effect=[row, row],
        ) as get_file, patch.object(
            automation_storage_api,
            "get_object_response",
            return_value=object_response,
        ):
            response = automation_storage_api.download_run_file(
                15,
                request=object(),
                scope=portal_scope,
            )

        self.assertEqual(get_file.call_count, 2)
        self.assertEqual(get_file.call_args_list[1].kwargs["scope"].visibility, "owner")
        self.assertIn("shipping-result.xlsx", response.headers["content-disposition"])

    def test_read_templates_can_list_all_modules_for_management(self):
        rows = [
            {
                "id": 1,
                "module_id": "shipping-automation",
                "template_key": "default",
                "display_name": "万代模板",
                "original_filename": "wandai.xlsx",
                "content_type": "",
                "file_size": 1,
                "sha256": "",
                "is_active": 1,
                "created_at": None,
                "updated_at": None,
            },
            {
                "id": 2,
                "module_id": "tc-inv-automation",
                "template_key": "default",
                "display_name": "TC INV 模板",
                "original_filename": "tc-inv.xlsx",
                "content_type": "",
                "file_size": 1,
                "sha256": "",
                "is_active": 1,
                "created_at": None,
                "updated_at": None,
            },
        ]

        with patch.object(automation_storage_api, "list_excel_templates", return_value=rows) as list_templates:
            response = automation_storage_api.read_templates(moduleId=None, includeInactive=True, limit=500)

        list_templates.assert_called_once_with(None, include_inactive=True, limit=500)
        self.assertEqual(response["moduleId"], "")
        self.assertEqual([item["moduleId"] for item in response["templates"]], [
            "shipping-automation",
            "tc-inv-automation",
        ])


class PackingListStorageHarness:
    """Small in-memory stand-in for the packing-list MySQL and MinIO stores."""

    def __init__(
        self,
        *,
        batch_id: str,
        run_id: str,
        attempt_id: str,
        total_count: int,
    ):
        now = datetime(2026, 7, 1, 11, 0, 0)
        self.batch_id = batch_id
        self.run_id = run_id
        self.attempt_id = attempt_id
        self.batch = packing_list_batch_row({
            "batch_id": batch_id,
            "run_id": run_id,
            "status": "running",
            "message": "running",
            "total_count": total_count,
            "completed_count": 0,
            "failed_count": 0,
            "pending_count": total_count,
            "checkpoint": {
                "totalCount": total_count,
                "completedCount": 0,
                "failedCount": 0,
                "pendingCount": total_count,
                "items": [],
                "groupResults": [],
            },
            "object_prefix": f"packing-list-auto-download/2026-07-01/{batch_id}",
        })
        self.attempts = {
            attempt_id: {
                "attempt_id": attempt_id,
                "batch_id": batch_id,
                "run_id": run_id,
                "mode": "new",
                "status": "running",
                "message": "running",
                "result_json": "{}",
                "started_at": now,
                "finished_at": None,
                "created_at": now,
                "updated_at": now,
            },
        }
        self.objects: dict[str, bytes] = {}
        self.run_files: dict[str, dict] = {}
        self.run_updates: list[dict[str, object]] = []
        self.put_object_calls = 0

    def patched_api(self):
        stack = ExitStack()
        stack.enter_context(patch.object(
            automation_storage_api,
            "get_automation_batch",
            side_effect=self.get_batch,
        ))
        stack.enter_context(patch.object(
            automation_storage_api,
            "get_automation_batch_attempt",
            side_effect=self.get_attempt,
        ))
        stack.enter_context(patch.object(
            automation_storage_api,
            "create_automation_batch_attempt",
            side_effect=self.create_attempt,
        ))
        stack.enter_context(patch.object(
            automation_storage_api,
            "update_automation_batch_checkpoint",
            side_effect=self.update_batch,
        ))
        stack.enter_context(patch.object(
            automation_storage_api,
            "update_automation_batch_attempt",
            side_effect=self.update_attempt,
        ))
        stack.enter_context(patch.object(
            automation_storage_api,
            "put_object_bytes",
            side_effect=self.put_object,
        ))
        stack.enter_context(patch.object(
            automation_storage_api,
            "insert_automation_run_file",
            side_effect=self.insert_run_file,
        ))
        stack.enter_context(patch.object(
            automation_storage_api,
            "update_automation_run",
            side_effect=self.update_run,
        ))
        return stack

    def get_batch(self, batch_id):
        return self.batch if batch_id == self.batch_id else None

    def get_attempt(self, attempt_id):
        return self.attempts.get(attempt_id)

    def create_attempt(self, attempt):
        now = datetime(2026, 7, 1, 11, 0, 0)
        row = {
            "attempt_id": attempt["attempt_id"],
            "batch_id": attempt["batch_id"],
            "run_id": attempt.get("run_id", ""),
            "mode": attempt.get("mode", "new"),
            "status": attempt.get("status", "running"),
            "message": attempt.get("message", ""),
            "result_json": json.dumps(attempt.get("result") or {}, ensure_ascii=False),
            "started_at": attempt.get("started_at") or now,
            "finished_at": attempt.get("finished_at"),
            "created_at": now,
            "updated_at": now,
        }
        self.attempts[row["attempt_id"]] = row
        return row

    def update_batch(self, batch_id, update):
        if batch_id != self.batch_id:
            return None
        self.batch = {
            **self.batch,
            "run_id": update.get("run_id") or self.batch.get("run_id", ""),
            "status": update.get("status", "running"),
            "message": update.get("message", ""),
            "total_count": int(update.get("total_count") or 0),
            "completed_count": int(update.get("completed_count") or 0),
            "failed_count": int(update.get("failed_count") or 0),
            "pending_count": int(update.get("pending_count") or 0),
            "checkpoint_json": json.dumps(update.get("checkpoint") or {}, ensure_ascii=False),
            "updated_at": datetime(2026, 7, 1, 11, 0, 0),
        }
        return self.batch

    def update_attempt(self, attempt_id, update):
        row = self.attempts.get(attempt_id)
        if not row:
            return None
        row.update({
            "status": update.get("status", "running"),
            "message": update.get("message", ""),
            "result_json": json.dumps(update.get("result") or {}, ensure_ascii=False),
            "finished_at": update.get("finished_at"),
            "updated_at": datetime(2026, 7, 1, 11, 0, 0),
        })
        return row

    def update_run(
        self,
        run_id: str,
        status: str,
        message: str,
        result: object,
        finished_at: datetime | None,
    ) -> dict[str, object]:
        update = {
            "run_id": run_id,
            "status": status,
            "message": message,
            "result": result,
            "finished_at": finished_at,
        }
        self.run_updates.append(update)
        return update

    def put_object(self, *, bucket, object_key, content, content_type):
        del bucket, content_type
        self.put_object_calls += 1
        self.objects[object_key] = content
        return {
            "file_size": len(content),
            "sha256": automation_storage_api.sha256_bytes(content),
        }

    def insert_run_file(self, file_record):
        object_key = file_record["object_key"]
        existing = self.run_files.get(object_key)
        if existing:
            return existing
        row = {
            "id": len(self.run_files) + 1,
            **file_record,
            "created_at": datetime(2026, 7, 1, 11, 0, 0),
        }
        self.run_files[object_key] = row
        return row


def restore_env(name, value):
    if value is None:
        os.environ.pop(name, None)
    else:
        os.environ[name] = value


def build_run_row(run_id, status="running", message="started"):
    now = datetime(2026, 6, 24, 3, 30, 0)
    return {
        "run_id": run_id,
        "automation_id": "infornexus-auto-add",
        "module_id": "infornexus-auto-add",
        "run_name": "debug",
        "status": status,
        "message": message,
        "result_json": None,
        "started_at": now,
        "finished_at": now if status != "running" else None,
        "created_at": now,
        "updated_at": now,
    }


def packing_list_batch_row(batch):
    now = datetime(2026, 7, 1, 8, 0, 0)
    source_file = batch.get("source_file") or _safe_json(batch.get("source_file_json")) or {}
    checkpoint = batch.get("checkpoint") or _safe_json(batch.get("checkpoint_json")) or {}
    return {
        "batch_id": batch.get("batch_id", "plad-20260701080000-abcdef12"),
        "automation_id": batch.get("automation_id", "packing-list-auto-download"),
        "module_id": batch.get("module_id", "packing-list-auto-download"),
        "run_id": batch.get("run_id", ""),
        "batch_name": batch.get("batch_name", ""),
        "source_file_name": batch.get("source_file_name", ""),
        "source_file_sha256": batch.get("source_file_sha256", ""),
        "source_file_json": json.dumps(source_file, ensure_ascii=False),
        "status": batch.get("status", "pending"),
        "message": batch.get("message", ""),
        "total_count": batch.get("total_count", 0),
        "completed_count": batch.get("completed_count", 0),
        "failed_count": batch.get("failed_count", 0),
        "pending_count": batch.get("pending_count", 0),
        "checkpoint_json": json.dumps(checkpoint, ensure_ascii=False),
        "bucket": batch.get("bucket", "tos-packing-list-auto-download"),
        "object_prefix": batch.get("object_prefix", "packing-list-auto-download/2026-07-01/plad-20260701080000-abcdef12"),
        "created_at": batch.get("created_at", now),
        "updated_at": batch.get("updated_at", now),
    }


def ticket_owner_batch_row(batch):
    now = datetime(2026, 7, 2, 10, 0, 0)
    source_file = batch.get("source_file") or _safe_json(batch.get("source_file_json")) or {}
    checkpoint = batch.get("checkpoint") or _safe_json(batch.get("checkpoint_json")) or {}
    return {
        "batch_id": batch.get("batch_id", "tos-20260702100000-abcdef12"),
        "automation_id": batch.get("automation_id", "ticket-owner-statistics"),
        "module_id": batch.get("module_id", "ticket-owner-statistics"),
        "run_id": batch.get("run_id", ""),
        "batch_name": batch.get("batch_name", ""),
        "source_file_name": batch.get("source_file_name", ""),
        "source_file_sha256": batch.get("source_file_sha256", ""),
        "source_file_json": json.dumps(source_file, ensure_ascii=False),
        "status": batch.get("status", "pending"),
        "message": batch.get("message", ""),
        "total_count": batch.get("total_count", 0),
        "completed_count": batch.get("completed_count", 0),
        "failed_count": batch.get("failed_count", 0),
        "pending_count": batch.get("pending_count", 0),
        "checkpoint_json": json.dumps(checkpoint, ensure_ascii=False),
        "bucket": batch.get("bucket", "tos-ticket-owner-statistics"),
        "object_prefix": batch.get("object_prefix", "ticket-owner-statistics/2026-07-02/tos-20260702100000-abcdef12"),
        "created_at": batch.get("created_at", now),
        "updated_at": batch.get("updated_at", now),
    }


def _safe_json(value):
    if isinstance(value, dict):
        return value
    if not value:
        return {}
    return json.loads(value)


def run_async(awaitable):
    import asyncio

    return asyncio.run(awaitable)


if __name__ == "__main__":
    unittest.main()
