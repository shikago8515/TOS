from __future__ import annotations

import importlib
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook

from modules.eric_module import EricModule


class EricReconciliationTests(unittest.TestCase):
    def test_conflict_and_quantity_rows_match_the_public_facade(self) -> None:
        reconciliation = importlib.import_module("modules.eric_reconciliation")
        final_data = {
            "records": [
                {"PO Number1": "123", "Working Number": "STYLE-1", "Shipment Mode": "Ocean"},
                {"PO Number1": "123", "Working Number": "STYLE-1", "Shipment Mode": "Air"},
            ]
        }
        key = ("0000000123", "STYLE-1")
        resolution = reconciliation.build_final_shipment_mode_index(final_data)[key]
        self.assertEqual(resolution.status, "conflict")
        self.assertEqual(resolution.diagnostic, "运输方式冲突：Air / Ocean")

        quantity_key = ("0000000123", "STYLE-1", "M")
        rows = reconciliation.build_size_check_rows(
            {quantity_key: 5},
            {quantity_key: 3},
            [quantity_key],
        )
        self.assertEqual(rows, [[
            "0000000123", "STYLE-1", "M", 5, 3, 2,
            reconciliation.CHECK_QTY_DIFF,
        ]])
        self.assertEqual(
            EricModule().build_size_check_rows(
                {quantity_key: 5}, {quantity_key: 3}, [quantity_key]
            ),
            rows,
        )

    def test_process_reconciliation_uses_instance_helpers(self) -> None:
        class DispatchingEricModule(EricModule):
            def __init__(self) -> None:
                self.process_file_calls = 0
                self.workbook_calls = 0

            def process_file(
                self,
                input_file: str,
                output_dir: str,
                request_id: str = "",
            ) -> dict[str, object]:
                self.process_file_calls += 1
                return {"success": True, "output_path": "final.xlsx", "message": ""}

            def read_final_data(self, final_file: str) -> dict[str, object]:
                return {
                    "records": [{"PO Number": "123"}],
                    "po_set": {"123"},
                    "quantity_map": {},
                }

            def extract_ytic_tables(
                self,
                ytic_file: str,
                final_quantity_map: dict[tuple[str, str, str], int],
            ) -> dict[str, object]:
                return {
                    "size_rows": [],
                    "po_set": set(),
                    "quantity_map": {},
                    "quantity_order": [],
                    "source_sheet": "YTIC",
                }

            def build_size_check_rows(
                self,
                final_quantity_map: dict[tuple[str, str, str], int],
                ytic_quantity_map: dict[tuple[str, str, str], int],
                preferred_order: list[tuple[str, str, str]],
            ) -> list[list[object]]:
                return []

            def build_po_text_compare_rows(
                self,
                final_data: dict[str, object],
                ytic_data: dict[str, object],
            ) -> list[list[object]]:
                return []

            def write_reconciliation_workbook(
                self,
                output_file: str,
                final_data: dict[str, object],
                ytic_data: dict[str, object],
                size_check_rows: list[list[object]],
                po_check_rows: list[list[object]],
                summary_rows: list[list[object]],
            ) -> str:
                self.workbook_calls += 1
                Path(output_file).write_bytes(b"generated workbook")
                return output_file

        module = DispatchingEricModule()
        with tempfile.TemporaryDirectory() as output_dir:
            result = module.process_reconciliation("pack.xlsx", "ytic.xlsx", output_dir)

        self.assertTrue(result["success"])
        self.assertEqual(module.process_file_calls, 1)
        self.assertEqual(module.workbook_calls, 1)

    def test_process_file_uses_instance_helpers(self) -> None:
        class DispatchingEricModule(EricModule):
            def __init__(self) -> None:
                self.helper_calls: list[tuple[str, str, str]] = []

            def add_and_fill_columns(self, input_file: str, output_file: str) -> str:
                self.helper_calls.append(("add_and_fill_columns", input_file, output_file))
                return output_file

            def process_split(self, input_file: str, output_file: str) -> str:
                self.helper_calls.append(("process_split", input_file, output_file))
                return output_file

            def process_unpivot(self, input_file: str, output_file: str) -> str:
                self.helper_calls.append(("process_unpivot", input_file, output_file))
                workbook = Workbook()
                try:
                    sheet = workbook.active
                    sheet.title = "Final_Data"
                    sheet.append(["PO Number"])
                    sheet.append(["0000000123"])
                    workbook.save(output_file)
                finally:
                    workbook.close()
                return output_file

        module = DispatchingEricModule()
        with tempfile.TemporaryDirectory() as output_dir:
            result = module.process_file("pack.xlsx", output_dir)

            self.assertTrue(result["success"], result)
            self.assertEqual(result["row_count"], 1)
            self.assertEqual(
                [call[0] for call in module.helper_calls],
                ["add_and_fill_columns", "process_split", "process_unpivot"],
            )
            self.assertEqual(module.helper_calls[0][1], "pack.xlsx")
            self.assertEqual(module.helper_calls[1][1], module.helper_calls[0][2])
            self.assertEqual(module.helper_calls[2][1], module.helper_calls[1][2])
            final_path = Path(result["output_path"])
            temporary_path = Path(module.helper_calls[2][2])
            self.assertTrue(final_path.is_file())
            self.assertGreater(final_path.stat().st_size, 0)
            self.assertEqual(final_path.parent, temporary_path.parent)
            self.assertIn(".part", temporary_path.name)
            self.assertFalse(temporary_path.exists())
