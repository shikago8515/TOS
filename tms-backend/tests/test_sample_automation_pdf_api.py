from __future__ import annotations

import base64
from io import BytesIO
import json
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from openpyxl import load_workbook

from api.sample_automation_pdf_api import confirm_pdf_summary, router
from modules.sample_automation_pdf_module import AUTOMATION_ID, BUCKET_KEY, OBJECT_ROOT
from utils.minio_storage import DEFAULT_BUCKET_NAMES


class SampleAutomationPdfApiTests(unittest.IsolatedAsyncioTestCase):
    def test_storage_identity_is_independent(self) -> None:
        self.assertEqual(AUTOMATION_ID, "dispatch-automation")
        self.assertEqual(BUCKET_KEY, "dispatch_automation")
        self.assertEqual(OBJECT_ROOT, "dispatch-automation")
        self.assertEqual(DEFAULT_BUCKET_NAMES[BUCKET_KEY], "tos-dispatch-automation")

    def test_router_exposes_extract_confirm_archive_and_checkpoint(self) -> None:
        paths = {route.path for route in router.routes}
        root = "/automation/dispatch-automation/pdf-summary"
        self.assertIn(f"{root}/extract", paths)
        self.assertIn(f"{root}/confirm", paths)
        self.assertIn(f"{root}/batches/{{batch_id}}/source/download", paths)
        self.assertIn(f"{root}/batches/{{batch_id}}/checkpoint", paths)
        self.assertIn(f"{root}/batches/{{batch_id}}/interrupt", paths)

    async def test_confirm_revalidates_source_shape_and_returns_archived_five_column_workbook(self) -> None:
        extraction = _source_extraction()
        uploads = [{
            "fileName": "SO 660.pdf",
            "content": b"%PDF-test",
            "sha256": "source-sha",
        }]

        def create_batch(record):
            return {
                "batch_id": record["batch_id"],
                "automation_id": record["automation_id"],
                "module_id": record["module_id"],
                "run_id": record["run_id"],
                "batch_name": record["batch_name"],
                "source_file_name": record["source_file_name"],
                "source_file_json": json.dumps(record["source_file"]),
                "checkpoint_json": json.dumps(record["checkpoint"]),
                "status": record["status"],
                "message": record["message"],
                "total_count": record["total_count"],
                "completed_count": 0,
                "failed_count": 0,
                "pending_count": record["pending_count"],
            }

        def create_attempt(record):
            return {
                "attempt_id": record["attempt_id"],
                "batch_id": record["batch_id"],
                "run_id": record["run_id"],
                "mode": record["mode"],
                "status": record["status"],
                "message": record["message"],
            }

        with (
            patch("api.sample_automation_pdf_api._read_pdf_uploads", new=AsyncMock(return_value=uploads)),
            patch("api.sample_automation_pdf_api.extract_pdf_summary", return_value=extraction),
            patch("api.sample_automation_pdf_api.get_minio_bucket", return_value="tos-dispatch-automation"),
            patch("api.sample_automation_pdf_api.put_object_bytes", return_value={"file_size": 123, "sha256": "stored-sha"}),
            patch("api.sample_automation_pdf_api.create_automation_batch", side_effect=create_batch),
            patch("api.sample_automation_pdf_api.create_automation_batch_attempt", side_effect=create_attempt),
        ):
            payload = await confirm_pdf_summary(
                run_id="",
                batch_name="SO 660",
                rows_json=json.dumps([{
                    **extraction["rows"][0],
                    "purchaseOrder": "0902806223",
                    "changeEquipmentId": "9999",
                    "noOfCarton": "3",
                    "poddDate": "2026-07-23",
                    "invoiceNumber": "INV-1111",
                }]),
                pdf_files=[],
            )

        self.assertTrue(payload["ok"])
        self.assertEqual(payload["changeEquipmentIds"], ["1111"])
        workbook = load_workbook(BytesIO(base64.b64decode(payload["fileBase64"])))
        worksheet = workbook["PDF Summary"]
        self.assertEqual(worksheet.max_column, 5)
        self.assertEqual(tuple(cell.value for cell in worksheet[1]), (
            "Purchase Order",
            "Change Equipment ID",
            "No. of Carton",
            "PODD DATE",
            "inv number",
        ))
        self.assertEqual(worksheet["A2"].number_format, "0000000000")
        self.assertEqual(worksheet["B2"].value, "1111")
        self.assertEqual(worksheet["D2"].value.date().isoformat(), "2026-07-23")
        self.assertEqual(worksheet["E2"].value, "INV-1111")

    async def test_confirm_rejects_added_removed_or_reordered_source_rows(self) -> None:
        extraction = _source_extraction()
        uploads = [{"fileName": "SO 660.pdf", "content": b"%PDF-test", "sha256": "source-sha"}]
        with (
            patch("api.sample_automation_pdf_api._read_pdf_uploads", new=AsyncMock(return_value=uploads)),
            patch("api.sample_automation_pdf_api.extract_pdf_summary", return_value=extraction),
        ):
            with self.assertRaises(HTTPException) as context:
                await confirm_pdf_summary(
                    run_id="",
                    batch_name="SO 660",
                    rows_json=json.dumps([{
                        **extraction["rows"][0],
                        "rowId": "forged-row",
                        "poddDate": "2026-07-23",
                        "invoiceNumber": "INV-1111",
                    }]),
                    pdf_files=[],
                )
        self.assertEqual(context.exception.status_code, 400)
        self.assertIn("行数、顺序或源 PDF 标识", str(context.exception.detail))

    async def test_confirm_rejects_carton_total_that_no_longer_matches_source_pdf(self) -> None:
        extraction = _source_extraction()
        uploads = [{"fileName": "SO 660.pdf", "content": b"%PDF-test", "sha256": "source-sha"}]
        with (
            patch("api.sample_automation_pdf_api._read_pdf_uploads", new=AsyncMock(return_value=uploads)),
            patch("api.sample_automation_pdf_api.extract_pdf_summary", return_value=extraction),
        ):
            with self.assertRaises(HTTPException) as context:
                await confirm_pdf_summary(
                    run_id="",
                    batch_name="SO 660",
                    rows_json=json.dumps([{
                        **extraction["rows"][0],
                        "noOfCarton": "2",
                        "poddDate": "2026-07-23",
                        "invoiceNumber": "INV-1111",
                    }]),
                    pdf_files=[],
                )

        self.assertEqual(context.exception.status_code, 422)
        self.assertEqual(context.exception.detail["details"][0]["expected"], 3)
        self.assertEqual(context.exception.detail["details"][0]["confirmed"], 2)


def _source_extraction() -> dict:
    return {
        "rows": [{
            "rowId": "001-source-p1-t1-r2",
            "purchaseOrder": "0902806223",
            "changeEquipmentId": "1111",
            "noOfCarton": "3",
            "sourceId": "001-source",
            "sourceFile": "SO 660.pdf",
            "sourcePage": 1,
            "sourceRow": 2,
            "issues": [],
            "needsReview": False,
        }],
        "sources": [{
            "sourceId": "001-source",
            "fileName": "SO 660.pdf",
            "changeEquipmentIds": ["1111"],
            "batchCount": 1,
            "cartonTotalChecks": [{
                "page": 1,
                "expected": 3,
                "extracted": 3,
                "matched": True,
            }],
        }],
        "summary": {
            "fileCount": 1,
            "rowCount": 1,
            "batchCount": 1,
            "needsReviewCount": 0,
            "warningCount": 0,
        },
    }


if __name__ == "__main__":
    unittest.main()
