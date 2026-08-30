from __future__ import annotations

import os
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from typing import Any, Callable

import openpyxl
from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402
from api import jessca_api  # noqa: E402


class FakeJesscaTcInvTemplateModule:
    def process_pdf(
        self,
        tc_invoice_path: str,
        output_dir: str,
        request_id: str = "",
    ) -> dict[str, Any]:
        assert os.path.exists(tc_invoice_path)
        output_path = Path(output_dir) / f"TMS_INV_FS2602006_{request_id}.xlsx"
        workbook = openpyxl.Workbook()
        workbook.active["A1"] = "generated"
        workbook.save(output_path)
        workbook.close()
        return {
            "success": True,
            "message": "TC INV 生成 TMS Invoice 完成",
            "output_path": str(output_path),
            "invoice_number": "FS2602006",
            "invoice_date": date(2026, 2, 2).isoformat(),
            "delivery_date": date(2026, 2, 2).isoformat(),
            "line_count": 6,
            "total_quantity": 18,
            "invoice_total": 4442.39,
            "warnings": [],
        }


class JesscaTcInvTemplateApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(main.app)
        self.temp_dir = tempfile.TemporaryDirectory()
        self.runtime_dir = Path(self.temp_dir.name)
        self._restore_callbacks: list[Callable[[], None]] = []
        self._patch("UPLOAD_DIR", str(self.runtime_dir))
        self._patch("jessca_tc_inv_template_module", FakeJesscaTcInvTemplateModule())
        main.app.openapi_schema = None

    def tearDown(self) -> None:
        for restore in reversed(self._restore_callbacks):
            restore()
        self.temp_dir.cleanup()
        main.app.openapi_schema = None

    def test_process_route_accepts_tc_invoice_file_and_downloads_result(self) -> None:
        response = self.client.post(
            "/api/jessca/tc-inv-template/process",
            files={
                "tc_invoice_file": (
                    "TC INV FS2602006.pdf",
                    b"%PDF-1.4\nfake\n%%EOF",
                    "application/pdf",
                )
            },
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["success"], True)
        self.assertEqual(payload["invoice_number"], "FS2602006")
        self.assertEqual(payload["invoice_date"], "2026-02-02")
        self.assertEqual(payload["delivery_date"], "2026-02-02")
        self.assertEqual(payload["line_count"], 6)
        self.assertEqual(payload["total_quantity"], 18)
        self.assertEqual(payload["invoice_total"], 4442.39)
        self.assertEqual(payload["warnings"], [])
        self.assertEqual(payload["output_file"], f"TMS_INV_FS2602006_{payload['request_id']}.xlsx")
        self.assertNotIn("/", payload["output_file"])
        self.assertNotIn("\\", payload["output_file"])

        download_response = self.client.get(f"/api/jessca/download/{payload['output_file']}")
        self.assertEqual(download_response.status_code, 200)
        workbook = openpyxl.load_workbook(filename=Path(self.runtime_dir) / payload["output_file"])
        try:
            self.assertEqual(workbook.active["A1"].value, "generated")
        finally:
            workbook.close()

    def test_process_route_rejects_non_pdf_upload(self) -> None:
        response = self.client.post(
            "/api/jessca/tc-inv-template/process",
            files={
                "tc_invoice_file": (
                    "source.xlsx",
                    b"not a pdf",
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )

        self.assertEqual(response.status_code, 400)

    def test_process_route_rejects_bad_upload_filename(self) -> None:
        response = self.client.post(
            "/api/jessca/tc-inv-template/process",
            files={
                "tc_invoice_file": (
                    "../secret.pdf",
                    b"%PDF-1.4\nfake\n%%EOF",
                    "application/pdf",
                )
            },
        )

        self.assertEqual(response.status_code, 400)

    def _patch(self, name: str, value: object) -> None:
        original = getattr(jessca_api, name)
        setattr(jessca_api, name, value)
        self._restore_callbacks.append(lambda: setattr(jessca_api, name, original))


if __name__ == "__main__":
    unittest.main()
