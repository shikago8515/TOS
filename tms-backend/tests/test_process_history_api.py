import hashlib
import json
import os
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

from api import process_history_api
from api.process_history_api import ProcessHistoryPayload
from utils import mysql_store


class ProcessHistoryApiTests(unittest.TestCase):
    def test_scoped_process_history_upsert_does_not_require_existing_automation_run(self):
        class Cursor:
            def __init__(self):
                self.queries = []

            def __enter__(self):
                return self

            def __exit__(self, _exc_type, _exc, _traceback):
                return None

            def execute(self, query, params=None):
                self.queries.append((query, params))

            def fetchone(self):
                return None

        class Connection:
            def __init__(self, cursor):
                self._cursor = cursor
                self.committed = False

            def __enter__(self):
                return self

            def __exit__(self, _exc_type, _exc, _traceback):
                return None

            def cursor(self):
                return self._cursor

            def commit(self):
                self.committed = True

        cursor = Cursor()
        connection = Connection(cursor)
        scope = SimpleNamespace(
            tenant_id="tenant-a",
            user_id="user-a",
            username="alice",
            is_legacy_all=False,
        )
        record = {
            "record_id": "frontend-history-1",
            "module_id": "excel-jessca",
            "module_name": "Jessica Invoice",
            "status": "success",
            "created_at": datetime(2026, 8, 24, 12, 0, 0),
        }

        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(mysql_store, "get_tos_module", return_value={}),
            patch.object(mysql_store, "mysql_connection", return_value=connection),
            patch.object(mysql_store, "assert_activity_not_deleted"),
            patch.object(
                mysql_store,
                "get_process_history_record",
                return_value={"record_id": record["record_id"]},
            ),
        ):
            saved = mysql_store.upsert_process_history_record(
                record,
                preserve_existing_details=True,
                scope=scope,
            )

        self.assertEqual(saved["record_id"], record["record_id"])
        self.assertTrue(connection.committed)
        self.assertEqual(len(cursor.queries), 2)
        self.assertIn("SELECT tenant_id, actor_user_id", cursor.queries[0][0])
        self.assertNotIn("activity_type = 'automation'", cursor.queries[0][0])
        upsert_sql, upsert_params = cursor.queries[1]
        self.assertIn(
            "LOWER(status) IN ('success', 'failed', 'error', 'dead')",
            upsert_sql,
        )
        self.assertEqual(tuple(upsert_params[-7:]), (True,) * 7)

    def test_save_process_history_record_persists_frontend_payload_with_canonical_module_id(self):
        row = build_history_row()
        payload = ProcessHistoryPayload(
            id="jessca-20260630010203",
            moduleId="jessca",
            moduleName="Jessica Invoice",
            status="success",
            durationMs=1234,
            message="completed",
            inputFiles=["invoice.xlsx", "packing.xlsx"],
            outputFile="D:/outputs/result.xlsx",
            summary=[{"label": "Rows", "value": "18"}],
            createdAt="2026-06-30T01:02:03.000Z",
        )

        with patch.object(
            process_history_api,
            "upsert_process_history_record",
            return_value=row,
        ) as upsert:
            response = process_history_api.save_process_history_record(payload)

        saved_record = upsert.call_args.args[0]
        self.assertEqual(saved_record["record_id"], "jessca-20260630010203")
        self.assertEqual(saved_record["module_id"], "excel-jessca")
        self.assertEqual(saved_record["duration_ms"], 1234)
        self.assertEqual(saved_record["input_files"], ["invoice.xlsx", "packing.xlsx"])
        self.assertEqual(saved_record["summary"], [{"label": "Rows", "value": "18"}])
        self.assertEqual(saved_record["created_at"], datetime(2026, 6, 30, 1, 2, 3))
        self.assertTrue(response["ok"])
        self.assertEqual(response["record"]["id"], row["record_id"])
        self.assertEqual(response["record"]["inputFiles"], ["invoice.xlsx"])
        self.assertEqual(response["record"]["summary"][0]["label"], "Rows")
        self.assertEqual(response["record"]["createdAt"], "2026-06-30T01:02:03Z")
        self.assertEqual(response["record"]["resultFile"]["id"], 42)
        self.assertEqual(
            response["record"]["resultDownloadPath"],
            "/api/process-history/files/42/download",
        )

    def test_read_process_history_records_filters_by_module_ids(self):
        rows = [build_history_row()]
        with patch.object(
            process_history_api,
            "count_process_history_records",
            return_value=1,
        ) as count_records, patch.object(
            process_history_api,
            "list_process_history_records",
            return_value=rows,
        ) as list_records:
            response = process_history_api.read_process_history_records(
                moduleIds="jessca,jane",
                status="success",
                limit=80,
                page=1,
            )

        expected_module_ids = ["excel-jessca", "jessca", "excel-jane", "jane"]
        count_records.assert_called_once_with(expected_module_ids, status="success")
        list_records.assert_called_once_with(
            expected_module_ids,
            status="success",
            limit=80,
            offset=0,
        )
        self.assertEqual(response["pagination"]["total"], 1)
        self.assertEqual(response["records"][0]["moduleId"], "jessca")
        self.assertEqual(response["records"][0]["resultFile"]["filename"], "result.xlsx")

    def test_read_process_history_records_expands_canonical_module_ids_to_legacy_aliases(self):
        rows = [build_history_row({"module_id": "jessca"})]
        with patch.object(
            process_history_api,
            "count_process_history_records",
            return_value=1,
        ) as count_records, patch.object(
            process_history_api,
            "list_process_history_records",
            return_value=rows,
        ) as list_records:
            response = process_history_api.read_process_history_records(
                moduleIds="excel-jessca",
                personId="jessica",
                downloadableOnly=True,
                limit=30,
                page=1,
            )

        expected_module_ids = ["excel-jessca", "jessca"]
        count_records.assert_called_once_with(
            expected_module_ids,
            status=None,
            person_id="jessica",
            downloadable_only=True,
        )
        list_records.assert_called_once_with(
            expected_module_ids,
            status=None,
            person_id="jessica",
            downloadable_only=True,
            limit=30,
            offset=0,
        )
        self.assertEqual(response["pagination"]["total"], 1)
        self.assertEqual(response["records"][0]["id"], "jessca-20260630010203")

    def test_read_process_history_records_filters_by_person_date_and_downloadable_results(self):
        rows = [build_history_row({"person_id": "jane"})]
        with patch.object(
            process_history_api,
            "count_process_history_records",
            return_value=1,
        ) as count_records, patch.object(
            process_history_api,
            "list_process_history_records",
            return_value=rows,
        ) as list_records:
            response = process_history_api.read_process_history_records(
                personId="jane",
                createdFrom="2026-06-01T00:00:00Z",
                createdTo="2026-07-01T00:00:00Z",
                downloadableOnly=True,
                status="success",
                limit=25,
                page=2,
            )

        created_from = datetime(2026, 6, 1, 0, 0, 0)
        created_to = datetime(2026, 7, 1, 0, 0, 0)
        count_records.assert_called_once_with(
            [],
            status="success",
            person_id="jane",
            created_from=created_from,
            created_to=created_to,
            downloadable_only=True,
        )
        list_records.assert_called_once_with(
            [],
            status="success",
            person_id="jane",
            created_from=created_from,
            created_to=created_to,
            downloadable_only=True,
            limit=25,
            offset=25,
        )
        self.assertEqual(response["pagination"]["page"], 2)
        self.assertEqual(response["records"][0]["personId"], "jane")

    def test_read_process_history_records_downloadable_only_drops_rows_without_result_file(self):
        rows = [
            build_history_row({"record_id": "excel-jessca-downloadable"}),
            build_history_row({
                "record_id": "excel-jessca-local-only",
                "result_file_id": None,
                "result_file_name": None,
                "result_file_content_type": None,
                "result_file_size": None,
                "result_file_sha256": None,
            }),
        ]

        with patch.object(
            process_history_api,
            "count_process_history_records",
            return_value=2,
        ), patch.object(
            process_history_api,
            "list_process_history_records",
            return_value=rows,
        ):
            response = process_history_api.read_process_history_records(
                moduleIds="excel-jessca",
                personId="jessica",
                downloadableOnly=True,
                limit=30,
                page=1,
            )

        self.assertEqual(
            [record["id"] for record in response["records"]],
            ["excel-jessca-downloadable"],
        )
        self.assertEqual(response["pagination"]["total"], 1)
        self.assertTrue(all(record.get("resultDownloadPath") for record in response["records"]))

    def test_read_process_history_records_rejects_unknown_status(self):
        with self.assertRaises(process_history_api.HTTPException) as context:
            process_history_api.read_process_history_records(status="running")

        self.assertEqual(context.exception.status_code, 400)

    def test_read_one_process_history_record_is_independent_from_list_pagination(self):
        row = build_history_row({"record_id": "a" * 32})
        with patch.object(
            process_history_api,
            "get_process_history_record",
            return_value=row,
        ) as get_record:
            response = process_history_api.read_process_history_record("a" * 32)

        get_record.assert_called_once_with("a" * 32)
        self.assertTrue(response["ok"])
        self.assertEqual(response["record"]["id"], "a" * 32)
        self.assertEqual(
            response["record"]["resultDownloadPath"],
            "/api/process-history/files/42/download",
        )

    def test_read_one_process_history_record_returns_404_when_missing(self):
        with patch.object(
            process_history_api,
            "get_process_history_record",
            return_value=None,
        ):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.read_process_history_record("b" * 32)

        self.assertEqual(context.exception.status_code, 404)

    def test_process_history_store_filters_person_time_and_downloadable_only(self):
        created_from = datetime(2026, 6, 1, 0, 0, 0)
        created_to = datetime(2026, 7, 1, 0, 0, 0)

        where_clause, params = mysql_store._build_process_history_filters(
            status="success",
            person_id="jane",
            created_from=created_from,
            created_to=created_to,
            downloadable_only=True,
        )

        self.assertIn("ar.activity_type <> 'automation'", where_clause)
        self.assertIn("ar.person_id = %s", where_clause)
        self.assertIn("ar.created_at >= %s", where_clause)
        self.assertIn("ar.created_at <= %s", where_clause)
        self.assertIn("af_download.file_role = 'result_file'", where_clause)
        self.assertEqual(params, ["success", "jane", created_from, created_to])

    def test_process_history_owner_lookup_supports_canonical_module_aliases(self):
        self.assertEqual(mysql_store._owner_key_for_module("excel-jessca"), "jessica")
        self.assertEqual(mysql_store._owner_key_for_module("excel-jane"), "jane")
        self.assertEqual(
            mysql_store._owner_key_for_module("excel-jane-finished-goods-merge"),
            "jane",
        )
        self.assertEqual(mysql_store._owner_key_for_module("jason-result-set-excel"), "jason")

    def test_default_module_catalog_contains_excel_history_owners_and_paths(self):
        modules = {
            str(module["module_id"]): module
            for module in mysql_store.DEFAULT_TOS_MODULES
        }
        expected = {
            "jessca-tc-inv-template": (
                "jessica",
                "TC INV 生成 TMS Invoice",
                "/jessca/tc-inv-template",
            ),
            "jessca-packing-goods-description-check": (
                "jessica",
                "Packing List Goods Description 检测",
                "/jessca/packing-goods-description-check",
            ),
            "jane-finished-goods-merge": (
                "jane",
                "成品表合并",
                "/jane/finished-goods-merge",
            ),
            "shipping-pdf-reconciliation": (
                "jessica",
                "Shipping PDF 结果核对",
                "/web-automation/scenarios/shipping-automation",
            ),
        }

        for module_id, (owner_key, module_name, page_path) in expected.items():
            with self.subTest(module_id=module_id):
                module = modules[module_id]
                self.assertEqual(module["owner_key"], owner_key)
                self.assertEqual(module["module_name"], module_name)
                self.assertEqual(module["page_path"], page_path)

    def test_download_process_history_result_file_streams_minio_object(self):
        row = {
            "id": 42,
            "record_id": "jessca-20260630010203",
            "file_role": "result_file",
            "bucket": "tos-results",
            "object_key": "process-results/jessca/2026/06/30/req/result_file/result.xlsx",
            "original_filename": "result.xlsx",
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }
        response_obj = FakeObjectResponse()

        with patch.object(
            process_history_api,
            "get_process_history_result_file",
            return_value=row,
        ) as get_file, patch.object(
            process_history_api,
            "get_object_response",
            return_value=response_obj,
        ) as get_object, patch.object(
            process_history_api,
            "mark_process_history_file_availability_if_unchanged",
            return_value=True,
        ) as mark_available:
            response = process_history_api.download_process_history_result_file(42)

        get_file.assert_called_once_with(42)
        get_object.assert_called_once_with(row["bucket"], row["object_key"])
        mark_available.assert_called_once_with(
            42,
            "available",
            expected_status="unknown",
            expected_checked_at=None,
            scope=process_history_api.LEGACY_LOCAL_DATA_SCOPE,
        )
        self.assertEqual(response.media_type, row["content_type"])
        self.assertIn("filename*=UTF-8''result.xlsx", response.headers["content-disposition"])

    def test_download_process_history_result_file_rejects_missing_record(self):
        with patch.object(
            process_history_api,
            "get_process_history_result_file",
            return_value=None,
        ):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.download_process_history_result_file(404)

        self.assertEqual(context.exception.status_code, 404)

    def test_download_process_history_result_file_reports_database_outage(self):
        with patch.object(
            process_history_api,
            "get_process_history_result_file",
            side_effect=RuntimeError("mysql unavailable"),
        ), patch.object(process_history_api.logger, "exception"):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.download_process_history_result_file(42)

        self.assertEqual(context.exception.status_code, 503)

    def test_download_process_history_result_file_reports_storage_failure(self):
        row = {
            "id": 42,
            "record_id": "jessca-20260630010203",
            "file_role": "result_file",
            "bucket": "tos-results",
            "object_key": "process-results/jessca/2026/06/30/req/result_file/result.xlsx",
            "original_filename": "result.xlsx",
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }

        with patch.object(
            process_history_api,
            "get_process_history_result_file",
            return_value=row,
        ), patch.object(
            process_history_api,
            "get_object_response",
            side_effect=RuntimeError("minio unavailable"),
        ), patch.object(process_history_api.logger, "exception"):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.download_process_history_result_file(42)

        self.assertEqual(context.exception.status_code, 503)

    def test_save_process_history_result_file_requires_configured_token(self):
        upload = FakeUpload("result.xlsx")

        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_process_history_result_file(
                    moduleId="jane",
                    requestId="req-remote-1",
                    originalFilename="result.xlsx",
                    moduleName="Jane",
                    status="success",
                    durationMs=0,
                    message="",
                    inputFiles="[]",
                    outputFile="result.xlsx",
                    summary="[]",
                    createdAt=None,
                    contentType="",
                    file=upload,
                    history_write_token="server-token",
                )

        self.assertEqual(context.exception.status_code, 503)

    def test_save_process_history_result_file_rejects_bad_token(self):
        upload = FakeUpload("result.xlsx")

        with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_process_history_result_file(
                    moduleId="jane",
                    requestId="req-remote-1",
                    originalFilename="result.xlsx",
                    file=upload,
                    history_write_token="wrong-token",
                )

        self.assertEqual(context.exception.status_code, 401)

    def test_save_process_history_result_file_stores_uploaded_file(self):
        upload = FakeUpload("result.xlsx", b"server result")
        archive_payload = {
            "resultFileId": 84,
            "resultDownloadPath": "/api/process-history/files/84/download",
            "resultFile": {
                "id": 84,
                "filename": "result.xlsx",
                "downloadPath": "/api/process-history/files/84/download",
            },
            "fileSize": len(b"server result"),
            "sha256": "d" * 64,
            "historyWarnings": [],
        }

        with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True), \
             patch.object(
                 process_history_api,
                 "store_uploaded_process_result_file",
                 return_value=archive_payload,
             ) as store_file:
            response = process_history_api.save_process_history_result_file(
                moduleId="jessca",
                requestId="req-remote-1",
                originalFilename="result.xlsx",
                moduleName="Jessica",
                status="success",
                durationMs=1234,
                message="completed",
                inputFiles='["source.xlsx"]',
                outputFile="result.xlsx",
                summary='[{"label":"Rows","value":"18"}]',
                createdAt="2026-06-30T01:02:03.000Z",
                contentType="",
                file=upload,
                history_write_token="server-token",
            )

        store_file.assert_called_once()
        context = store_file.call_args.kwargs["context"]
        history_record = store_file.call_args.kwargs["history_record"]
        self.assertEqual(context.module_id, "excel-jessca")
        self.assertEqual(context.request_id, "req-remote-1")
        self.assertEqual(context.original_filename, "result.xlsx")
        self.assertEqual(history_record["module_id"], "excel-jessca")
        self.assertEqual(history_record["module_name"], "Jessica")
        self.assertEqual(history_record["input_files"], ["source.xlsx"])
        self.assertEqual(history_record["summary"], [{"label": "Rows", "value": "18"}])
        self.assertTrue(store_file.call_args.kwargs["allow_existing_tenant_actor"])
        self.assertTrue(response["ok"])
        self.assertEqual(response["history_id"], "req-remote-1")
        self.assertEqual(response["result_download_path"], "/api/process-history/files/84/download")
        self.assertEqual(response["result_download_backend_target"], "local")

    def test_save_result_file_uses_scope_bound_to_archive_writer(self):
        upload = FakeUpload("result.xlsx", b"server result")
        tenant_id = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
        user_id = "9b37e26f-c98a-4f6e-850a-e2a21078306b"
        writer_token = "writer-token"
        bindings = json.dumps([{
            "id": "beijing-site",
            "tokenSha256": hashlib.sha256(writer_token.encode("utf-8")).hexdigest(),
            "tenantId": tenant_id,
            "actorUserId": user_id,
            "actorUsername": "jane",
        }])

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON": bindings,
            "TOS_FASTAPI_IDENTITY_MODE": "server",
        }, clear=True), patch.object(
            process_history_api,
            "store_uploaded_process_result_file",
            return_value={},
        ) as store_file:
            process_history_api.save_process_history_result_file(
                moduleId="jane-bom-compare",
                requestId="a" * 32,
                originalFilename="result.xlsx",
                moduleName="Jane PRODUCTION",
                status="success",
                durationMs=0,
                message="completed",
                inputFiles="[]",
                outputFile="result.xlsx",
                summary="[]",
                createdAt=None,
                contentType="",
                file=upload,
                history_writer_id="beijing-site",
                history_write_token=writer_token,
            )

        scope = store_file.call_args.kwargs["data_scope"]
        self.assertEqual(scope.tenant_id, tenant_id)
        self.assertEqual(scope.user_id, user_id)
        self.assertEqual(scope.username, "jane")
        self.assertEqual(scope.visibility, "tenant")
        self.assertTrue(store_file.call_args.kwargs["allow_existing_tenant_actor"])

    def test_save_failure_uses_scope_bound_to_archive_writer(self):
        tenant_id = "61e7980c-6616-47ec-a8fc-83d44d33ae67"
        user_id = "9b37e26f-c98a-4f6e-850a-e2a21078306b"
        writer_token = "writer-token"
        bindings = json.dumps([{
            "id": "beijing-site",
            "tokenSha256": hashlib.sha256(writer_token.encode("utf-8")).hexdigest(),
            "tenantId": tenant_id,
            "actorUserId": user_id,
            "actorUsername": "jane",
        }])
        row = build_history_row({
            "record_id": "req-failed",
            "module_id": "shipping-pdf-reconciliation",
            "status": "error",
            "message": "PDF 核对失败。",
            "result_file_id": None,
        })

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON": bindings,
            "TOS_FASTAPI_IDENTITY_MODE": "server",
        }, clear=True), patch.object(
            process_history_api,
            "store_process_history_failure",
            return_value=row,
        ) as store_failure:
            response = process_history_api.save_process_history_failure(
                moduleId="shipping-pdf-reconciliation",
                requestId="req-failed",
                message="PDF 核对失败。",
                durationMs=250,
                history_writer_id="beijing-site",
                history_write_token=writer_token,
            )

        failure_kwargs = store_failure.call_args.kwargs
        self.assertEqual(failure_kwargs["module_id"], "shipping-pdf-reconciliation")
        self.assertEqual(failure_kwargs["request_id"], "req-failed")
        self.assertEqual(failure_kwargs["message"], "PDF 核对失败。")
        self.assertEqual(failure_kwargs["duration_ms"], 250)
        scope = failure_kwargs["data_scope"]
        self.assertEqual(scope.tenant_id, tenant_id)
        self.assertEqual(scope.user_id, user_id)
        self.assertEqual(scope.username, "jane")
        self.assertEqual(scope.visibility, "tenant")
        self.assertTrue(failure_kwargs["allow_existing_tenant_actor"])
        self.assertTrue(response["ok"])
        self.assertEqual(response["record"]["status"], "error")

    def test_bound_archive_writer_cannot_claim_another_tenant(self):
        upload = FakeUpload("result.xlsx", b"server result")
        writer_token = "writer-token"
        bindings = json.dumps([{
            "id": "beijing-site",
            "tokenSha256": hashlib.sha256(writer_token.encode("utf-8")).hexdigest(),
            "tenantId": "61e7980c-6616-47ec-a8fc-83d44d33ae67",
            "actorUserId": "9b37e26f-c98a-4f6e-850a-e2a21078306b",
            "actorUsername": "jane",
        }])

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON": bindings,
            "TOS_FASTAPI_IDENTITY_MODE": "server",
        }, clear=True), patch.object(
            process_history_api,
            "store_uploaded_process_result_file",
        ) as store_file:
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_process_history_result_file(
                    moduleId="jane-bom-compare",
                    requestId="a" * 32,
                    originalFilename="result.xlsx",
                    tenantId="e9d8535c-d27e-429d-83ab-45ed977acfe8",
                    actorUserId="9b37e26f-c98a-4f6e-850a-e2a21078306b",
                    actorUsername="jane",
                    file=upload,
                    history_writer_id="beijing-site",
                    history_write_token=writer_token,
                )

        self.assertEqual(context.exception.status_code, 403)
        store_file.assert_not_called()

    def test_archive_auth_rejects_wrong_bound_credential_before_upload(self):
        writer_token = "writer-token"
        bindings = json.dumps([{
            "id": "beijing-site",
            "tokenSha256": hashlib.sha256(writer_token.encode("utf-8")).hexdigest(),
            "tenantId": "61e7980c-6616-47ec-a8fc-83d44d33ae67",
            "actorUserId": "9b37e26f-c98a-4f6e-850a-e2a21078306b",
            "actorUsername": "jane",
        }])
        request = SimpleNamespace(state=SimpleNamespace())

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON": bindings,
            "TOS_FASTAPI_IDENTITY_MODE": "server",
        }, clear=True):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.authorize_process_history_archive(
                    request=request,
                    history_writer_id="beijing-site",
                    history_write_token="wrong-token",
                )

        self.assertEqual(context.exception.status_code, 401)

    def test_archive_auth_accepts_valid_bound_credential_without_body(self):
        writer_token = "writer-token"
        bindings = json.dumps([{
            "id": "beijing-site",
            "tokenSha256": hashlib.sha256(writer_token.encode("utf-8")).hexdigest(),
            "tenantId": "61e7980c-6616-47ec-a8fc-83d44d33ae67",
            "actorUserId": "9b37e26f-c98a-4f6e-850a-e2a21078306b",
            "actorUsername": "jane",
        }])
        request = SimpleNamespace(state=SimpleNamespace())

        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON": bindings,
            "TOS_FASTAPI_IDENTITY_MODE": "server",
        }, clear=True):
            response = process_history_api.authorize_process_history_archive(
                request=request,
                history_writer_id="beijing-site",
                history_write_token=writer_token,
            )

        self.assertEqual(response.status_code, 204)

    def test_archive_auth_rejects_invalid_writer_binding_configuration(self):
        request = SimpleNamespace(state=SimpleNamespace())
        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON": "not-json",
            "TOS_FASTAPI_IDENTITY_MODE": "server",
        }, clear=True):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.authorize_process_history_archive(
                    request=request,
                    history_writer_id="beijing-site",
                    history_write_token="writer-token",
                )

        self.assertEqual(context.exception.status_code, 503)

    def test_legacy_write_token_cannot_override_fixed_service_scope(self):
        upload = FakeUpload("result.xlsx", b"server result")
        with patch.dict(os.environ, {
            "TOS_PROCESS_HISTORY_WRITE_TOKEN": "legacy-token",
            "TOS_PROCESS_HISTORY_SERVICE_TENANT_ID": "61e7980c-6616-47ec-a8fc-83d44d33ae67",
            "TOS_PROCESS_HISTORY_SERVICE_USER_ID": "9b37e26f-c98a-4f6e-850a-e2a21078306b",
            "TOS_PROCESS_HISTORY_SERVICE_USERNAME": "archive-service",
            "TOS_FASTAPI_IDENTITY_MODE": "server",
        }, clear=True), patch.object(
            process_history_api,
            "store_uploaded_process_result_file",
        ) as store_file:
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_process_history_result_file(
                    moduleId="jane-bom-compare",
                    requestId="a" * 32,
                    originalFilename="result.xlsx",
                    tenantId="e9d8535c-d27e-429d-83ab-45ed977acfe8",
                    actorUserId="9b37e26f-c98a-4f6e-850a-e2a21078306b",
                    actorUsername="archive-service",
                    file=upload,
                    history_write_token="legacy-token",
                )

        self.assertEqual(context.exception.status_code, 403)
        store_file.assert_not_called()

    def test_save_process_history_result_file_passes_optional_archive_key(self):
        upload = FakeUpload("result.xlsx", b"server result")
        archive_payload = {
            "resultFileId": 84,
            "resultDownloadPath": "/api/process-history/files/84/download",
            "resultFile": {
                "id": 84,
                "filename": "result.xlsx",
                "downloadPath": "/api/process-history/files/84/download",
            },
        }

        with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True), \
             patch.object(
                 process_history_api,
                 "store_uploaded_process_result_file",
                 return_value=archive_payload,
             ) as store_file:
            process_history_api.save_process_history_result_file(
                moduleId="jane-outbound-compare",
                requestId="a" * 32,
                archiveKey="b" * 32,
                originalFilename="result.xlsx",
                moduleName="Jane Outbound Compare",
                status="success",
                durationMs=12,
                message="completed",
                inputFiles="[]",
                outputFile="result.xlsx",
                summary="[]",
                createdAt=None,
                contentType="",
                file=upload,
                history_write_token="server-token",
            )

        context = store_file.call_args.kwargs["context"]
        self.assertEqual(context.archive_key, "b" * 32)

    def test_save_excel_source_file_validates_and_stores_idempotency_key(self):
        upload = FakeUpload("source.xlsx", b"source workbook")
        backup_payload = {
            "id": 91,
            "request_id": "a" * 32,
            "file_role": "outbound_file",
            "original_filename": "source.xlsx",
        }

        with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True), \
             patch.object(
                 process_history_api,
                 "store_uploaded_excel_upload_backup",
                 return_value=backup_payload,
             ) as store_file:
            response = process_history_api.save_excel_source_file(
                moduleId="jane-outbound-compare",
                requestId="a" * 32,
                archiveKey="b" * 32,
                fileRole="outbound_file",
                originalFilename="source.xlsx",
                contentType="",
                file=upload,
                history_write_token="server-token",
            )

        context = store_file.call_args.kwargs["context"]
        self.assertEqual(context.module_id, "jane-outbound-compare")
        self.assertEqual(context.request_id, "a" * 32)
        self.assertEqual(context.file_role, "outbound_file")
        self.assertEqual(context.archive_key, "b" * 32)
        self.assertEqual(response["file_id"], 91)

    def test_save_source_file_accepts_pdf_for_process_mirror(self):
        upload = FakeUpload("packing.pdf", b"pdf source")
        backup_payload = {
            "id": 92,
            "request_id": "d" * 32,
            "file_role": "packing_pdf",
            "original_filename": "packing.pdf",
        }

        with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True), \
             patch.object(
                 process_history_api,
                 "store_uploaded_excel_upload_backup",
                 return_value=backup_payload,
             ) as store_file:
            response = process_history_api.save_excel_source_file(
                moduleId="pdf-draft-packing-compare",
                requestId="d" * 32,
                archiveKey="e" * 32,
                fileRole="packing_pdf",
                originalFilename="packing.pdf",
                contentType="application/pdf",
                file=upload,
                history_write_token="server-token",
            )

        context = store_file.call_args.kwargs["context"]
        self.assertEqual(context.original_filename, "packing.pdf")
        self.assertEqual(context.content_type, "application/pdf")
        self.assertEqual(response["file_id"], 92)

    def test_save_excel_source_file_rejects_invalid_identifiers(self):
        upload = FakeUpload("source.xlsx")

        with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_excel_source_file(
                    moduleId="jane-outbound-compare",
                    requestId="../invalid",
                    archiveKey="bad-key",
                    fileRole="../../source",
                    originalFilename="source.xlsx",
                    contentType="",
                    file=upload,
                    history_write_token="server-token",
                )

        self.assertEqual(context.exception.status_code, 400)

    def test_save_process_history_result_file_reports_storage_failure(self):
        upload = FakeUpload("result.xlsx")

        with patch.dict(os.environ, {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"}, clear=True), \
             patch.object(
                 process_history_api,
                 "store_uploaded_process_result_file",
                 side_effect=RuntimeError("minio unavailable"),
             ), patch.object(process_history_api.logger, "exception"):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_process_history_result_file(
                    moduleId="jane",
                    requestId="req-remote-1",
                    originalFilename="result.xlsx",
                    moduleName="Jane",
                    status="success",
                    durationMs=0,
                    message="",
                    inputFiles="[]",
                    outputFile="result.xlsx",
                    summary="[]",
                    createdAt=None,
                    contentType="",
                    file=upload,
                    history_write_token="server-token",
                )

        self.assertEqual(context.exception.status_code, 503)

    def test_result_archive_content_conflict_is_a_permanent_409(self):
        upload = FakeUpload("result.xlsx")
        conflict = process_history_api.ProcessHistoryArchiveConflictError(
            "同一 archiveKey 已归档不同内容。"
        )
        with patch.dict(
            os.environ,
            {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"},
            clear=True,
        ), patch.object(
            process_history_api,
            "store_uploaded_process_result_file",
            side_effect=conflict,
        ):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_process_history_result_file(
                    moduleId="jane",
                    requestId="a" * 32,
                    originalFilename="result.xlsx",
                    archiveKey="b" * 32,
                    moduleName="Jane",
                    status="success",
                    durationMs=0,
                    message="",
                    inputFiles="[]",
                    outputFile="result.xlsx",
                    summary="[]",
                    createdAt=None,
                    contentType="",
                    file=upload,
                    history_write_token="server-token",
                )

        self.assertEqual(context.exception.status_code, 409)

    def test_result_archive_tombstone_is_a_permanent_conflict(self):
        upload = FakeUpload("result.xlsx")
        with patch.dict(
            os.environ,
            {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"},
            clear=True,
        ), patch.object(
            process_history_api,
            "store_uploaded_process_result_file",
            side_effect=process_history_api.ProcessHistoryRecordDeletedError(
                "deleted"
            ),
        ):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_process_history_result_file(
                    moduleId="jane",
                    requestId="a" * 32,
                    originalFilename="result.xlsx",
                    moduleName="Jane",
                    status="success",
                    durationMs=0,
                    message="",
                    inputFiles="[]",
                    outputFile="result.xlsx",
                    summary="[]",
                    createdAt=None,
                    contentType="",
                    file=upload,
                    history_write_token="server-token",
                )

        self.assertEqual(context.exception.status_code, 409)

    def test_archive_job_status_retry_and_readiness_endpoints_delegate_safely(self):
        status = {
            "request_id": "a" * 32,
            "status": "retry_wait",
            "message": "后台将自动重试",
            "history_warnings": [],
        }
        readiness = {
            "mode": "remote",
            "ready": False,
            "worker": "running",
            "queued_count": 2,
            "oldest_job_at": "2026-08-30T01:02:03+00:00",
            "issue_code": "archive_config_incomplete",
        }
        with patch.object(
            process_history_api,
            "get_process_history_archive_job",
            return_value=status,
        ) as get_status, patch.object(
            process_history_api,
            "retry_process_history_archive_job",
            return_value={**status, "status": "queued"},
        ) as retry_status, patch.object(
            process_history_api,
            "process_history_archive_readiness",
            return_value=readiness,
        ):
            read_response = process_history_api.read_process_history_archive_job("a" * 32)
            retry_response = process_history_api.retry_process_history_archive("a" * 32)
            readiness_response = process_history_api.read_process_history_archive_readiness()

        self.assertEqual(read_response["status"], "retry_wait")
        self.assertEqual(retry_response["status"], "queued")
        self.assertEqual(readiness_response, {"ok": True, **readiness})
        get_status.assert_called_once()
        retry_status.assert_called_once()

    def test_download_marks_confirmed_missing_object_and_returns_404(self):
        row = {
            "id": 42,
            "bucket": "tos-results",
            "object_key": "process-results/missing.xlsx",
            "original_filename": "missing.xlsx",
            "availability_status": "unknown",
        }
        with patch.object(
            process_history_api,
            "get_process_history_result_file",
            return_value=row,
        ), patch.object(
            process_history_api,
            "get_object_response",
            side_effect=process_history_api.ObjectStorageNotFoundError("missing"),
        ), patch.object(
            process_history_api,
            "mark_process_history_file_availability_if_unchanged",
            return_value=True,
        ) as mark_missing:
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.download_process_history_result_file(42)

        self.assertEqual(context.exception.status_code, 404)
        mark_missing.assert_called_once_with(
            42,
            "missing",
            "object_not_found",
            expected_status="unknown",
            expected_checked_at=None,
            scope=process_history_api.LEGACY_LOCAL_DATA_SCOPE,
        )

    def test_download_does_not_mark_missing_when_object_storage_is_unavailable(self):
        row = {
            "id": 42,
            "bucket": "tos-results",
            "object_key": "process-results/result.xlsx",
            "original_filename": "result.xlsx",
            "availability_status": "unknown",
        }
        with patch.object(
            process_history_api,
            "get_process_history_result_file",
            return_value=row,
        ), patch.object(
            process_history_api,
            "get_object_response",
            side_effect=process_history_api.ObjectStorageUnavailableError("offline"),
        ), patch.object(
            process_history_api,
            "mark_process_history_file_availability_if_unchanged",
        ) as mark_availability, patch.object(process_history_api.logger, "exception"):
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.download_process_history_result_file(42)

        self.assertEqual(context.exception.status_code, 503)
        mark_availability.assert_not_called()

    def test_result_file_upload_rejects_path_traversal_before_storage(self):
        upload = FakeUpload("result.xlsx")
        with patch.dict(
            os.environ,
            {"TOS_PROCESS_HISTORY_WRITE_TOKEN": "server-token"},
            clear=True,
        ), patch.object(process_history_api, "store_uploaded_process_result_file") as store_file:
            with self.assertRaises(process_history_api.HTTPException) as context:
                process_history_api.save_process_history_result_file(
                    moduleId="jane",
                    requestId="a" * 32,
                    originalFilename="../result.xlsx",
                    file=upload,
                    history_write_token="server-token",
                )

        self.assertEqual(context.exception.status_code, 400)
        store_file.assert_not_called()


def build_history_row(overrides=None):
    row = {
        "id": 1,
        "record_id": "jessca-20260630010203",
        "module_id": "jessca",
        "person_id": "jessica",
        "module_name": "Jessica Invoice",
        "status": "success",
        "duration_ms": 1234,
        "message": "completed",
        "input_files_json": '["invoice.xlsx"]',
        "output_file": "D:/outputs/result.xlsx",
        "result_file_id": 42,
        "result_file_name": "result.xlsx",
        "result_file_content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "result_file_size": 128,
        "result_file_sha256": "c" * 64,
        "summary_json": '[{"label":"Rows","value":"18"}]',
        "created_at": datetime(2026, 6, 30, 1, 2, 3),
        "updated_at": datetime(2026, 6, 30, 1, 2, 4),
    }
    if overrides:
        row.update(overrides)
    return row


class FakeObjectResponse:
    def stream(self, _chunk_size):
        yield b"result workbook"

    def close(self):
        return None


class FakeUpload:
    def __init__(
        self,
        filename: str,
        content: bytes = b"result workbook",
        content_type: str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ):
        self.filename = filename
        self.content_type = content_type
        import io
        self.file = io.BytesIO(content)


if __name__ == "__main__":
    unittest.main()
