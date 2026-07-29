from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import openpyxl
import xlrd


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from utils.excel_legacy_conversion import (
    ALLOWED_EXCEL_EXTENSIONS,
    ensure_openpyxl_workbook_path,
)


class FakeCell:
    def __init__(self, value, ctype: int = xlrd.XL_CELL_TEXT):
        self.value = value
        self.ctype = ctype


class FakeSheet:
    def __init__(self, name: str, rows: list[list[FakeCell]], merged_cells=None):
        self.name = name
        self._rows = rows
        self.nrows = len(rows)
        self.ncols = max((len(row) for row in rows), default=0)
        self.merged_cells = merged_cells or []

    def cell(self, row: int, column: int) -> FakeCell:
        try:
            return self._rows[row][column]
        except IndexError:
            return FakeCell("", xlrd.XL_CELL_EMPTY)


class FakeBook:
    def __init__(self, sheets: list[FakeSheet], datemode: int = 0):
        self._sheets = sheets
        self.nsheets = len(sheets)
        self.datemode = datemode

    def sheet_by_index(self, index: int) -> FakeSheet:
        return self._sheets[index]


class ExcelLegacyConversionTests(unittest.TestCase):
    def test_allowed_excel_extensions_include_all_three_workbook_formats(self) -> None:
        self.assertEqual({".xls", ".xlsx", ".xlsm"}, ALLOWED_EXCEL_EXTENSIONS)

    def test_modern_excel_paths_are_returned_without_conversion(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            source_path = Path(folder) / "source.xlsm"
            source_path.write_bytes(b"placeholder")
            warnings: list[str] = []

            result = ensure_openpyxl_workbook_path(
                source_path,
                Path(folder),
                role_label="Result Set",
                warnings=warnings,
            )

        self.assertEqual(source_path, result)
        self.assertEqual([], warnings)

    def test_legacy_xls_is_converted_to_openpyxl_compatible_xlsx(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            source_path = Path(folder) / "legacy.xls"
            source_path.write_bytes(b"legacy")
            warnings: list[str] = []
            fake_book = FakeBook(
                [
                    FakeSheet(
                        "Data",
                        [
                            [FakeCell("PO"), FakeCell("Qty")],
                            [FakeCell("A100"), FakeCell(42, xlrd.XL_CELL_NUMBER)],
                        ],
                        merged_cells=[(0, 1, 0, 2)],
                    ),
                    FakeSheet(
                        "Dates",
                        [[FakeCell(45292, xlrd.XL_CELL_DATE)]],
                    ),
                ]
            )

            with patch("utils.excel_legacy_conversion.xlrd.open_workbook", return_value=fake_book):
                converted_path = ensure_openpyxl_workbook_path(
                    source_path,
                    Path(folder),
                    role_label="Result Set",
                    warnings=warnings,
                )

            workbook = openpyxl.load_workbook(converted_path, data_only=True)

        self.assertEqual(".xlsx", converted_path.suffix)
        self.assertNotEqual(source_path, converted_path)
        self.assertEqual(["Data", "Dates"], workbook.sheetnames)
        self.assertEqual("PO", workbook["Data"]["A1"].value)
        self.assertEqual(42, workbook["Data"]["B2"].value)
        self.assertIn("A1:B1", {str(item) for item in workbook["Data"].merged_cells.ranges})
        self.assertEqual(2024, workbook["Dates"]["A1"].value.year)
        self.assertTrue(any(".xls" in warning and "Result Set" in warning for warning in warnings))

    def test_unreadable_legacy_xls_raises_safe_message(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            source_path = Path(folder) / "broken.xls"
            source_path.write_bytes(b"broken")

            with patch(
                "utils.excel_legacy_conversion.xlrd.open_workbook",
                side_effect=xlrd.XLRDError("secret internal path"),
            ):
                with self.assertRaises(ValueError) as context:
                    ensure_openpyxl_workbook_path(
                        source_path,
                        Path(folder),
                        role_label="Result Set",
                    )

        self.assertIn("Result Set", str(context.exception))
        self.assertIn("无法读取 .xls", str(context.exception))
        self.assertNotIn("secret", str(context.exception))


if __name__ == "__main__":
    unittest.main()
