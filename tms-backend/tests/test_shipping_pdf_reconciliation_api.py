from __future__ import annotations

import os
import tempfile
import unittest
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import Callable
from unittest.mock import patch

import openpyxl
from fastapi.testclient import TestClient
from reportlab.pdfgen import canvas

import main
from api import shipping_pdf_reconciliation_api as api
from modules.shipping_pdf_reconciliation_module import ShippingPdfReconciliationError
from utils.request_identity import DataScope


class ShippingPdfReconciliationApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(main.app)
        self.temp_dir = tempfile.TemporaryDirectory()
        self.runtime_dir = Path(self.temp_dir.name)
        self._restore_callbacks: list[Callable[[], None]] = []
        self._patch("UPLOAD_DIR", str(self.runtime_dir))
        self.previous_backup_flag = os.environ.get("TOS_EXCEL_UPLOAD_BACKUP_ENABLED")
        os.environ["TOS_EXCEL_UPLOAD_BACKUP_ENABLED"] = "false"

    def tearDown(self) -> None:
        for restore in reversed(self._restore_callbacks):
            restore()
        if self.previous_backup_flag is None:
            os.environ.pop("TOS_EXCEL_UPLOAD_BACKUP_ENABLED", None)
        else:
            os.environ["TOS_EXCEL_UPLOAD_BACKUP_ENABLED"] = self.previous_backup_flag
        self.temp_dir.cleanup()

    def test_process_returns_result_excel_and_shipment_error_invoice(self) -> None:
        excel_bytes = self._source_workbook_bytes()
        pdf_bytes = self._preview_pdf_bytes(shipment_number="-")
        response = self.client.post(
            "/api/shipping-pdf-reconciliation/process",
            files=[
                (
                    "excel_file",
                    (
                        "source.xlsx",
                        excel_bytes,
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ),
                ),
                ("pdf_files", ("preview.pdf", pdf_bytes, "application/pdf")),
            ],
            data={
                "source_module_id": "shipping-automation",
                "trigger_mode": "manual",
            },
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertTrue(payload["success"])
        self.assertEqual(payload["summary"]["shipment_missing_count"], 1)
        self.assertRegex(
            payload["output_file"],
            rf"^VENT_reconciliation_result_\d{{8}}_\d{{6}}_\d{{6}}_{payload['request_id']}\.xlsx$",
        )
        self.assertEqual(payload["history_id"], payload["request_id"])
        self.assertIn("10-07-26-0803", "；".join(payload["rows"][0]["errors"]))

        download = self.client.get(payload["download_path"])
        self.assertEqual(download.status_code, 200)
        workbook = openpyxl.load_workbook(BytesIO(download.content), data_only=False)
        try:
            self.assertEqual(workbook["PDF结果校对"].cell(row=2, column=4).value, "X")
            self.assertEqual(workbook["PDF结果校对"].cell(row=2, column=6).value, "X")
            self.assertEqual(workbook.sheetnames, ["PDF结果校对"])
        finally:
            workbook.close()

    def test_manual_process_requires_pdf(self) -> None:
        with patch.object(api, "record_process_history_failure") as record_failure:
            response = self.client.post(
                "/api/shipping-pdf-reconciliation/process",
                files={
                    "excel_file": (
                        "source.xlsx",
                        self._source_workbook_bytes(),
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    )
                },
                data={
                    "source_module_id": "shipping-automation",
                    "trigger_mode": "manual",
                },
            )
        self.assertEqual(response.status_code, 400)
        self.assertIn("至少上传一份 PDF", response.json()["detail"])
        record_failure.assert_called_once()
        failure_kwargs = record_failure.call_args.kwargs
        self.assertIn("至少上传一份 PDF", failure_kwargs["message"])
        self.assertGreaterEqual(failure_kwargs["duration_ms"], 0)

    def test_manual_process_rejects_non_packing_list_pdf_with_safe_diagnostic(self) -> None:
        response = self.client.post(
            "/api/shipping-pdf-reconciliation/process",
            files=[
                (
                    "excel_file",
                    (
                        "source.xlsx",
                        self._source_workbook_bytes(),
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ),
                ),
                (
                    "pdf_files",
                    ("commercial-invoice.pdf", self._other_document_pdf_bytes(), "application/pdf"),
                ),
            ],
            data={
                "source_module_id": "shipping-automation",
                "trigger_mode": "manual",
            },
        )

        self.assertEqual(response.status_code, 400)
        detail = response.json()["detail"]
        self.assertIn("不是可识别的 Packing List PDF", detail)
        self.assertIn("Shipment Number", detail)
        self.assertIn("Total Cartons", detail)
        self.assertNotIn("INV-SECRET-2026", detail)
        self.assertNotIn(str(self.runtime_dir), detail)

    def test_automatic_process_appends_pdf_sheet_to_shipping_result_workbook(self) -> None:
        response = self.client.post(
            "/api/shipping-pdf-reconciliation/process",
            files=[
                (
                    "excel_file",
                    (
                        "shipping-result.xlsx",
                        self._source_workbook_bytes(),
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ),
                ),
                ("pdf_files", ("preview.pdf", self._preview_pdf_bytes(shipment_number="572716323177"), "application/pdf")),
            ],
            data={
                "source_module_id": "shipping-automation",
                "trigger_mode": "automatic",
            },
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertRegex(
            payload["output_file"],
            rf"^VENT_final_result_\d{{8}}_\d{{6}}_\d{{6}}_{payload['request_id']}\.xlsx$",
        )
        download = self.client.get(payload["download_path"])
        workbook = openpyxl.load_workbook(BytesIO(download.content), data_only=False)
        try:
            self.assertEqual(workbook.sheetnames, ["Sheet", "自动化结果", "PDF结果校对"])
            self.assertEqual(workbook["自动化结果"]["A1"].value, "Shipping执行结果")
            self.assertEqual(workbook["PDF结果校对"].cell(row=2, column=6).value, "✓")
        finally:
            workbook.close()

    def test_automatic_process_requires_at_least_one_pdf(self) -> None:
        response = self.client.post(
            "/api/shipping-pdf-reconciliation/process",
            files={
                "excel_file": (
                    "source.xlsx",
                    self._source_workbook_bytes(),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
            data={
                "source_module_id": "shipping-automation",
                "trigger_mode": "automatic",
                "expected_pdf_count": "1",
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("PDF", response.json()["detail"])

    def test_automatic_process_rejects_incomplete_pdf_batch(self) -> None:
        response = self.client.post(
            "/api/shipping-pdf-reconciliation/process",
            files=[
                (
                    "excel_file",
                    (
                        "source.xlsx",
                        self._source_workbook_bytes(),
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ),
                ),
                ("pdf_files", ("preview.pdf", self._preview_pdf_bytes(shipment_number="572716323177"), "application/pdf")),
            ],
            data={
                "source_module_id": "shipping-automation",
                "trigger_mode": "automatic",
                "expected_pdf_count": "2",
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("预期 2 份", response.json()["detail"])
        self.assertIn("实际收到 1 份", response.json()["detail"])

    def test_process_rejects_oversized_excel_before_processing(self) -> None:
        original_limit = api.MAX_EXCEL_FILE_BYTES
        api.MAX_EXCEL_FILE_BYTES = 16
        self.addCleanup(setattr, api, "MAX_EXCEL_FILE_BYTES", original_limit)

        response = self.client.post(
            "/api/shipping-pdf-reconciliation/process",
            files=[
                (
                    "excel_file",
                    (
                        "source.xlsx",
                        self._source_workbook_bytes(),
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    ),
                ),
                ("pdf_files", ("preview.pdf", self._preview_pdf_bytes(shipment_number="572716323177"), "application/pdf")),
            ],
            data={
                "source_module_id": "shipping-automation",
                "trigger_mode": "automatic",
            },
        )

        self.assertEqual(response.status_code, 413)
        self.assertIn("50 MB", response.json()["detail"])

    def test_processing_failure_is_persisted_with_request_scope(self) -> None:
        with patch.object(
            api.shipping_pdf_reconciliation_module,
            "process",
            side_effect=ShippingPdfReconciliationError("Packing List 内容无法核对。"),
        ), patch.object(api, "record_process_history_failure") as record_failure:
            response = self.client.post(
                "/api/shipping-pdf-reconciliation/process",
                files=[
                    (
                        "excel_file",
                        (
                            "source.xlsx",
                            self._source_workbook_bytes(),
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    ),
                    (
                        "pdf_files",
                        (
                            "preview.pdf",
                            self._preview_pdf_bytes(shipment_number="572716323177"),
                            "application/pdf",
                        ),
                    ),
                ],
                data={
                    "source_module_id": "shipping-automation",
                    "trigger_mode": "manual",
                },
            )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["detail"], "Packing List 内容无法核对。")
        record_failure.assert_called_once()
        failure_kwargs = record_failure.call_args.kwargs
        self.assertEqual(failure_kwargs["module_id"], "shipping-pdf-reconciliation")
        self.assertEqual(failure_kwargs["message"], "Packing List 内容无法核对。")
        self.assertTrue(failure_kwargs["request_id"])
        self.assertGreaterEqual(failure_kwargs["duration_ms"], 0)
        self.assertIsInstance(failure_kwargs["data_scope"], DataScope)

    def _patch(self, name: str, value: object) -> None:
        original = getattr(api, name)
        setattr(api, name, value)
        self._restore_callbacks.append(lambda: setattr(api, name, original))

    @staticmethod
    def _source_workbook_bytes() -> bytes:
        workbook = openpyxl.Workbook()
        worksheet = workbook.active
        worksheet.append(["PO NUMBER", "QTY", "cartons", "PODD DATE", "inv number"])
        worksheet.append(["0902599822", 180, 13, datetime(2026, 7, 7), "10-07-26-0803"])
        worksheet.append(["0902599823", 200, 14, datetime(2026, 7, 7), ""])
        result_sheet = workbook.create_sheet("自动化结果")
        result_sheet["A1"] = "Shipping执行结果"
        output = BytesIO()
        workbook.save(output)
        workbook.close()
        return output.getvalue()

    @staticmethod
    def _preview_pdf_bytes(*, shipment_number: str) -> bytes:
        output = BytesIO()
        document = canvas.Canvas(output)
        lines = [
            "Shipment Number Invoice Number",
            f"{shipment_number} 10-07-26-0803",
            "Actual Manufacturer Consignee",
            "GPS Customer Number Loading Type Ex-Factory Date",
            "960026 CFS: LCL, consolidator load 2026-07-07",
            "Origin From Shipment Country Destination To",
            "Total Quantity 380",
            "Total Cartons 27",
        ]
        y = 800
        for line in lines:
            document.drawString(48, y, line)
            y -= 24
        document.save()
        return output.getvalue()

    @staticmethod
    def _other_document_pdf_bytes() -> bytes:
        output = BytesIO()
        document = canvas.Canvas(output)
        document.drawString(48, 800, "Commercial Invoice")
        document.drawString(48, 776, "Invoice Number INV-SECRET-2026")
        document.drawString(48, 752, "Total Amount 1250.00")
        document.save()
        return output.getvalue()


if __name__ == "__main__":
    unittest.main()
