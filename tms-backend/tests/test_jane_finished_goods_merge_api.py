from __future__ import annotations

import os
import sys
import tempfile
import unittest
from io import BytesIO
from unittest.mock import patch

from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402
from api import jane_finished_goods_merge_api  # noqa: E402


class JaneFinishedGoodsMergeApiTests(unittest.TestCase):
    def setUp(self) -> None:
        main.app.openapi_schema = None
        self.client = TestClient(main.app)

    def tearDown(self) -> None:
        main.app.openapi_schema = None

    def test_process_route_declares_typed_response_schema(self) -> None:
        payload = self.client.get("/openapi.json").json()

        response_schema = (
            payload["paths"]["/api/jane-finished-goods-merge/process"]["post"]["responses"]["200"]["content"]["application/json"]["schema"]
        )
        self.assertEqual(
            response_schema["$ref"],
            "#/components/schemas/JaneFinishedGoodsMergeProcessResponse",
        )

        process_schema = payload["components"]["schemas"]["JaneFinishedGoodsMergeProcessResponse"]
        for key in [
            "success",
            "message",
            "logs",
            "merged_sheet_count",
            "appended_row_count",
            "new_sheet_count",
            "duplicate_po_count",
            "error_count",
            "output_file",
            "history_warnings",
            "result_download_path",
            "result_download_backend_target",
            "result_file",
        ]:
            self.assertIn(key, process_schema["properties"])

    def test_process_success_keeps_response_shape(self) -> None:
        with tempfile.TemporaryDirectory() as upload_dir:
            output_path = os.path.join(upload_dir, "merged.xlsx")
            with open(output_path, "wb") as output_file:
                output_file.write(b"placeholder merged workbook")

            success_result = {
                "success": True,
                "message": f"Jane 成品表合并完成，结果文件：{output_path}",
                "logs": [f"结果文件：{output_path}"],
                "output_path": output_path,
                "merged_sheet_count": 1,
                "appended_row_count": 2,
                "new_sheet_count": 1,
                "duplicate_po_count": 1,
                "error_count": 1,
            }

            with patch.object(
                jane_finished_goods_merge_api,
                "UPLOAD_DIR",
                upload_dir,
            ), patch.object(
                jane_finished_goods_merge_api.jane_finished_goods_merge_module,
                "process_reports",
                return_value=success_result,
            ), patch.object(
                jane_finished_goods_merge_api,
                "_archive_result_history",
                return_value={"request_id": "req-1", "history_warnings": []},
            ):
                response = self.client.post(
                    "/api/jane-finished-goods-merge/process",
                    data={"order_date": "2026-06-29"},
                    files={
                        "original_file": (
                            "original.xlsx",
                            BytesIO(b"placeholder original workbook"),
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                        "new_order_file": (
                            "new-order.xlsx",
                            BytesIO(b"placeholder new workbook"),
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    },
                )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "success": True,
                "message": "Jane 成品表合并完成，结果文件：merged.xlsx",
                "logs": ["结果文件：merged.xlsx"],
                "merged_sheet_count": 1,
                "appended_row_count": 2,
                "new_sheet_count": 1,
                "duplicate_po_count": 1,
                "error_count": 1,
                "output_file": "merged.xlsx",
                "request_id": "req-1",
                "history_warnings": [],
            },
        )

    def test_rejects_non_excel_upload(self) -> None:
        response = self.client.post(
            "/api/jane-finished-goods-merge/process",
            files={
                "original_file": (
                    "original.txt",
                    BytesIO(b"not excel"),
                    "text/plain",
                ),
                "new_order_file": (
                    "new-order.xlsx",
                    BytesIO(b"placeholder new workbook"),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                ),
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn(".xlsx", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()
