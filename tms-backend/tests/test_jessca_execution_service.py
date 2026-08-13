from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.jessca_execution_service import (  # noqa: E402
    JesscaExecutionRequest,
    JesscaExecutionService,
)


class FakeJesscaModule:
    def __init__(self, generated_output_path: str) -> None:
        self.generated_output_path = generated_output_path
        self.last_invoice_paths: list[str] = []
        self.last_reference_path = ""
        self.last_output_dir = ""
        self.last_tc_invoice_path: str | None = None
        self.last_tc_invoice_paths: list[str] | None = None

    def process_invoices(
        self,
        invoice_paths: list[str],
        reference_path: str,
        output_dir: str,
        *,
        tc_invoice_path: str | None = None,
        tc_invoice_paths: list[str] | None = None,
    ) -> dict[str, object]:
        self.last_invoice_paths = invoice_paths
        self.last_reference_path = reference_path
        self.last_output_dir = output_dir
        self.last_tc_invoice_path = tc_invoice_path
        self.last_tc_invoice_paths = tc_invoice_paths
        return {
            "success": True,
            "message": f"结果已保存到 {self.generated_output_path}",
            "logs": [f"输出: {self.generated_output_path}"],
            "invoice_count": len(invoice_paths),
            "total_items": 3,
            "matches": {"matched": 2},
            "diagnostics": {"reference": "ok"},
            "output_path": self.generated_output_path,
        }


class JesscaExecutionServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name)
        self.upload_dir = self.root / "uploads"
        self.upload_dir.mkdir()
        self.generated_output = self.root / "work" / "jessca-result.xlsx"
        self.generated_output.parent.mkdir()
        self.generated_output.write_bytes(b"synthetic workbook")
        self.source_paths = [
            self._create_source_file("invoice-1.xlsx"),
            self._create_source_file("invoice-2.xlsx"),
        ]
        self.reference_path = self._create_source_file("reference.xlsx")
        self.tc_paths = [
            self._create_source_file("tc-1.pdf"),
            self._create_source_file("tc-2.pdf"),
        ]
        self.fake_module = FakeJesscaModule(str(self.generated_output))
        self.archive_call_count = 0
        self.archive_calls: list[dict[str, object]] = []
        self.service = JesscaExecutionService(
            module=self.fake_module,
            upload_dir=str(self.upload_dir),
            archive_output_history=self._archive_output_history,
        )
        self.request = JesscaExecutionRequest(
            invoice_paths=tuple(self.source_paths),
            reference_path=self.reference_path,
            tc_invoice_paths=(),
            output_dir=str(self.generated_output.parent),
            request_id="request-1",
        )
        self.multiple_tc_request = JesscaExecutionRequest(
            invoice_paths=tuple(self.source_paths),
            reference_path=self.reference_path,
            tc_invoice_paths=tuple(self.tc_paths),
            output_dir=str(self.generated_output.parent),
            request_id="request-2",
        )

    def _create_source_file(self, filename: str) -> str:
        path = self.root / "inputs" / filename
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(b"source")
        return str(path)

    def _archive_output_history(self, **kwargs: object) -> dict[str, object]:
        self.archive_call_count += 1
        self.archive_calls.append(kwargs)
        return {
            "request_id": kwargs["request_id"],
            "history_id": kwargs["request_id"],
            "history_warnings": [],
        }

    def test_execute_builds_legacy_success_payload_and_archives_once(self) -> None:
        result = self.service.execute(self.request)

        self.assertTrue(result.success)
        self.assertEqual(result.output_filename, "jessca-result.xlsx")
        self.assertEqual(result.response_payload["output_file"], "jessca-result.xlsx")
        self.assertEqual(result.response_payload["invoice_count"], 2)
        self.assertEqual(result.response_payload["message"], "结果已保存到 jessca-result.xlsx")
        self.assertEqual(result.response_payload["logs"], ["输出: jessca-result.xlsx"])
        self.assertEqual(self.archive_call_count, 1)
        self.assertEqual(self.archive_calls[0]["module_id"], "jessca")
        self.assertTrue((self.upload_dir / "jessca-result.xlsx").exists())
        self.assertTrue(Path(self.source_paths[0]).exists())
        self.assertTrue(Path(self.reference_path).exists())

    def test_execute_passes_multiple_tc_paths_through_existing_contract(self) -> None:
        self.service.execute(self.multiple_tc_request)

        self.assertEqual(self.fake_module.last_invoice_paths, list(self.multiple_tc_request.invoice_paths))
        self.assertEqual(self.fake_module.last_reference_path, self.multiple_tc_request.reference_path)
        self.assertEqual(self.fake_module.last_output_dir, self.multiple_tc_request.output_dir)
        self.assertIsNone(self.fake_module.last_tc_invoice_path)
        self.assertEqual(self.fake_module.last_tc_invoice_paths, list(self.multiple_tc_request.tc_invoice_paths))


if __name__ == "__main__":
    unittest.main()
