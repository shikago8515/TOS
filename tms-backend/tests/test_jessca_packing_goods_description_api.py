from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Callable

import openpyxl
from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402
from api import jessca_packing_goods_description_api  # noqa: E402


class FakeJesscaPackingGoodsDescriptionModule:
    def process_pdfs(
        self,
        packing_paths: list[str],
        output_dir: str,
        request_id: str = "",
    ) -> dict[str, Any]:
        assert len(packing_paths) == 2
        assert all(os.path.exists(path) for path in packing_paths)
        output_path = Path(output_dir) / f"fake_packing_goods_description_{request_id}.xlsx"
        workbook = openpyxl.Workbook()
        worksheet = workbook.active
        worksheet.title = "检测结果"
        worksheet.append(["状态", "源 PDF"])
        worksheet.append(["缺失", os.path.basename(packing_paths[0])])
        worksheet.append(["正常", os.path.basename(packing_paths[1])])
        workbook.save(output_path)
        workbook.close()
        return {
            "success": True,
            "message": "Packing List Goods Description 检测完成",
            "output_path": str(output_path),
            "file_count": 2,
            "record_count": 2,
            "ok_count": 1,
            "missing_count": 1,
            "unrecognized_count": 0,
            "issue_count": 1,
        }


class JesscaPackingGoodsDescriptionApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(main.app)
        self.temp_dir = tempfile.TemporaryDirectory()
        self.runtime_dir = Path(self.temp_dir.name)
        self._restore_callbacks: list[Callable[[], None]] = []
        self._patch("UPLOAD_DIR", str(self.runtime_dir))
        self._patch("jessca_packing_goods_description_module", FakeJesscaPackingGoodsDescriptionModule())
        main.app.openapi_schema = None

    def tearDown(self) -> None:
        for restore in reversed(self._restore_callbacks):
            restore()
        self.temp_dir.cleanup()
        main.app.openapi_schema = None

    def test_process_route_accepts_multiple_packing_files_and_downloads_result(self) -> None:
        response = self.client.post(
            "/api/jessca/packing-goods-description-check/process",
            files=[
                ("packing_file", ("Packing list TS2607018(1).pdf", b"%PDF-1.4\nfake\n%%EOF", "application/pdf")),
                ("packing_file", ("Packing list TS2607013(1).pdf", b"%PDF-1.4\nfake\n%%EOF", "application/pdf")),
            ],
        )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["success"], True)
        self.assertEqual(payload["file_count"], 2)
        self.assertEqual(payload["record_count"], 2)
        self.assertEqual(payload["ok_count"], 1)
        self.assertEqual(payload["missing_count"], 1)
        self.assertEqual(payload["unrecognized_count"], 0)
        self.assertEqual(payload["issue_count"], 1)
        self.assertTrue(payload["output_file"].endswith(".xlsx"))
        self.assertNotIn("/", payload["output_file"])
        self.assertNotIn("\\", payload["output_file"])

        download_response = self.client.get(
            f"/api/jessca/packing-goods-description-check/download/{payload['output_file']}"
        )
        self.assertEqual(download_response.status_code, 200)

    def test_process_route_rejects_non_pdf_upload(self) -> None:
        response = self.client.post(
            "/api/jessca/packing-goods-description-check/process",
            files={
                "packing_file": (
                    "source.xlsx",
                    b"not a pdf",
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )

        self.assertEqual(response.status_code, 400)

    def test_process_route_rejects_bad_upload_filename(self) -> None:
        response = self.client.post(
            "/api/jessca/packing-goods-description-check/process",
            files={
                "packing_file": (
                    "../secret.pdf",
                    b"%PDF-1.4\nfake\n%%EOF",
                    "application/pdf",
                )
            },
        )

        self.assertEqual(response.status_code, 400)

    def test_openapi_declares_response_schema(self) -> None:
        payload = self.client.get("/openapi.json").json()

        process_operation = payload["paths"]["/api/jessca/packing-goods-description-check/process"]["post"]
        request_schema_ref = process_operation["requestBody"]["content"]["multipart/form-data"]["schema"]["$ref"]
        request_schema_name = request_schema_ref.rsplit("/", 1)[-1]
        request_properties = payload["components"]["schemas"][request_schema_name]["properties"]
        self.assertEqual(["packing_file"], sorted(request_properties))

        response_schema = (
            process_operation["responses"]["200"]["content"]["application/json"]["schema"]
        )
        self.assertEqual(
            response_schema["$ref"],
            "#/components/schemas/JesscaPackingGoodsDescriptionResponse",
        )
        properties = payload["components"]["schemas"]["JesscaPackingGoodsDescriptionResponse"]["properties"]
        for key in [
            "success",
            "message",
            "output_file",
            "file_count",
            "record_count",
            "ok_count",
            "missing_count",
            "unrecognized_count",
            "issue_count",
            "result_download_path",
            "history_warnings",
        ]:
            self.assertIn(key, properties)

    def _patch(self, name: str, value: object) -> None:
        original = getattr(jessca_packing_goods_description_api, name)
        setattr(jessca_packing_goods_description_api, name, value)
        self._restore_callbacks.append(lambda: setattr(jessca_packing_goods_description_api, name, original))


if __name__ == "__main__":
    unittest.main()
