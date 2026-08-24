from __future__ import annotations

import ast
import importlib
import inspect
import tempfile
import unittest
from datetime import date
from pathlib import Path

from openpyxl import Workbook, load_workbook

from modules.eric_module import (
    EricModule,
    YTIC_DESTINATION_HEADERS,
    YTIC_SP_HEADERS,
)


EXPECTED_METHODS = {
    "get_actual_data_rows", "is_header_row", "is_empty_row",
    "copy_cell_style", "copy_column_widths", "estimate_text_width",
    "autofit_columns", "apply_final_data_column_widths", "add_auto_filter",
    "format_date_value", "is_output_date_header", "normalize_date_output_value",
    "apply_date_column_formats", "format_ytic_date", "convert_text_to_number",
    "normalize_size_name", "normalize_output_value", "prepare_openpyxl_input",
    "add_and_fill_columns", "process_split", "process_unpivot",
    "normalize_text_key", "normalize_po_key", "normalize_quantity",
    "is_meaningful_row", "clean_header", "read_sheet_table", "index_headers",
    "row_value", "normalize_ship_mode", "build_final_shipment_mode_index",
    "standardize_ytic_headers", "read_workbook_rows", "read_final_data",
    "find_ytic_blocks", "find_row_containing", "find_exact_section_label",
    "find_section_header", "find_first_section_data_row", "calculate_date_margin",
    "normalize_destination_count_flag", "extract_ytic_size_rows_from_source",
    "extract_ytic_size_rows_from_sheet", "extract_destination_rows_from_source",
    "normalize_destination_name", "to_processed_ytic_row",
    "first_meaningful_row_after", "extract_sp_rows_from_source",
    "extract_ytic_tables", "status_for_quantities", "size_check_remark",
    "build_size_check_rows", "build_po_check_rows", "normalize_compare_text",
    "ordered_unique_text", "build_po_text_compare_rows",
    "po_text_compare_status_label", "write_table_sheet",
    "build_ytic_sp_row_fill_resolver", "build_final_data_rows_for_reconciliation",
    "build_final_podd_by_po", "build_destination_rows_for_reconciliation",
    "write_reconciliation_workbook", "process_reconciliation", "process_file",
}


class EricModuleBoundaryTests(unittest.TestCase):
    def test_internal_modules_are_acyclic_and_facade_is_thin(self) -> None:
        backend_root = Path(__file__).resolve().parents[1]
        module_paths = [
            backend_root / "modules" / "eric_workbook_utils.py",
            backend_root / "modules" / "eric_source_processing.py",
            backend_root / "modules" / "eric_ytic_parser.py",
            backend_root / "modules" / "eric_reconciliation.py",
        ]
        for module_path in module_paths:
            with self.subTest(module=module_path.name):
                source = module_path.read_text(encoding="utf-8")
                tree = ast.parse(source)
                forbidden_imports = [
                    node
                    for node in ast.walk(tree)
                    if isinstance(node, ast.ImportFrom)
                    and node.module == "modules.eric_module"
                ]
                self.assertEqual(forbidden_imports, [])
                importlib.import_module(f"modules.{module_path.stem}")

        facade_path = backend_root / "modules" / "eric_module.py"
        self.assertLessEqual(len(facade_path.read_text(encoding="utf-8").splitlines()), 450)

    def test_public_method_surface_and_entrypoint_parameters_are_stable(self) -> None:
        for method_name in EXPECTED_METHODS:
            with self.subTest(method_name=method_name):
                self.assertTrue(callable(getattr(EricModule, method_name, None)))

        self.assertEqual(
            list(inspect.signature(EricModule.process_file).parameters),
            ["self", "input_file", "output_dir"],
        )
        self.assertEqual(
            list(inspect.signature(EricModule.process_reconciliation).parameters),
            ["self", "pack_file", "ytic_file", "output_dir"],
        )

    def test_ytic_header_exports_keep_the_current_contract(self) -> None:
        self.assertEqual(YTIC_DESTINATION_HEADERS[0], "CUSTOMER PO NUMBER")
        self.assertEqual(YTIC_DESTINATION_HEADERS[-1], "UOM")
        self.assertEqual(len(YTIC_DESTINATION_HEADERS), 18)
        self.assertEqual(YTIC_SP_HEADERS[0], "CUSTOMER PO NUMBER")
        self.assertEqual(YTIC_SP_HEADERS[-1], "UOM")
        self.assertEqual(len(YTIC_SP_HEADERS), 15)

    def test_process_file_keeps_final_data_headers_order_and_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            source_path = temp_root / "pack.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "Pack"
            sheet.append([
                "PO Number", "Working Number", "Article Number", "PODD",
                "Shipment Mode", "Gps Customer Number", "Country", "A/XS", "M",
            ])
            sheet.append([
                "0000000123", "WORK-1", "ARTICLE-1", date(2026, 1, 2),
                "Ocean", "0001", "US", 2, 3,
            ])
            workbook.save(source_path)

            result = EricModule().process_file(str(source_path), temp_dir)

            self.assertTrue(result["success"], result)
            self.assertEqual(result["row_count"], 2)
            self.assertEqual(
                set(result),
                {"success", "message", "logs", "output_path", "row_count"},
            )
            output_workbook = load_workbook(result["output_path"], data_only=False)
            try:
                self.assertEqual(output_workbook.sheetnames, ["Final_Data"])
                rows = list(output_workbook["Final_Data"].iter_rows(values_only=True))
            finally:
                output_workbook.close()

            self.assertEqual(rows[0], (
                "PO Number", "Working Number", "Article Number", "PODD",
                "Shipment Mode", "Gps Customer Number", "Country",
                "PO Number1", "Article Number1", "Size", "Quantity",
            ))
            self.assertEqual((rows[1][9], rows[1][10]), ("A/XS", 2))
            self.assertEqual((rows[2][9], rows[2][10]), ("M", 3))
            self.assertIsNone(rows[2][0])
