from __future__ import annotations

import base64
import asyncio
import json
import unittest
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from api.inspection_report_storage_api import (
    _normalize_manual_po_numbers,
    _normalize_report_date,
    _normalize_source_mode,
    create_batch,
    create_attempt,
    executor_router,
    router,
    write_executor_checkpoint,
)
from modules.inspection_report_storage_module import (
    AUTOMATION_ID,
    BUCKET_KEY,
    OBJECT_ROOT,
    InspectionReportAttemptPayload,
    InspectionReportCheckpointFilePayload,
    InspectionReportCheckpointPayload,
    batch_payload,
    build_restart_checkpoint,
    create_restart_attempt_and_reset_batch,
    merge_checkpoint,
    normalize_batch_status,
    store_checkpoint_file,
    stored_file_payload,
)
from utils.automation_checkpoint_capability import (
    issue_automation_checkpoint_capability,
    verify_automation_checkpoint_capability,
)
from utils.request_identity import DataScope


def _run_async(awaitable):
    return asyncio.run(awaitable)


class InspectionReportStorageContractTest(unittest.TestCase):
    def test_uses_independent_module_and_storage_names(self) -> None:
        self.assertEqual(AUTOMATION_ID, "inspection-report-auto-download")
        self.assertEqual(BUCKET_KEY, "inspection_report_auto_download")
        self.assertEqual(OBJECT_ROOT, "inspection-report-auto-download")

    def test_exposes_complete_batch_lifecycle_routes(self) -> None:
        paths = {route.path for route in router.routes}

        self.assertIn("/automation/inspection-report-auto-download/batches", paths)
        self.assertIn("/automation/inspection-report-auto-download/batches/latest", paths)
        self.assertIn("/automation/inspection-report-auto-download/batches/{batch_id}", paths)
        self.assertIn(
            "/automation/inspection-report-auto-download/batches/{batch_id}/source/download",
            paths,
        )
        self.assertIn(
            "/automation/inspection-report-auto-download/batches/{batch_id}/attempts",
            paths,
        )
        self.assertIn(
            "/automation/inspection-report-auto-download/batches/{batch_id}/checkpoint",
            paths,
        )
        self.assertIn(
            "/automation/inspection-report-auto-download/batches/{batch_id}/interrupt",
            paths,
        )
        executor_paths = {route.path for route in executor_router.routes}
        self.assertIn(
            "/automation-executor/inspection-report-auto-download/batches/{batch_id}/checkpoint",
            executor_paths,
        )

    def test_application_routes_inspection_batch_create_to_specific_endpoint(self) -> None:
        from main import app

        def fake_create_automation_batch(batch):
            return {
                **batch,
                "source_file_json": json.dumps(batch["source_file"], ensure_ascii=False),
                "checkpoint_json": json.dumps(batch["checkpoint"], ensure_ascii=False),
            }

        with (
            patch("api.inspection_report_storage_api.get_minio_bucket", return_value="tos-inspection-report-auto-download"),
            patch(
                "api.inspection_report_storage_api.put_object_bytes",
                return_value={"file_size": 128, "sha256": "a" * 64},
            ),
            patch(
                "api.inspection_report_storage_api.create_automation_batch",
                side_effect=fake_create_automation_batch,
            ),
        ):
            response = TestClient(app).post(
                "/api/automation/inspection-report-auto-download/batches",
                data={
                    "run_id": "",
                    "batch_name": "route dispatch",
                    "po_numbers": "[]",
                    "source_mode": "report-date",
                    "report_date_from": "2026-06-01",
                    "report_date_to": "2026-08-04",
                    "date_filter_mode": "range",
                    "inspectors": json.dumps(["Andy Kang", "Blair Yang"]),
                    "factories": json.dumps([{"id": "fact-1", "code": "1L8006", "domainId": "VDID2605-000318", "name": "Factory A"}]),
                    "filter_fields": json.dumps({"factory": {"fieldId": "factory", "label": "Factory Name", "type": "Hyperlink"}}),
                },
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["batch"]["sourceMode"], "report-date")

    def test_excel_batch_explicitly_rejects_xlsm(self) -> None:
        from main import app

        response = TestClient(app).post(
            "/api/automation/inspection-report-auto-download/batches",
            data={
                "run_id": "",
                "batch_name": "macro workbook",
                "po_numbers": "[]",
                "source_mode": "excel",
            },
            files={
                "source_file": (
                    "inspection-report.xlsm",
                    b"macro-enabled-workbook",
                    "application/vnd.ms-excel.sheet.macroEnabled.12",
                ),
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json()["detail"],
            "Inspection Report 自动化批次仅支持 .xls 或 .xlsx 文件，不支持 .xlsm。",
        )

    def test_report_date_batch_does_not_require_source_file(self) -> None:
        captured_batch = {}

        def fake_create_automation_batch(batch):
            captured_batch.update(batch)
            return {
                **batch,
                "source_file_json": json.dumps(batch["source_file"], ensure_ascii=False),
                "checkpoint_json": json.dumps(batch["checkpoint"], ensure_ascii=False),
            }

        with (
            patch("api.inspection_report_storage_api.get_minio_bucket", return_value="tos-inspection-report-auto-download"),
            patch(
                "api.inspection_report_storage_api.put_object_bytes",
                return_value={"file_size": 128, "sha256": "a" * 64},
            ) as put_object,
            patch(
                "api.inspection_report_storage_api.create_automation_batch",
                side_effect=fake_create_automation_batch,
            ),
        ):
            response = _run_async(create_batch(
                run_id="",
                batch_name="2026-06-01 至 2026-08-04",
                po_numbers="[]",
                source_mode="report-date",
                report_date_from="2026-06-01",
                report_date_to="2026-08-04",
                date_filter_mode="range",
                inspectors=json.dumps(["Andy Kang"]),
                factories=json.dumps([{"id": "fact-1", "code": "1L8006", "domainId": "VDID2605-000318", "name": "Factory A"}]),
                filter_fields=json.dumps({"reportDate": {"fieldId": "reportDate"}}),
                source_file=None,
            ))

        self.assertTrue(response["ok"])
        self.assertEqual(response["batch"]["sourceMode"], "report-date")
        self.assertEqual(response["batch"]["reportDateFrom"], "2026-06-01")
        self.assertEqual(response["batch"]["reportDateTo"], "2026-08-04")
        self.assertEqual(response["batch"]["dateFilterMode"], "range")
        self.assertEqual(response["batch"]["inspectors"], ["Andy Kang"])
        self.assertEqual(response["batch"]["factories"][0]["name"], "Factory A")
        self.assertEqual(response["batch"]["factories"][0]["domainId"], "VDID2605-000318")
        self.assertEqual(captured_batch["source_file_name"], "report-date-query.json")
        self.assertEqual(put_object.call_args.kwargs["content_type"], "application/json")

    def test_manual_po_batch_does_not_require_source_file(self) -> None:
        captured_batch = {}

        def fake_create_automation_batch(batch):
            captured_batch.update(batch)
            return {
                **batch,
                "source_file_json": json.dumps(batch["source_file"], ensure_ascii=False),
                "checkpoint_json": json.dumps(batch["checkpoint"], ensure_ascii=False),
            }

        with (
            patch("api.inspection_report_storage_api.get_minio_bucket", return_value="tos-inspection-report-auto-download"),
            patch(
                "api.inspection_report_storage_api.put_object_bytes",
                return_value={"file_size": 64, "sha256": "b" * 64},
            ),
            patch(
                "api.inspection_report_storage_api.create_automation_batch",
                side_effect=fake_create_automation_batch,
            ),
        ):
            response = _run_async(create_batch(
                run_id="",
                batch_name="manual PO",
                po_numbers='["0902769037", "0902768928"]',
                source_mode="manual-po",
                report_date_from="",
                report_date_to="",
                source_file=None,
            ))

        self.assertTrue(response["ok"])
        self.assertEqual(response["batch"]["sourceMode"], "manual-po")
        self.assertEqual(
            response["batch"]["sourceFile"]["manualPoNumbers"],
            ["0902769037", "0902768928"],
        )
        self.assertEqual(captured_batch["source_file_name"], "manual-po-list.json")

    def test_source_only_batch_is_not_resumable(self) -> None:
        payload = batch_payload({
            "batch_id": "irad-20260728090000-abcdef12",
            "automation_id": AUTOMATION_ID,
            "module_id": AUTOMATION_ID,
            "status": "pending",
            "total_count": 0,
            "completed_count": 0,
            "failed_count": 0,
            "pending_count": 0,
        })

        self.assertIsNotNone(payload)
        self.assertFalse(payload["resumable"])

    def test_manual_po_source_is_split_and_deduplicated(self) -> None:
        self.assertEqual(
            _normalize_manual_po_numbers('["0902769037", "0902768928", "0902769037"]'),
            ["0902769037", "0902768928"],
        )
        self.assertEqual(
            _normalize_manual_po_numbers("0902769037, 0902768928；0902599923"),
            ["0902769037", "0902768928", "0902599923"],
        )

    def test_report_date_source_metadata_is_exposed(self) -> None:
        created_at_utc = datetime(2026, 7, 30, 2, 34, 45, tzinfo=timezone.utc)
        updated_at_utc = datetime(2026, 7, 30, 3, 46, 0, tzinfo=timezone.utc)
        payload = batch_payload({
            "batch_id": "irad-20260728090000-date0001",
            "automation_id": AUTOMATION_ID,
            "module_id": AUTOMATION_ID,
            "status": "pending",
            "source_file_json": (
                '{"sourceMode":"report-date","sourceType":"report-date",'
                '"reportDateFrom":"2026-07-24","reportDateTo":"2026-07-28"}'
            ),
            "total_count": 0,
            "completed_count": 0,
            "failed_count": 0,
            "pending_count": 0,
            "created_at": datetime(2026, 7, 30, 10, 34, 45),
            "updated_at": datetime(2026, 7, 30, 11, 46, 0),
            "created_at_epoch": int(created_at_utc.timestamp()),
            "updated_at_epoch": int(updated_at_utc.timestamp()),
        })

        self.assertEqual(payload["sourceMode"], "report-date")
        self.assertEqual(payload["reportDateFrom"], "2026-07-24")
        self.assertEqual(payload["reportDateTo"], "2026-07-28")
        self.assertEqual(payload["createdAt"], "2026-07-30T02:34:45Z")
        self.assertEqual(payload["updatedAt"], "2026-07-30T03:46:00Z")
        self.assertEqual(payload["createdAtBeijing"], "2026-07-30 10:34:45")
        self.assertEqual(payload["updatedAtBeijing"], "2026-07-30 11:46:00")

    def test_report_date_input_normalization(self) -> None:
        self.assertEqual(_normalize_source_mode("date"), "report-date")
        self.assertEqual(_normalize_source_mode("manual-po-list"), "manual-po")
        self.assertEqual(_normalize_report_date("2026-07-28", "开始日期"), "2026-07-28")

    def test_failed_batch_with_completed_items_is_partial(self) -> None:
        self.assertEqual(
            normalize_batch_status(
                "failed",
                {"total": 3, "completed": 1, "failed": 1, "pending": 1},
            ),
            "partial",
        )
        self.assertEqual(
            normalize_batch_status(
                "failed",
                {"total": 3, "completed": 0, "failed": 1, "pending": 2},
            ),
            "failed",
        )

    def test_checkpoint_pdf_uses_stable_idempotent_object_key(self) -> None:
        content = b"%PDF-1.7\ninspection report"
        payload = InspectionReportCheckpointPayload(
            runId="run-1",
            attemptId="attempt-1",
            files=[],
        )
        file_payload = InspectionReportCheckpointFilePayload(
            fileName="0902769037.pdf",
            fileRole="inspection_report_pdf",
            contentType="application/pdf",
            contentBase64=base64.b64encode(content).decode("ascii"),
            idempotencyKey="inspection-report-0902769037-QCR2607-1",
        )
        batch = {
            "batch_id": "irad-1",
            "run_id": "run-1",
            "bucket": "tos-inspection-report-auto-download",
            "object_prefix": "inspection-report-auto-download/2026-07-29/irad-1",
        }
        object_keys: list[str] = []

        def fake_put_object_bytes(**kwargs):
            object_keys.append(kwargs["object_key"])
            return {"file_size": len(kwargs["content"]), "sha256": "a" * 64}

        def fake_insert_automation_run_file(row):
            return {**row, "id": 1}

        with (
            patch(
                "modules.inspection_report_storage_module.put_object_bytes",
                side_effect=fake_put_object_bytes,
            ),
            patch(
                "modules.inspection_report_storage_module.insert_automation_run_file",
                side_effect=fake_insert_automation_run_file,
            ),
        ):
            first = store_checkpoint_file(batch, payload, file_payload)
            second = store_checkpoint_file(batch, payload, file_payload)

        self.assertEqual(object_keys[0], object_keys[1])
        self.assertIn(
            "/attempt-1/inspection_report_pdf/inspection-report-0902769037-QCR2607-1-",
            object_keys[0],
        )
        self.assertEqual(first["object_key"], second["object_key"])

    def test_stored_file_payload_preserves_object_metadata(self) -> None:
        payload = stored_file_payload({
            "id": 17,
            "file_role": "inspection_report_pdf",
            "bucket": "tos-inspection-report-auto-download",
            "object_key": "inspection-report-auto-download/run/0902769037.pdf",
            "original_filename": "0902769037.pdf",
            "content_type": "application/pdf",
            "file_size": 1_188_059,
            "sha256": "a" * 64,
        })

        self.assertEqual(payload["contentType"], "application/pdf")
        self.assertEqual(payload["fileSize"], 1_188_059)
        self.assertEqual(payload["sha256"], "a" * 64)

    def test_pending_snapshot_does_not_erase_completed_item(self) -> None:
        existing = {
            "items": [
                {"no": "0902769037", "status": "success", "message": "stored"},
                {"no": "0902768928", "status": "failed", "message": "retry"},
            ],
            "groupResults": [],
        }
        payload = InspectionReportCheckpointPayload(
            mode="continue",
            status="interrupted",
            checkpoint={
                "items": [
                    {"no": "0902769037", "status": "pending", "message": ""},
                    {"no": "0902768928", "status": "pending", "message": ""},
                ],
            },
        )

        merged = merge_checkpoint(existing, payload, [])
        by_number = {item["no"]: item for item in merged["items"]}

        self.assertEqual(by_number["0902769037"]["status"], "success")
        self.assertEqual(by_number["0902769037"]["message"], "stored")
        self.assertEqual(by_number["0902768928"]["status"], "pending")

    def test_pre_discovery_failure_does_not_shrink_date_batch(self) -> None:
        existing = {
            "status": "interrupted",
            "totalCount": 15,
            "completedCount": 2,
            "failedCount": 0,
            "pendingCount": 13,
            "items": [
                {"no": "PO-001", "status": "success"},
                {"no": "PO-002", "status": "success"},
            ],
            "groupResults": [
                {"no": "PO-001", "ok": True},
                {"no": "PO-002", "ok": True},
            ],
        }
        payload = InspectionReportCheckpointPayload(
            mode="continue",
            status="failed",
            message="fetch failed",
            checkpoint={
                "totalCount": 2,
                "completedCount": 2,
                "failedCount": 0,
                "pendingCount": 0,
                "items": [
                    {"no": "PO-001", "status": "success"},
                    {"no": "PO-002", "status": "success"},
                ],
                "groupResults": [
                    {"no": "PO-001", "ok": True},
                    {"no": "PO-002", "ok": True},
                ],
                "result": {
                    "ok": False,
                    "message": "fetch failed",
                    "totalInspectionReportCount": 2,
                    "completedInspectionReportCount": 2,
                },
            },
            result={
                "ok": False,
                "message": "fetch failed",
                "totalInspectionReportCount": 2,
                "completedInspectionReportCount": 2,
            },
        )

        merged = merge_checkpoint(existing, payload, [])

        self.assertEqual(merged["status"], "partial")
        self.assertEqual(merged["totalCount"], 15)
        self.assertEqual(merged["completedCount"], 2)
        self.assertEqual(merged["failedCount"], 0)
        self.assertEqual(merged["pendingCount"], 13)
        self.assertEqual(len(merged["items"]), 2)
        self.assertEqual(len(merged["groupResults"]), 2)

    def test_incremental_retry_ignores_stale_previous_result_counts(self) -> None:
        existing = {
            "status": "partial",
            "totalCount": 3,
            "completedCount": 1,
            "failedCount": 2,
            "pendingCount": 0,
            "items": [
                {"no": "QCR-001", "status": "success"},
                {"no": "QCR-002", "status": "failed"},
                {"no": "QCR-003", "status": "failed"},
            ],
            "groupResults": [
                {"no": "QCR-001", "ok": True},
                {"no": "QCR-002", "ok": False},
                {"no": "QCR-003", "ok": False},
            ],
            "result": {
                "totalInspectionReportCount": 3,
                "downloadedInspectionReportCount": 1,
                "failedInspectionReportCount": 2,
            },
        }
        payload = InspectionReportCheckpointPayload(
            mode="retry-failed",
            status="running",
            checkpoint={
                "totalCount": 3,
                "completedCount": 2,
                "failedCount": 1,
                "pendingCount": 0,
                "items": [{"no": "QCR-002", "status": "success"}],
                "groupResults": [{"no": "QCR-002", "ok": True}],
            },
            groupResult={"no": "QCR-002", "ok": True},
        )

        merged = merge_checkpoint(existing, payload, [])

        self.assertEqual(merged["totalCount"], 3)
        self.assertEqual(merged["completedCount"], 2)
        self.assertEqual(merged["failedCount"], 1)
        self.assertEqual(merged["pendingCount"], 0)
        self.assertEqual(merged["result"]["failedInspectionReportCount"], 2)

    def test_terminal_retry_repairs_previously_inflated_total(self) -> None:
        existing = {
            "status": "running",
            "totalCount": 317,
            "completedCount": 280,
            "failedCount": 37,
            "pendingCount": 0,
            "items": [
                {"no": "QCR-001", "status": "success"},
                {"no": "QCR-002", "status": "success"},
                {"no": "QCR-003", "status": "failed"},
            ],
            "groupResults": [
                {"no": "QCR-001", "ok": True},
                {"no": "QCR-002", "ok": True},
                {"no": "QCR-003", "ok": False},
            ],
            "result": {
                "totalInspectionReportCount": 3,
                "downloadedInspectionReportCount": 1,
                "failedInspectionReportCount": 2,
            },
        }
        final_result = {
            "totalInspectionReportCount": 3,
            "downloadedInspectionReportCount": 2,
            "failedInspectionReportCount": 1,
        }
        payload = InspectionReportCheckpointPayload(
            mode="retry-failed",
            status="partial",
            checkpoint={
                "totalCount": 3,
                "completedCount": 2,
                "failedCount": 1,
                "pendingCount": 0,
                "items": existing["items"],
                "groupResults": existing["groupResults"],
            },
            result=final_result,
        )

        merged = merge_checkpoint(existing, payload, [])

        self.assertEqual(merged["totalCount"], 3)
        self.assertEqual(merged["completedCount"], 2)
        self.assertEqual(merged["failedCount"], 1)
        self.assertEqual(merged["pendingCount"], 0)
        self.assertEqual(merged["status"], "partial")

    def test_290_item_retry_batch_never_inflates_to_317(self) -> None:
        successful_numbers = [f"QCR-{index:03d}" for index in range(1, 254)]
        failed_numbers = [f"QCR-{index:03d}" for index in range(254, 291)]
        existing = {
            "status": "partial",
            "totalCount": 290,
            "completedCount": 253,
            "failedCount": 37,
            "pendingCount": 0,
            "items": [
                *[{"no": number, "status": "success"} for number in successful_numbers],
                *[{"no": number, "status": "failed"} for number in failed_numbers],
            ],
            "groupResults": [
                *[{"no": number, "ok": True} for number in successful_numbers],
                *[{"no": number, "ok": False} for number in failed_numbers],
            ],
            "result": {
                "totalInspectionReportCount": 290,
                "downloadedInspectionReportCount": 253,
                "failedInspectionReportCount": 37,
            },
        }

        for recovered_count, number in enumerate(failed_numbers[:27], start=1):
            existing = merge_checkpoint(
                existing,
                InspectionReportCheckpointPayload(
                    mode="retry-failed",
                    status="running",
                    checkpoint={
                        "totalCount": 290,
                        "completedCount": 253 + recovered_count,
                        "failedCount": 37 - recovered_count,
                        "pendingCount": 0,
                        "items": [{"no": number, "status": "success"}],
                        "groupResults": [{"no": number, "ok": True}],
                    },
                    groupResult={"no": number, "ok": True},
                ),
                [],
            )
            self.assertEqual(existing["totalCount"], 290)

        final_result = {
            "totalInspectionReportCount": 278,
            "downloadedInspectionReportCount": 268,
            "failedInspectionReportCount": 10,
        }
        merged = merge_checkpoint(
            existing,
            InspectionReportCheckpointPayload(
                mode="retry-failed",
                status="partial",
                checkpoint={
                    "totalCount": 290,
                    "completedCount": 280,
                    "failedCount": 10,
                    "pendingCount": 0,
                    "items": existing["items"],
                    "groupResults": existing["groupResults"],
                },
                result=final_result,
            ),
            [],
        )

        self.assertEqual(merged["totalCount"], 290)
        self.assertEqual(merged["completedCount"], 280)
        self.assertEqual(merged["failedCount"], 10)
        self.assertEqual(merged["pendingCount"], 0)

    def test_restart_checkpoint_clears_business_completion_and_preserves_archives(self) -> None:
        restarted_at = datetime(2026, 7, 29, 9, 30, 0)
        checkpoint = build_restart_checkpoint(
            {
                "batch_id": "irad-restart",
                "run_id": "run-001",
                "total_count": 2,
                "checkpoint_json": {
                    "batchId": "irad-restart",
                    "status": "partial",
                    "completedCount": 1,
                    "failedCount": 1,
                    "pendingCount": 0,
                    "items": [
                        {
                            "no": "PO-001",
                            "status": "success",
                            "poNumbers": ["PO-001"],
                            "storedFiles": [{"downloadPath": "/api/files/1"}],
                        },
                        {
                            "no": "PO-002",
                            "status": "failed",
                            "poNumbers": ["PO-002"],
                            "message": "failed",
                        },
                    ],
                    "groupResults": [{"no": "PO-001", "ok": True}],
                    "result": {"ok": False},
                    "storedFiles": [{"downloadPath": "/api/files/1"}],
                },
            },
            attempt_id="attempt-restart",
            restarted_at=restarted_at,
        )

        self.assertEqual(checkpoint["attemptId"], "attempt-restart")
        self.assertEqual(checkpoint["mode"], "restart")
        self.assertEqual(checkpoint["status"], "running")
        self.assertEqual(checkpoint["completedCount"], 0)
        self.assertEqual(checkpoint["failedCount"], 0)
        self.assertEqual(checkpoint["pendingCount"], 2)
        self.assertEqual(checkpoint["groupResults"], [])
        self.assertNotIn("result", checkpoint)
        self.assertEqual(
            [(item["no"], item["status"]) for item in checkpoint["items"]],
            [("PO-001", "pending"), ("PO-002", "pending")],
        )
        self.assertTrue(all("storedFiles" not in item for item in checkpoint["items"]))
        self.assertEqual(checkpoint["storedFiles"], [{"downloadPath": "/api/files/1"}])
        self.assertEqual(checkpoint["restartedAt"], restarted_at.isoformat())

    @patch("modules.inspection_report_storage_module.get_automation_batch_attempt")
    @patch("modules.inspection_report_storage_module.get_automation_batch")
    @patch("modules.inspection_report_storage_module.mysql_connection")
    @patch("modules.inspection_report_storage_module.ensure_schema")
    def test_restart_attempt_and_batch_reset_share_one_transaction(
        self,
        ensure_schema_mock,
        mysql_connection_mock,
        get_batch_mock,
        get_attempt_mock,
    ) -> None:
        connection = MagicMock()
        cursor = MagicMock()
        mysql_connection_mock.return_value.__enter__.return_value = connection
        connection.cursor.return_value.__enter__.return_value = cursor
        cursor.fetchone.return_value = {
            "batch_id": "irad-restart",
            "automation_id": AUTOMATION_ID,
            "run_id": "run-001",
            "total_count": 2,
            "checkpoint_json": {
                "items": [
                    {"no": "PO-001", "status": "success"},
                    {"no": "PO-002", "status": "failed"},
                ],
            },
        }
        get_batch_mock.return_value = {"batch_id": "irad-restart"}
        get_attempt_mock.return_value = {"attempt_id": "attempt-restart"}

        batch, attempt = create_restart_attempt_and_reset_batch(
            "irad-restart",
            attempt_id="attempt-restart",
            run_id="run-001",
            started_at=datetime(2026, 7, 29, 9, 30, 0),
        )

        ensure_schema_mock.assert_called_once_with()
        mysql_connection_mock.assert_called_once_with()
        self.assertEqual(cursor.execute.call_count, 4)
        executed_sql = [" ".join(call.args[0].split()) for call in cursor.execute.call_args_list]
        self.assertIn("FOR UPDATE", executed_sql[0])
        self.assertIn("UPDATE tos_automation_batch_attempts", executed_sql[1])
        self.assertIn("status = 'interrupted'", executed_sql[1])
        self.assertIn("INSERT INTO tos_automation_batch_attempts", executed_sql[2])
        self.assertIn("UPDATE tos_automation_batches", executed_sql[3])
        connection.commit.assert_called_once_with()
        connection.rollback.assert_not_called()
        self.assertEqual(batch["batch_id"], "irad-restart")
        self.assertEqual(attempt["attempt_id"], "attempt-restart")

    @patch("api.inspection_report_storage_api.create_restart_attempt_and_reset_batch")
    @patch("api.inspection_report_storage_api._require_batch")
    def test_restart_attempt_reuses_batch_and_returns_reset_state(
        self,
        require_batch,
        restart_attempt,
    ) -> None:
        require_batch.return_value = {
            "batch_id": "irad-restart",
            "automation_id": AUTOMATION_ID,
        }
        restart_attempt.return_value = (
            {
                "batch_id": "irad-restart",
                "automation_id": AUTOMATION_ID,
                "module_id": AUTOMATION_ID,
                "run_id": "run-001",
                "status": "running",
                "total_count": 2,
                "completed_count": 0,
                "failed_count": 0,
                "pending_count": 2,
                "checkpoint_json": {
                    "attemptId": "attempt-restart",
                    "mode": "restart",
                    "status": "running",
                    "items": [
                        {"no": "PO-001", "status": "pending"},
                        {"no": "PO-002", "status": "pending"},
                    ],
                },
            },
            {
                "attempt_id": "attempt-restart",
                "batch_id": "irad-restart",
                "run_id": "run-001",
                "mode": "restart",
                "status": "running",
            },
        )

        result = create_attempt(
            "irad-restart",
            InspectionReportAttemptPayload(runId="run-001", mode="restart"),
        )

        self.assertTrue(result["ok"])
        self.assertEqual(result["batch"]["batchId"], "irad-restart")
        self.assertEqual(result["batch"]["completedCount"], 0)
        self.assertEqual(result["batch"]["pendingCount"], 2)
        self.assertEqual(result["attempt"]["attemptId"], "attempt-restart")
        self.assertEqual(result["attempt"]["mode"], "restart")
        restart_attempt.assert_called_once()
        call = restart_attempt.call_args
        self.assertEqual(call.args[0], "irad-restart")
        self.assertEqual(call.kwargs["run_id"], "run-001")
        self.assertTrue(call.kwargs["attempt_id"].startswith("irad-attempt-"))

    @patch("api.inspection_report_storage_api.resolve_automation_checkpoint_signing_key")
    @patch("api.inspection_report_storage_api.create_automation_batch_attempt")
    @patch("api.inspection_report_storage_api._require_batch")
    def test_owner_attempt_returns_bound_checkpoint_capability(
        self,
        require_batch,
        create_attempt_record,
        resolve_signing_key,
    ) -> None:
        signing_key = "inspection-report-checkpoint-signing-key-1234567890"
        scope = DataScope(
            tenant_id="tenant-1",
            user_id="user-1",
            username="lupen",
            permissions=("tos.portal.use",),
            visibility="owner",
        )
        require_batch.return_value = {
            "batch_id": "irad-owner",
            "automation_id": AUTOMATION_ID,
            "run_id": "run-owner",
        }
        create_attempt_record.return_value = {
            "attempt_id": "attempt-owner",
            "batch_id": "irad-owner",
            "run_id": "run-owner",
            "mode": "new",
            "status": "running",
        }
        resolve_signing_key.return_value = signing_key

        result = create_attempt(
            "irad-owner",
            InspectionReportAttemptPayload(runId="run-owner", mode="new"),
            scope=scope,
        )

        attempt = result["attempt"]
        self.assertEqual(
            attempt["checkpointPath"],
            "/api/automation-executor/inspection-report-auto-download/batches/irad-owner/checkpoint",
        )
        claims = verify_automation_checkpoint_capability(signing_key, attempt["checkpointToken"])
        self.assertEqual(claims.automation_id, AUTOMATION_ID)
        self.assertEqual(claims.batch_id, "irad-owner")
        self.assertEqual(claims.attempt_id, "attempt-owner")
        self.assertEqual(claims.run_id, "run-owner")
        self.assertEqual(claims.tenant_id, "tenant-1")
        self.assertEqual(claims.user_id, "user-1")

    @patch("api.inspection_report_storage_api.write_checkpoint")
    @patch("api.inspection_report_storage_api.resolve_automation_checkpoint_signing_key")
    def test_executor_checkpoint_uses_capability_owner_scope(
        self,
        resolve_signing_key,
        write_checkpoint,
    ) -> None:
        signing_key = "inspection-report-checkpoint-signing-key-1234567890"
        token, _claims = issue_automation_checkpoint_capability(
            signing_key,
            automation_id=AUTOMATION_ID,
            batch_id="irad-owner",
            attempt_id="attempt-owner",
            run_id="run-owner",
            tenant_id="tenant-1",
            user_id="user-1",
            username="lupen",
            visibility="owner",
        )
        resolve_signing_key.return_value = signing_key
        write_checkpoint.return_value = {"ok": True}
        payload = InspectionReportCheckpointPayload(
            runId="run-owner",
            attemptId="attempt-owner",
            status="success",
        )

        result = write_executor_checkpoint(
            "irad-owner",
            payload,
            checkpoint_token=token,
        )

        self.assertEqual(result, {"ok": True})
        forwarded_scope = write_checkpoint.call_args.kwargs["scope"]
        self.assertEqual(forwarded_scope.tenant_id, "tenant-1")
        self.assertEqual(forwarded_scope.user_id, "user-1")
        self.assertEqual(forwarded_scope.username, "lupen")
        self.assertEqual(forwarded_scope.visibility, "owner")


if __name__ == "__main__":
    unittest.main()
