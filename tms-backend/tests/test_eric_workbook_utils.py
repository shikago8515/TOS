from __future__ import annotations

import importlib
import unittest
from datetime import date

from modules.eric_module import EricModule


class EricWorkbookUtilsTests(unittest.TestCase):
    def test_date_key_and_table_normalization_match_the_facade(self) -> None:
        workbook_utils = importlib.import_module("modules.eric_workbook_utils")

        self.assertEqual(
            workbook_utils.normalize_date_output_value(45292),
            date(2024, 1, 1),
        )
        self.assertEqual(workbook_utils.normalize_po_key("123.0"), "0000000123")
        self.assertEqual(workbook_utils.normalize_size_name("A2XL"), "A/2XL")
        self.assertEqual(
            workbook_utils.read_sheet_table([
                [None, None],
                ["PO Number", None],
                ["123", 5],
            ]),
            (["PO Number", "Column 2"], [["123", 5]]),
        )
        self.assertEqual(
            EricModule.normalize_po_key("123.0"),
            workbook_utils.normalize_po_key("123.0"),
        )
