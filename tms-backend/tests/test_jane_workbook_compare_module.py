import importlib
import os
import sys
import unittest
from datetime import date, datetime
from typing import Any
from unittest.mock import PropertyMock, patch

import openpyxl


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)


class JaneWorkbookCompareModuleTests(unittest.TestCase):
    def setUp(self) -> None:
        try:
            module = importlib.import_module("modules.jane_workbook_compare_module")
        except ModuleNotFoundError:
            self.fail("缺少 Jane 成品表共享核对模块")
        self.record_type = module.JaneDetailRecord
        self.module = module.JaneWorkbookCompareModule()

    def _record(
        self,
        po_number: Any,
        po_line_item: Any,
        *,
        working_sheet: str = "WN-1",
        source_role: str = "source",
        **fields: Any,
    ) -> Any:
        return self.record_type(
            working_sheet=working_sheet,
            po_number=po_number,
            po_line_item=po_line_item,
            fields=fields,
            source_role=source_role,
        )

    def test_finish_diagnostic_sheet_does_not_rescan_max_column_per_cell(
        self,
    ) -> None:
        workbook = openpyxl.Workbook()
        worksheet = workbook.active
        worksheet.append(["A", "HeaderDominant", "C", "Remarks"])
        worksheet.append([1, "x", "body-dominant-value", "x" * 60])
        for row_number in range(3, 22):
            worksheet.append([row_number, "x", "x", "x"])

        original_max_column = worksheet.__class__.max_column
        access_count = 0

        def read_real_max_column() -> int:
            nonlocal access_count
            access_count += 1
            return original_max_column.fget(worksheet)

        with patch.object(
            worksheet.__class__,
            "max_column",
            new_callable=PropertyMock,
        ) as mocked_max_column:
            mocked_max_column.side_effect = read_real_max_column
            self.module._finish_diagnostic_sheet(worksheet)

        self.assertLessEqual(access_count, 2)
        self.assertEqual("thin", worksheet["A2"].border.left.style)
        self.assertFalse(worksheet["A2"].alignment.wrap_text)
        self.assertTrue(worksheet["D2"].alignment.wrap_text)
        self.assertEqual("A2", worksheet.freeze_panes)
        self.assertEqual("A1:D21", worksheet.auto_filter.ref)
        self.assertEqual(12, worksheet.column_dimensions["A"].width)
        self.assertEqual(16, worksheet.column_dimensions["B"].width)
        self.assertEqual(21, worksheet.column_dimensions["C"].width)
        self.assertEqual(48, worksheet.column_dimensions["D"].width)

    @staticmethod
    def _detail_workbook() -> openpyxl.Workbook:
        workbook = openpyxl.Workbook()
        worksheet = workbook.active
        worksheet.title = "WN-1"
        headers = [
            "PO Number",
            "Market PO Number",
            "PO Line Item #",
            "Company Code",
            "Working Number",
            "Article Number",
            "Customer Request Date (CRD)",
            "PODD",
            "Plant Code",
            "Customer Size Run",
            "Technical Notation",
            "Shipment Mode",
            "Gps Customer Number",
            "sourcing size",
            "36",
            "40",
            "PO QTY",
            "EACH PO\nTOTAL QTY",
            "_Jane_CATEGORY",
            "_Jane_PO",
        ]
        for column_index, header in enumerate(headers, 1):
            worksheet.cell(row=1, column=column_index, value=header)
        worksheet.cell(row=2, column=14, value="customer size")
        worksheet.cell(row=2, column=15, value="S")
        worksheet.cell(row=2, column=16, value="M")

        first_row = [
            "1001",
            "M1001",
            "10",
            "TMS",
            "WN-1",
            "ART-1",
            "2026-08-31",
            "2026-08-31",
            "P1",
            "",
            "",
            "Ocean",
            "600000",
            "USA",
            2,
            None,
            "=SUM(O3:P3)",
            "=SUMIFS(Q:Q,T:T,T3)",
            "欧美单",
            "1001",
        ]
        second_row = [
            None,
            None,
            "20",
            "TMS",
            "WN-1",
            "ART-1",
            "2026-08-31",
            "2026-08-31",
            "P1",
            "",
            "",
            "Ocean",
            "600000",
            "USA",
            None,
            3,
            "=SUM(O4:P4)",
            None,
            "欧美单",
            "1001",
        ]
        for column_index, value in enumerate(first_row, 1):
            worksheet.cell(row=3, column=column_index, value=value)
        for column_index, value in enumerate(second_row, 1):
            worksheet.cell(row=4, column=column_index, value=value)
        worksheet.cell(row=5, column=14, value="Sub. Total ")
        worksheet.cell(row=6, column=1, value="Total")
        worksheet.column_dimensions["S"].hidden = True
        worksheet.column_dimensions["T"].hidden = True
        return workbook

    def test_matches_excel_identifier_and_value_types(self) -> None:
        source_records = [
            self._record(
                "000001001",
                "10.0",
                shipment_mode="Ocean",
                podd=date(2026, 8, 31),
                quantity=10,
            )
        ]
        generated_records = [
            self._record(
                1001,
                10,
                source_role="generated",
                shipment_mode="Ocean",
                podd=datetime(2026, 8, 31),
                quantity=10.0,
            )
        ]

        comparisons = self.module.compare_records(source_records, generated_records)

        self.assertEqual(1, len(comparisons))
        self.assertEqual("OK", comparisons[0].status)
        self.assertEqual([], comparisons[0].differences)

    def test_reports_field_mismatch_and_bidirectional_missing_rows(self) -> None:
        source_records = [
            self._record("1001", "10", shipment_mode="Ocean"),
            self._record("1002", "10", shipment_mode="Air"),
        ]
        generated_records = [
            self._record(
                "1001",
                "10",
                source_role="generated",
                shipment_mode="Sea",
            ),
            self._record(
                "1003",
                "10",
                source_role="generated",
                shipment_mode="Air",
            ),
        ]

        comparisons = self.module.compare_records(source_records, generated_records)
        comparisons_by_po = {
            comparison.display_po_number: comparison
            for comparison in comparisons
        }

        mismatch = comparisons_by_po["1001"]
        self.assertEqual("DIFFERENT", mismatch.status)
        self.assertEqual(
            ["shipment_mode"],
            [difference.field_name for difference in mismatch.differences],
        )
        self.assertIn("shipment_mode 不一致", mismatch.remarks)
        self.assertEqual(
            "MISSING_IN_OUTPUT",
            comparisons_by_po["1002"].status,
        )
        self.assertIn(
            "最终成品表未找到",
            comparisons_by_po["1002"].remarks,
        )
        self.assertEqual(
            "MISSING_IN_SOURCE",
            comparisons_by_po["1003"].status,
        )
        self.assertIn(
            "来源数据未找到",
            comparisons_by_po["1003"].remarks,
        )

    def test_duplicate_key_is_not_aggregated(self) -> None:
        source_records = [
            self._record("1001", "10", quantity=2),
            self._record("1001", "10", quantity=3),
        ]

        comparisons = self.module.compare_records(source_records, [])

        self.assertEqual(1, len(comparisons))
        self.assertEqual("DUPLICATE_KEY", comparisons[0].status)
        self.assertIn("来源出现 2 条重复记录", comparisons[0].remarks)

    def test_extracts_visible_rows_and_computes_formula_business_values(
        self,
    ) -> None:
        records = self.module.extract_detail_records(
            self._detail_workbook(),
            source_role="generated",
        )

        self.assertEqual(
            [("1001", "10"), ("1001", "20")],
            [
                (str(record.po_number), str(record.po_line_item))
                for record in records
            ],
        )
        self.assertEqual(2, records[0].fields["36"])
        self.assertEqual(3, records[1].fields["40"])
        self.assertEqual(2.0, records[0].fields["PO QTY"])
        self.assertEqual(3.0, records[1].fields["PO QTY"])
        self.assertEqual(5.0, records[0].fields["EACH PO TOTAL QTY"])
        self.assertIsNone(records[1].fields["EACH PO TOTAL QTY"])
        self.assertEqual("USA", records[0].fields["DESTINATION"])
        self.assertEqual(
            "M1001",
            records[1].fields["Market PO Number"],
        )
        self.assertNotIn("_Jane_CATEGORY", records[0].fields)
        self.assertNotIn("_Jane_PO", records[0].fields)

    def test_extracts_each_repeated_size_section_with_its_active_headers(
        self,
    ) -> None:
        workbook = self._detail_workbook()
        worksheet = workbook["WN-1"]
        worksheet.cell(row=6, column=1, value=None)
        worksheet.cell(row=6, column=14, value="sourcing size")
        worksheet.cell(row=6, column=15, value="A38")
        worksheet.cell(row=6, column=17, value="PO QTY")
        worksheet.cell(row=6, column=18, value="EACH PO\nTOTAL QTY")
        worksheet.cell(row=7, column=14, value="customer size")
        worksheet.cell(row=7, column=15, value="A/XS")
        values = {
            1: "2001",
            2: "M2001",
            3: "10",
            4: "TMS",
            5: "WN-1",
            6: "ART-2",
            7: "2026-09-01",
            8: "2026-09-01",
            9: "P1",
            12: "Air",
            13: "600001",
            14: "JAPAN",
            15: 7,
            17: "=SUM(O8:P8)",
            18: "=SUMIFS(Q:Q,T:T,T8)",
            19: "亚洲单",
            20: "2001",
        }
        for column_index, value in values.items():
            worksheet.cell(row=8, column=column_index, value=value)
        worksheet.cell(row=9, column=14, value="Sub. Total ")
        worksheet.cell(row=10, column=1, value="Total")

        records = self.module.extract_detail_records(
            workbook,
            source_role="generated",
        )

        self.assertEqual(3, len(records))
        self.assertEqual("2001", records[2].po_number)
        self.assertEqual(7, records[2].fields["A38"])
        self.assertNotIn("36", records[2].fields)

    def test_each_po_total_is_scoped_to_working_sheet(self) -> None:
        workbook = self._detail_workbook()
        second_sheet = workbook.copy_worksheet(workbook["WN-1"])
        second_sheet.title = "WN-2"
        second_sheet.cell(row=3, column=3, value="30")
        second_sheet.cell(row=3, column=15, value=7)
        second_sheet.cell(row=4, column=3).value = None

        records = self.module.extract_detail_records(
            workbook,
            source_role="generated",
        )
        first_rows = {
            record.working_sheet: record
            for record in records
            if str(record.po_line_item) in {"10", "30"}
        }

        self.assertEqual(
            5.0,
            first_rows["WN-1"].fields["EACH PO TOTAL QTY"],
        )
        self.assertEqual(
            7.0,
            first_rows["WN-2"].fields["EACH PO TOTAL QTY"],
        )

    def test_writes_paired_details_and_only_colors_mismatched_values(
        self,
    ) -> None:
        workbook = openpyxl.Workbook()
        workbook.active.title = "WN-1"
        stats = self.module.write_comparison_sheets(
            workbook,
            source_records=[
                self._record(
                    "1001",
                    "10",
                    **{
                        "Shipment Mode": "Ocean",
                        "PODD": "2026-08-31",
                    },
                )
            ],
            generated_records=[
                self._record(
                    "1001",
                    "10",
                    source_role="generated",
                    **{
                        "Shipment Mode": "Air",
                        "PODD": "2026-08-31",
                    },
                )
            ],
        )

        details = workbook["Details_Compare"]
        headers = [cell.value for cell in details[1]]
        source_mode_col = headers.index("Source - Shipment Mode") + 1
        generated_mode_col = headers.index("Generated - Shipment Mode") + 1
        source_podd_col = headers.index("Source - PODD") + 1
        self.assertTrue(
            details.cell(2, source_mode_col).fill.fgColor.rgb.endswith(
                "FFC7CE"
            )
        )
        self.assertTrue(
            details.cell(2, generated_mode_col).fill.fgColor.rgb.endswith(
                "FFC7CE"
            )
        )
        self.assertIsNone(details.cell(2, source_podd_col).fill.fill_type)
        self.assertEqual(
            "DIFFERENT",
            details.cell(2, headers.index("Status") + 1).value,
        )
        self.assertEqual(1, stats.different_field_count)

    def test_details_field_order_prefers_generated_workbook_columns(
        self,
    ) -> None:
        workbook = openpyxl.Workbook()
        source = self._record(
            1001,
            10,
            **{"40": 2, "36": 3, "PO QTY": 5},
        )
        generated = self._record(
            1001,
            10,
            source_role="generated",
            **{"36": 3, "40": 2, "PO QTY": 5},
        )

        self.module.write_comparison_sheets(
            workbook,
            source_records=[source],
            generated_records=[generated],
        )

        headers = [cell.value for cell in workbook["Details_Compare"][1]]
        self.assertLess(
            headers.index("Source - 36"),
            headers.index("Source - 40"),
        )

    def test_replaces_old_sheets_and_marks_missing_diagnostics_orange(
        self,
    ) -> None:
        workbook = openpyxl.Workbook()
        workbook.active.title = "PO_Text_Compare"
        workbook.active.append(["stale"])
        workbook.create_sheet("Details_Compare").append(["stale"])

        stats = self.module.write_comparison_sheets(
            workbook,
            source_records=[
                self._record(
                    "1001",
                    "10",
                    **{"Shipment Mode": "Ocean"},
                )
            ],
            generated_records=[],
        )

        self.assertEqual(1, workbook.sheetnames.count("PO_Text_Compare"))
        self.assertEqual(1, workbook.sheetnames.count("Details_Compare"))
        po_compare = workbook["PO_Text_Compare"]
        self.assertEqual(
            ("1001", True, False, "MISSING_IN_OUTPUT"),
            tuple(po_compare.cell(2, column).value for column in range(1, 5)),
        )
        details = workbook["Details_Compare"]
        headers = [cell.value for cell in details[1]]
        status_col = headers.index("Status") + 1
        remarks_col = headers.index("Remarks") + 1
        source_mode_col = headers.index("Source - Shipment Mode") + 1
        self.assertEqual(
            "MISSING_IN_OUTPUT",
            details.cell(2, status_col).value,
        )
        for column_index in (1, 2, 3, status_col, remarks_col):
            self.assertTrue(
                details.cell(2, column_index).fill.fgColor.rgb.endswith(
                    "FCE4D6"
                )
            )
        self.assertIsNone(details.cell(2, source_mode_col).fill.fill_type)
        self.assertEqual(1, stats.missing_record_count)


if __name__ == "__main__":
    unittest.main()
