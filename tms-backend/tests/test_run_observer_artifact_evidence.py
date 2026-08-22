from __future__ import annotations

import io
import unittest

from openpyxl import Workbook

from modules.run_observer_bridge.artifact_evidence import (
    build_artifact_analysis_preview,
    trusted_artifact_payload,
)


class RunObserverArtifactEvidenceTests(unittest.TestCase):
    def test_text_preview_is_bounded_and_redacts_credentials(self) -> None:
        preview = build_artifact_analysis_preview(
            {
                "original_filename": "failure.log",
                "content_type": "text/plain",
            },
            b"run-1 failed api_key=top-secret\nretry stopped",
        )

        self.assertEqual(preview["status"], "ready")
        self.assertEqual(preview["kind"], "text")
        self.assertIn("run-1 failed", preview["text"])
        self.assertNotIn("top-secret", preview["text"])
        self.assertIn("[redacted]", preview["text"])

    def test_excel_preview_exposes_cells_without_macros_or_formulas(self) -> None:
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "异常明细"
        sheet.append(["订单", "状态", "原因"])
        sheet.append(["PO-100", "失败", "缺少供应商编码"])
        buffer = io.BytesIO()
        workbook.save(buffer)
        workbook.close()

        preview = build_artifact_analysis_preview(
            {
                "original_filename": "result.xlsx",
                "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            },
            buffer.getvalue(),
        )

        self.assertEqual(preview["status"], "ready")
        self.assertEqual(preview["kind"], "excel")
        self.assertIn("PO-100", preview["text"])
        self.assertEqual(preview["structure"]["sheets"][0]["name"], "异常明细")

    def test_trusted_payload_uses_database_metadata_only(self) -> None:
        payload = trusted_artifact_payload(
            file_record={
                "id": 91,
                "original_filename": "C:\\private\\result.xlsx",
                "file_role": "result_excel",
                "content_type": "application/x-test",
                "file_size": 123,
                "sha256": "a" * 64,
                "bucket": "must-not-leak",
                "object_key": "must-not-leak",
            },
            preview={"status": "ready", "text": "ok", "structure": {}, "truncated": False},
        )

        self.assertEqual(payload["displayName"], "result.xlsx")
        self.assertEqual(payload["artifactRef"], "tos-download-center:file:91")
        self.assertNotIn("bucket", payload)
        self.assertNotIn("object_key", payload)


if __name__ == "__main__":
    unittest.main()
