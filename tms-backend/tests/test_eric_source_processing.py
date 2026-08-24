from __future__ import annotations

import importlib
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook

from modules.eric_module import EricModule


class EricSourceProcessingTests(unittest.TestCase):
    def test_read_final_data_preserves_order_and_aggregates_quantity(self) -> None:
        source_processing = importlib.import_module("modules.eric_source_processing")
        with tempfile.TemporaryDirectory() as temp_dir:
            final_path = Path(temp_dir) / "final.xlsx"
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "Final_Data"
            sheet.append([
                "PO Number", "Working Number", "Article Number", "PODD",
                "Shipment Mode", "Gps Customer Number", "Country",
                "PO Number1", "Article Number1", "Size", "Quantity",
            ])
            sheet.append(["123", "WORK-1", "A1", None, "Ocean", "1", "US", "123", "A1", "M", 2])
            sheet.append([None, "WORK-1", "A1", None, "Ocean", "1", "US", "123", "A1", "M", 3])
            workbook.save(final_path)

            result = source_processing.read_final_data(str(final_path))
            facade_result = EricModule().read_final_data(str(final_path))

            key = ("0000000123", "A1", "M")
            self.assertEqual(result["quantity_map"], {key: 5})
            self.assertEqual(result["quantity_order"], [key])
            self.assertEqual(result["po_order"], ["0000000123"])
            self.assertEqual(facade_result, result)
