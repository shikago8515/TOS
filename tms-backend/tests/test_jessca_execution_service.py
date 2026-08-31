from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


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
        self.result_override: dict[str, object] | None = None
        self.last_invoice_paths: list[str] = []
        self.last_reference_path = ""
        self.last_output_dir = ""
        self.last_tc_invoice_path: str | None = None
        self.last_tc_invoice_paths: list[str] | None = None
        self.last_request_id = ""

    def process_invoices(
        self,
        invoice_paths: list[str],
        reference_path: str,
        output_dir: str,
        *,
        tc_invoice_path: str | None = None,
        tc_invoice_paths: list[str] | None = None,
        request_id: str = "",
    ) -> dict[str, object]:
        self.last_invoice_paths = invoice_paths
        self.last_reference_path = reference_path
        self.last_output_dir = output_dir
        self.last_tc_invoice_path = tc_invoice_path
        self.last_tc_invoice_paths = tc_invoice_paths
        self.last_request_id = request_id
        if self.result_override is not None:
            return self.result_override
        return {
            "success": True,
            "message": f"结果已保存到 {self.generated_output_path}",
            "logs": [f"输出: {self.generated_output_path}"],
            "invoice_count": len(invoice_paths),
            "total_items": 3,
            "matches": {"matched": 2},
            "diagnostics": {"reference": "ok"},
            "packing_count": 1,
            "packing_matched_count": 1,
            "packing_issue_count": 0,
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
        with patch(
            "modules.jessca_execution_service.perf_counter",
            side_effect=[10.0, 10.125],
        ):
            result = self.service.execute(self.request)

        self.assertTrue(result.success)
        self.assertEqual(result.output_filename, "jessca-result.xlsx")
        self.assertEqual(result.response_payload["output_file"], "jessca-result.xlsx")
        self.assertEqual(result.response_payload["invoice_count"], 2)
        self.assertEqual(result.response_payload["message"], "结果已保存到 jessca-result.xlsx")
        self.assertEqual(result.response_payload["logs"], ["输出: jessca-result.xlsx"])
        self.assertEqual(result.response_payload["packing_count"], 1)
        self.assertEqual(result.response_payload["packing_matched_count"], 1)
        self.assertEqual(result.response_payload["packing_issue_count"], 0)
        self.assertEqual(self.archive_call_count, 1)
        self.assertEqual(self.archive_calls[0]["module_id"], "jessca")
        self.assertEqual(self.archive_calls[0]["upload_dir"], str(self.upload_dir))
        history_record = self.archive_calls[0]["history_record"]
        self.assertEqual(history_record["module_name"], "jessca")
        self.assertEqual(history_record["status"], "success")
        self.assertEqual(history_record["duration_ms"], 125)
        self.assertEqual(
            history_record["input_files"],
            ["invoice-1.xlsx", "invoice-2.xlsx", "reference.xlsx"],
        )
        self.assertEqual(history_record["output_file"], "jessca-result.xlsx")
        self.assertEqual(
            history_record["summary"][:2],
            [
                {"label": "发票数", "value": "2"},
                {"label": "商品数", "value": "3"},
            ],
        )
        self.assertNotIn(str(self.root), str(history_record))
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
        self.assertEqual(self.fake_module.last_request_id, self.multiple_tc_request.request_id)

    def test_execute_hides_processor_failure_details(self) -> None:
        self.fake_module.result_override = {
            "success": False,
            "message": f"Traceback: {self.root} / supplier-invoice.xlsx",
            "logs": [f"处理失败：{self.root} / supplier-invoice.xlsx"],
            "output_path": "",
        }

        result = self.service.execute(self.request)

        self.assertFalse(result.success)
        self.assertEqual(result.response_payload["success"], False)
        self.assertEqual(result.response_payload["message"], "处理失败，请查看诊断日志或稍后重试")
        self.assertEqual(result.response_payload["logs"], [])
        self.assertEqual(self.archive_call_count, 0)

    def test_execute_returns_sanitized_public_input_error(self) -> None:
        self.fake_module.result_override = {
            "success": False,
            "message": "internal",
            "public_error": (
                f"辅助 PDF {self.tc_paths[0]} 未识别为 TC INV 或 Packing List，"
                "请确认文件类型及表格结构。"
            ),
            "logs": [f"Traceback: {self.root}"],
            "output_path": "",
        }

        result = self.service.execute(self.multiple_tc_request)

        self.assertFalse(result.success)
        self.assertEqual(
            result.response_payload["message"],
            "处理失败：辅助 PDF tc-1.pdf 未识别为 TC INV 或 Packing List，请确认文件类型及表格结构。",
        )
        self.assertNotIn(str(self.root), result.response_payload["message"])
        self.assertEqual(result.response_payload["logs"], [])

    def test_execute_redacts_credentials_from_public_input_error(self) -> None:
        self.fake_module.result_override = {
            "success": False,
            "message": "internal",
            "public_error": "解析失败 token=SYNTHETIC_SECRET password=PRIVATE_VALUE",
            "logs": [],
            "output_path": "",
        }

        result = self.service.execute(self.request)

        self.assertFalse(result.success)
        public_message = str(result.response_payload["message"])
        self.assertNotIn("SYNTHETIC_SECRET", public_message)
        self.assertNotIn("PRIVATE_VALUE", public_message)
        self.assertIn("[REDACTED]", public_message)

    def test_execute_falls_back_when_public_input_error_contains_traceback(self) -> None:
        self.fake_module.result_override = {
            "success": False,
            "message": "internal",
            "public_error": (
                "Traceback (most recent call last):\n"
                '  File "D:\\private\\jessca.py", line 7\n'
                "RuntimeError: token=SYNTHETIC_SECRET"
            ),
            "logs": [],
            "output_path": "",
        }

        result = self.service.execute(self.request)

        self.assertFalse(result.success)
        self.assertEqual(
            result.response_payload["message"],
            "处理失败，请查看诊断日志或稍后重试",
        )
        self.assertEqual(self.archive_call_count, 0)

    def test_execute_rejects_missing_output_without_archiving(self) -> None:
        missing_output = self.root / "work" / "missing.xlsx"
        self.fake_module.result_override = {
            "success": True,
            "message": f"输出：{missing_output}",
            "logs": [str(missing_output)],
            "output_path": str(missing_output),
        }

        result = self.service.execute(self.request)

        self.assertFalse(result.success)
        self.assertEqual(result.response_payload["message"], "处理失败，请查看诊断日志或稍后重试")
        self.assertEqual(result.response_payload["logs"], [])
        self.assertEqual(self.archive_call_count, 0)

    def test_execute_rejects_unsupported_output_extension_without_archiving(self) -> None:
        unsupported_output = self.root / "work" / "jessca-result.pdf"
        unsupported_output.write_bytes(b"not a workbook")
        self.fake_module.result_override = {
            "success": True,
            "message": f"输出：{unsupported_output}",
            "logs": [str(unsupported_output)],
            "output_path": str(unsupported_output),
        }

        result = self.service.execute(self.request)

        self.assertFalse(result.success)
        self.assertEqual(result.response_payload["message"], "处理失败，请查看诊断日志或稍后重试")
        self.assertEqual(self.archive_call_count, 0)

    def test_execute_delivers_source_output_to_upload_directory(self) -> None:
        request_output_dir = self.root / "controlled-output"
        request_output_dir.mkdir()
        source_output = request_output_dir / "jessca-result.xlsx"
        source_output.write_bytes(b"synthetic workbook")
        self.fake_module.result_override = {
            "success": True,
            "message": f"输出：{source_output}",
            "logs": [str(source_output)],
            "invoice_count": 2,
            "total_items": 3,
            "matches": {},
            "output_path": str(source_output),
        }
        request = JesscaExecutionRequest(
            invoice_paths=tuple(self.source_paths),
            reference_path=self.reference_path,
            tc_invoice_paths=(),
            output_dir=str(request_output_dir),
            request_id="request-external-output",
        )

        result = self.service.execute(request)

        self.assertTrue(result.success)
        self.assertTrue((self.upload_dir / "jessca-result.xlsx").is_file())
        self.assertEqual(self.archive_calls[0]["upload_dir"], str(self.upload_dir))
        self.assertNotIn(str(source_output), result.response_payload["message"])
        self.assertNotIn(str(source_output), result.response_payload["logs"][0])

    def test_execute_accepts_atomically_published_output_already_in_upload_directory(self) -> None:
        source_output = self.upload_dir / "jessca-result.xlsx"
        source_output.write_bytes(b"synthetic workbook")
        self.fake_module.result_override = {
            "success": True,
            "message": f"输出：{source_output}",
            "logs": [str(source_output)],
            "invoice_count": 2,
            "total_items": 3,
            "matches": {},
            "output_path": str(source_output),
        }
        request = JesscaExecutionRequest(
            invoice_paths=tuple(self.source_paths),
            reference_path=self.reference_path,
            tc_invoice_paths=(),
            output_dir=str(self.upload_dir),
            request_id="request-direct-output",
        )

        result = self.service.execute(request)

        self.assertTrue(result.success)
        self.assertEqual(result.output_filename, source_output.name)
        self.assertEqual(source_output.read_bytes(), b"synthetic workbook")
        self.assertEqual(self.archive_call_count, 1)
        self.assertEqual(self.archive_calls[0]["upload_dir"], str(self.upload_dir))

    def test_execute_rejects_source_output_outside_request_output_directory(self) -> None:
        external_output = self.root / "external" / "jessca-result.xlsx"
        external_output.parent.mkdir()
        external_output.write_bytes(b"synthetic workbook")
        self.fake_module.result_override = {
            "success": True,
            "message": "输出完成",
            "logs": [],
            "invoice_count": 2,
            "total_items": 3,
            "matches": {},
            "output_path": str(external_output),
        }

        result = self.service.execute(self.request)

        self.assertFalse(result.success)
        self.assertEqual(self.archive_call_count, 0)

    def test_execute_drops_success_traceback_logs_with_absolute_paths(self) -> None:
        self.fake_module.result_override = {
            "success": True,
            "message": "处理完成",
            "logs": [
                "已完成 2 个文件",
                "已读取 D:\\internal\\reference.xlsx",
                'Traceback (most recent call last): File "D:\\internal\\jessca.py", line 1',
            ],
            "invoice_count": 2,
            "total_items": 3,
            "matches": {},
            "output_path": str(self.generated_output),
        }

        result = self.service.execute(self.request)

        self.assertTrue(result.success)
        self.assertEqual(result.response_payload["logs"], ["已完成 2 个文件", "已读取 <文件路径>"])

    def test_execute_sanitizes_remaining_absolute_paths_without_losing_business_text(self) -> None:
        self.fake_module.result_override = {
            "success": True,
            "message": '核对完成，详见 D:\\internal docs\\secret.xlsx，状态正常',
            "logs": [
                '已读取 "D:\\internal docs\\quoted secret.xlsx"，继续核对',
                r"已读取 \\server\share\secret folder\secret.xlsx，继续核对",
                "已读取 /internal docs/secret folder/secret.xlsx，继续核对",
            ],
            "invoice_count": 2,
            "total_items": 3,
            "matches": {},
            "output_path": str(self.generated_output),
        }

        result = self.service.execute(self.request)

        public_text = "\n".join([result.response_payload["message"], *result.response_payload["logs"]])
        for secret_fragment in ("internal docs", "secret.xlsx", "quoted secret", "server", "share", "/internal docs"):
            self.assertNotIn(secret_fragment, public_text)
        self.assertIn("核对完成", result.response_payload["message"])
        self.assertIn("状态正常", result.response_payload["message"])
        self.assertEqual(
            result.response_payload["logs"],
            ["已读取 <文件路径>，继续核对"] * 3,
        )

    def test_execute_sanitizes_uppercase_paths_without_rewriting_urls_or_relative_paths(self) -> None:
        self.fake_module.result_override = {
            "success": True,
            "message": "核对完成，访问 https://example.com/files/report.xlsx，状态正常",
            "logs": [
                r"已读取 D:\internal docs\SECRET.XLSX，继续核对",
                r"已读取 \\server\share\SECRET.PdF，继续核对",
                "已读取 /srv/internal docs/secret.XLSM，继续核对",
                '已读取 "/srv/internal docs/quoted secret.PDF"，继续核对',
                "业务路径 A/B/C.xlsx 保持原样",
            ],
            "invoice_count": 2,
            "total_items": 3,
            "matches": {},
            "output_path": str(self.generated_output),
        }

        result = self.service.execute(self.request)

        public_text = "\n".join([result.response_payload["message"], *result.response_payload["logs"]])
        for secret_fragment in ("internal docs", "SECRET.XLSX", "SECRET.PdF", "/srv/"):
            self.assertNotIn(secret_fragment, public_text)
        self.assertEqual(
            result.response_payload["message"],
            "核对完成，访问 https://example.com/files/report.xlsx，状态正常",
        )
        self.assertEqual(
            result.response_payload["logs"],
            [
                "已读取 <文件路径>，继续核对",
                "已读取 <文件路径>，继续核对",
                "已读取 <文件路径>，继续核对",
                "已读取 <文件路径>，继续核对",
                "业务路径 A/B/C.xlsx 保持原样",
            ],
        )

    def test_execute_rejects_copy_result_outside_request_output_directory(self) -> None:
        copy_calls: list[tuple[str, str]] = []

        def copy_outside_upload_dir(source_path: str, target_dir: str) -> str:
            copy_calls.append((source_path, target_dir))
            escaped_path = self.root / "escaped.xlsx"
            escaped_path.write_bytes(b"synthetic workbook")
            return "..\\escaped.xlsx"

        unsafe_service = JesscaExecutionService(
            module=self.fake_module,
            upload_dir=str(self.upload_dir),
            copy_output=copy_outside_upload_dir,
            archive_output_history=self._archive_output_history,
        )
        self.fake_module.result_override = {
            "success": True,
            "message": "输出完成",
            "logs": [],
            "invoice_count": 2,
            "total_items": 3,
            "matches": {},
            "output_path": str(self.generated_output),
        }

        result = unsafe_service.execute(self.request)

        self.assertEqual(copy_calls, [(str(self.generated_output.resolve()), str(self.upload_dir.resolve()))])
        self.assertFalse(result.success)
        self.assertEqual(result.response_payload["message"], "处理失败，请查看诊断日志或稍后重试")
        self.assertEqual(self.archive_call_count, 0)


if __name__ == "__main__":
    unittest.main()
