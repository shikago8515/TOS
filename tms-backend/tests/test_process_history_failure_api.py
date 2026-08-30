from __future__ import annotations

import asyncio
import io
import re
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException

from api import (
    draft_packing_compare_api,
    excel_template_mapper_api,
    iplex_dual_table_compare_api,
    jason_result_set_excel_api,
    jessca_api,
    jessca_packing_goods_description_api,
    sophia_tina_api,
    tms_finance_internal_reconciliation_api,
    tms_finance_work_sales_api,
)
from utils.request_identity import LEGACY_LOCAL_DATA_SCOPE


class FakeUpload:
    def __init__(self, filename: str) -> None:
        self.filename = filename
        self.content_type = "application/octet-stream"
        self.file = io.BytesIO(b"test")


class ProcessHistoryFailureApiTest(unittest.TestCase):
    def _assert_failure_call(
        self,
        recorder,
        *,
        module_id: str,
        message_part: str,
    ) -> None:
        recorder.assert_called_once()
        arguments = recorder.call_args.kwargs
        self.assertEqual(arguments["module_id"], module_id)
        self.assertRegex(arguments["request_id"], re.compile(r"^[0-9a-f]{32}$"))
        self.assertIn(message_part, arguments["message"])
        self.assertGreaterEqual(arguments["duration_ms"], 0)
        self.assertIs(arguments["data_scope"], LEGACY_LOCAL_DATA_SCOPE)

    def test_process_validation_failures_are_recorded_with_public_messages(self) -> None:
        cases = (
            (
                draft_packing_compare_api,
                "draft-packing-compare",
                "产地证PDF 仅支持 .pdf",
                lambda: draft_packing_compare_api.process_draft_packing_compare(
                    draft_file=[FakeUpload("origin.txt")],
                    packing_file=[FakeUpload("packing.pdf")],
                    output_dir=None,
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
            (
                excel_template_mapper_api,
                "excel-template-mapper-test",
                "仅支持 .xls / .xlsm / .xlsx",
                lambda: excel_template_mapper_api.process_excel_template_mapper_files(
                    source_file=FakeUpload("source.txt"),
                    template_file=FakeUpload("template.xlsx"),
                    template_id=None,
                    config_json="{}",
                    output_dir=None,
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
            (
                iplex_dual_table_compare_api,
                "iplex-dual-table-compare",
                "仅支持 .xls / .xlsm / .xlsx",
                lambda: iplex_dual_table_compare_api.process_iplex_dual_table_compare(
                    main_file=FakeUpload("main.txt"),
                    lookup_file=FakeUpload("lookup.xlsx"),
                    config_json="{}",
                    output_dir=None,
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
            (
                jason_result_set_excel_api,
                "jason-result-set-excel",
                "仅支持 .xls / .xlsm / .xlsx",
                lambda: jason_result_set_excel_api.process_jason_result_set_excel(
                    result_set_file=FakeUpload("result.txt"),
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
            (
                jessca_packing_goods_description_api,
                "jessca-packing-goods-description-check",
                "Packing List PDF 仅支持 .pdf",
                lambda: jessca_packing_goods_description_api.process_jessca_packing_goods_description_check(
                    packing_file=[FakeUpload("packing.txt")],
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
            (
                jessca_api,
                "jessca",
                "仅支持 .xls / .xlsm / .xlsx",
                lambda: jessca_api.process_jessca(
                    invoices=[FakeUpload("invoice.txt")],
                    reference_file=FakeUpload("reference.xlsx"),
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
            (
                sophia_tina_api,
                "sophia-tina",
                "仅支持 .xls / .xlsm / .xlsx",
                lambda: sophia_tina_api.process_sophia_tina(
                    tms_files=[FakeUpload("tms.txt")],
                    tms_price_files=[FakeUpload("tms-price.xlsx")],
                    price_files=[FakeUpload("price.xlsx")],
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
            (
                tms_finance_internal_reconciliation_api,
                "tms-finance-internal-reconciliation",
                "请至少上传一个 Sample/Bulk 来源文件",
                lambda: tms_finance_internal_reconciliation_api.process_internal_reconciliation(
                    target_file=FakeUpload("target.xlsx"),
                    source_files=None,
                    sample_file=None,
                    bulk_file=None,
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
            (
                tms_finance_work_sales_api,
                "tms-finance-work-sales",
                "请上传 BULK Sales 导出表",
                lambda: tms_finance_work_sales_api.process_work_sales(
                    bulk_sales_file=None,
                    turnover_file=FakeUpload("turnover.xlsx"),
                    iplix_file=None,
                    scope=LEGACY_LOCAL_DATA_SCOPE,
                ),
            ),
        )

        for api_module, module_id, message_part, request_factory in cases:
            with self.subTest(module_id=module_id), tempfile.TemporaryDirectory() as temp_dir:
                with (
                    patch.object(api_module, "UPLOAD_DIR", temp_dir),
                    patch.object(api_module, "record_process_history_failure") as recorder,
                    self.assertRaises(HTTPException) as raised,
                ):
                    asyncio.run(request_factory())

                self.assertEqual(raised.exception.status_code, 400)
                self._assert_failure_call(
                    recorder,
                    module_id=module_id,
                    message_part=message_part,
                )

    def test_jessca_tc_invoice_validation_failure_uses_tc_module_id(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            with (
                patch.object(jessca_api, "UPLOAD_DIR", temp_dir),
                patch.object(jessca_api, "record_process_history_failure") as recorder,
                self.assertRaises(HTTPException) as raised,
            ):
                asyncio.run(
                    jessca_api.process_jessca_tc_inv_template(
                        tc_invoice_file=FakeUpload("tc-invoice.txt"),
                        scope=LEGACY_LOCAL_DATA_SCOPE,
                    )
                )

        self.assertEqual(raised.exception.status_code, 400)
        self._assert_failure_call(
            recorder,
            module_id="jessca-tc-inv-template",
            message_part="TC INV PDF 仅支持 .pdf",
        )

    def test_controlled_false_results_are_recorded_without_changing_payload(self) -> None:
        jessca_failure = {
            "success": False,
            "message": "处理失败：参考表缺少公开字段",
            "logs": [],
        }
        jessca_execution = SimpleNamespace(
            success=False,
            response_payload=jessca_failure,
        )
        jessca_service = SimpleNamespace(execute=lambda _request: jessca_execution)

        with tempfile.TemporaryDirectory() as temp_dir:
            with (
                patch.object(jessca_api, "UPLOAD_DIR", temp_dir),
                patch.object(jessca_api, "_save_uploads", return_value=["invoice.xlsx"]),
                patch.object(jessca_api, "copy_upload_to_path"),
                patch.object(jessca_api, "_save_tc_invoice_uploads", return_value=[]),
                patch.object(jessca_api, "_get_execution_service", return_value=jessca_service),
                patch.object(jessca_api, "record_process_history_failure") as recorder,
            ):
                response = asyncio.run(
                    jessca_api.process_jessca(
                        invoices=[FakeUpload("invoice.xlsx")],
                        reference_file=FakeUpload("reference.xlsx"),
                        tc_invoice_file=None,
                        packing_file=None,
                        output_dir=None,
                        scope=LEGACY_LOCAL_DATA_SCOPE,
                    )
                )

        self.assertEqual(response, jessca_failure)
        self._assert_failure_call(
            recorder,
            module_id="jessca",
            message_part="参考表缺少公开字段",
        )

        sophia_failure = {
            "success": False,
            "public_error": "模板缺少公开字段",
        }
        with tempfile.TemporaryDirectory() as temp_dir:
            with (
                patch.object(sophia_tina_api, "UPLOAD_DIR", temp_dir),
                patch.object(
                    sophia_tina_api,
                    "_save_uploads",
                    side_effect=[["tms.xlsx"], ["tms-price.xlsx"], ["price.xlsx"]],
                ),
                patch.object(
                    sophia_tina_api.st_module,
                    "process_reports",
                    return_value=sophia_failure,
                ),
                patch.object(sophia_tina_api, "record_process_history_failure") as recorder,
            ):
                response = asyncio.run(
                    sophia_tina_api.process_sophia_tina(
                        tms_files=[FakeUpload("tms.xlsx")],
                        tms_price_files=[FakeUpload("tms-price.xlsx")],
                        article_files=None,
                        price_files=[FakeUpload("price.xlsx")],
                        pack_files=None,
                        allocation_files=None,
                        shipment_method_files=None,
                        output_dir=None,
                        scope=LEGACY_LOCAL_DATA_SCOPE,
                    )
                )

        self.assertFalse(response["success"])
        self.assertEqual(response["message"], "模板缺少公开字段")
        self._assert_failure_call(
            recorder,
            module_id="sophia-tina",
            message_part="模板缺少公开字段",
        )

    def test_unknown_exception_records_only_generic_public_message(self) -> None:
        exploding_module = SimpleNamespace(
            process_result_set=lambda **_kwargs: (_ for _ in ()).throw(
                RuntimeError("C:/private/result.xlsx token=secret")
            )
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            with (
                patch.object(jason_result_set_excel_api, "UPLOAD_DIR", temp_dir),
                patch.object(jason_result_set_excel_api, "copy_upload_to_path"),
                patch.object(
                    jason_result_set_excel_api,
                    "jason_result_set_excel_module",
                    exploding_module,
                ),
                patch.object(jason_result_set_excel_api, "record_process_history_failure") as recorder,
                patch.object(jason_result_set_excel_api.logger, "exception"),
                self.assertRaises(HTTPException) as raised,
            ):
                asyncio.run(
                    jason_result_set_excel_api.process_jason_result_set_excel(
                        result_set_file=FakeUpload("result.xlsx"),
                        target_month="2026-09",
                        date_filter_mode=None,
                        date_from=None,
                        date_to=None,
                        order_type_filter="bulk",
                        output_dir=None,
                        scope=LEGACY_LOCAL_DATA_SCOPE,
                    )
                )

        self.assertEqual(raised.exception.status_code, 500)
        self.assertEqual(
            raised.exception.detail,
            jason_result_set_excel_api.PROCESSING_ERROR_MESSAGE,
        )
        self._assert_failure_call(
            recorder,
            module_id="jason-result-set-excel",
            message_part=jason_result_set_excel_api.PROCESSING_ERROR_MESSAGE,
        )
        self.assertNotIn("private", recorder.call_args.kwargs["message"])

    def test_failure_recording_problem_does_not_replace_business_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            with (
                patch.object(draft_packing_compare_api, "UPLOAD_DIR", temp_dir),
                patch.object(
                    draft_packing_compare_api,
                    "record_process_history_failure",
                    side_effect=RuntimeError("outbox unavailable"),
                ),
                patch.object(draft_packing_compare_api.logger, "warning"),
                self.assertRaises(HTTPException) as raised,
            ):
                asyncio.run(
                    draft_packing_compare_api.process_draft_packing_compare(
                        draft_file=[FakeUpload("origin.txt")],
                        packing_file=[FakeUpload("packing.pdf")],
                        scope=LEGACY_LOCAL_DATA_SCOPE,
                    )
                )

        self.assertEqual(raised.exception.status_code, 400)
        self.assertIn("产地证PDF 仅支持 .pdf", raised.exception.detail)


if __name__ == "__main__":
    unittest.main()
