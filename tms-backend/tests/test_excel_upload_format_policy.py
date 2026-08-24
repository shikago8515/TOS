from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from api import (
    eric_api,
    excel_template_mapper_api,
    iplex_dual_table_compare_api,
    jane_api,
    jane_bom_compare_api,
    jane_bom_summary_api,
    jane_finished_goods_merge_api,
    jane_outbound_compare_api,
    jason_result_set_excel_api,
    jessca_api,
    sophia_tina_api,
    tms_finance_internal_reconciliation_api,
    tms_finance_work_sales_api,
)
from utils.excel_legacy_conversion import ALLOWED_EXCEL_EXTENSIONS


class ExcelUploadFormatPolicyTests(unittest.TestCase):
    def test_excel_upload_apis_share_all_three_workbook_extensions(self) -> None:
        extension_sets = {
            "eric pack": eric_api.ALLOWED_PACK_EXTENSIONS,
            "eric ytic": eric_api.ALLOWED_YTIC_EXTENSIONS,
            "excel template mapper": excel_template_mapper_api.ALLOWED_EXCEL_EXTENSIONS,
            "iplex": iplex_dual_table_compare_api.ALLOWED_EXCEL_EXTENSIONS,
            "jane": jane_api.ALLOWED_EXCEL_EXTENSIONS,
            "jane bom compare": jane_bom_compare_api.ALLOWED_EXCEL_EXTENSIONS,
            "jane bom summary": jane_bom_summary_api.ALLOWED_EXCEL_EXTENSIONS,
            "jane finished goods merge": jane_finished_goods_merge_api.ALLOWED_EXCEL_EXTENSIONS,
            "jane outbound compare": jane_outbound_compare_api.ALLOWED_EXCEL_EXTENSIONS,
            "jason result set": jason_result_set_excel_api.ALLOWED_EXCEL_EXTENSIONS,
            "jessca": jessca_api.ALLOWED_EXCEL_EXTENSIONS,
            "sophia tina": sophia_tina_api.ALLOWED_EXCEL_EXTENSIONS,
            "tms finance internal": tms_finance_internal_reconciliation_api.ALLOWED_EXCEL_EXTENSIONS,
            "tms finance work sales bulk": tms_finance_work_sales_api.ALLOWED_BULK_SALES_EXTENSIONS,
            "tms finance work sales turnover": tms_finance_work_sales_api.ALLOWED_TURNOVER_EXTENSIONS,
        }

        for label, extensions in extension_sets.items():
            with self.subTest(label=label):
                self.assertEqual(ALLOWED_EXCEL_EXTENSIONS, extensions)

    def test_openpyxl_upload_modules_prepare_legacy_xls_before_loading(self) -> None:
        backend_root = Path(BACKEND_ROOT)
        module_paths = [
            "modules/eric_workbook_utils.py",
            "modules/jane_bom_compare_module.py",
            "modules/jane_bom_summary_module.py",
            "modules/jane_finished_goods_merge_module.py",
            "modules/jane_outbound_compare_module.py",
            "modules/jason_result_set_excel_module.py",
            "modules/tms_finance_internal_reconciliation_module.py",
            "modules/tms_finance_work_sales_module.py",
        ]

        for relative_path in module_paths:
            with self.subTest(module=relative_path):
                source = (backend_root / relative_path).read_text(encoding="utf-8")
                self.assertIn("ensure_openpyxl_workbook_path", source)


if __name__ == "__main__":
    unittest.main()
