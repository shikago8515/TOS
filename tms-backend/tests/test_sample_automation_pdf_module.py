from __future__ import annotations

from io import BytesIO
import unittest

from openpyxl import load_workbook

from modules.sample_automation_pdf_module import (
    SUMMARY_HEADERS,
    SampleAutomationPdfError,
    assign_change_equipment_ids,
    build_confirmed_workbook_bytes,
    extract_rows_from_table,
    map_summary_headers,
    validate_confirmed_rows,
)


class SampleAutomationPdfModuleTests(unittest.TestCase):
    def test_header_mapping_ignores_market_po_and_keeps_requested_source_columns(self) -> None:
        headers = [
            "GPS Customer Number",
            "Purchase Order",
            "PO Line Aggregator",
            "Market PO Number",
            "Brand",
            "No. of Carton",
            "QTY",
        ]
        self.assertEqual(map_summary_headers(headers), {
            "purchaseOrder": 1,
            "noOfCarton": 5,
        })

    def test_table_extraction_preserves_leading_zero_purchase_order(self) -> None:
        table = [
            ["Purchase Order", "Market PO Number", "No. of Carton"],
            ["0902806223", "0307538725", "3"],
            ["0902806246", "0307538724", "3"],
        ]
        result = extract_rows_from_table(
            table,
            source_file="SO 660.pdf",
            source_id="001-source",
            source_page=1,
        )
        self.assertTrue(result["matched"])
        self.assertEqual(
            [(row["purchaseOrder"], row["noOfCarton"]) for row in result["rows"]],
            [("0902806223", "3"), ("0902806246", "3")],
        )

    def test_non_empty_carton_starts_batch_and_blank_rows_inherit_previous_id(self) -> None:
        rows = [
            {"sourceId": "pdf-a", "purchaseOrder": "4501900001", "noOfCarton": "3"},
            {"sourceId": "pdf-a", "purchaseOrder": "4501900002", "noOfCarton": ""},
            {"sourceId": "pdf-b", "purchaseOrder": "4501900003", "noOfCarton": "1"},
            {"sourceId": "pdf-b", "purchaseOrder": "4501900004", "noOfCarton": ""},
            {"sourceId": "pdf-b", "purchaseOrder": "4501900005", "noOfCarton": "2"},
            {"sourceId": "pdf-b", "purchaseOrder": "4501900006", "noOfCarton": ""},
            {"sourceId": "pdf-b", "purchaseOrder": "4501900007", "noOfCarton": "3"},
        ]
        result = assign_change_equipment_ids(rows)
        self.assertEqual(result["batchCount"], 4)
        self.assertEqual(
            [row["changeEquipmentId"] for row in result["rows"]],
            ["1111", "1111", "1112", "1112", "1113", "1113", "1114"],
        )

    def test_first_blank_carton_in_each_pdf_is_not_guessed(self) -> None:
        result = assign_change_equipment_ids([
            {"sourceId": "pdf-a", "purchaseOrder": "4501900001", "noOfCarton": ""},
            {"sourceId": "pdf-a", "purchaseOrder": "4501900002", "noOfCarton": "2"},
        ])
        self.assertEqual(result["rows"][0]["changeEquipmentId"], "")
        self.assertEqual(result["rows"][0]["issues"][0]["code"], "missing-batch-start")
        self.assertEqual(result["rows"][1]["changeEquipmentId"], "1111")

    def test_confirm_recomputes_ids_instead_of_trusting_client_values(self) -> None:
        rows = validate_confirmed_rows([
            {
                "rowId": "a-1",
                "sourceId": "pdf-a",
                "sourceFile": "a.pdf",
                "sourcePage": 1,
                "purchaseOrder": "4501900001",
                "changeEquipmentId": "9999",
                "noOfCarton": "3",
                "poddDate": "2026-07-23",
                "invoiceNumber": "INV-1111",
            },
            {
                "rowId": "a-2",
                "sourceId": "pdf-a",
                "sourceFile": "a.pdf",
                "sourcePage": 1,
                "purchaseOrder": "4501900002",
                "changeEquipmentId": "9998",
                "noOfCarton": "",
                "poddDate": "",
                "invoiceNumber": "",
            },
        ])
        self.assertEqual([row["changeEquipmentId"] for row in rows], ["1111", "1111"])
        self.assertEqual([row["poddDate"] for row in rows], ["2026-07-23", "2026-07-23"])
        self.assertEqual([row["invoiceNumber"] for row in rows], ["INV-1111", "INV-1111"])

    def test_confirm_requires_one_date_and_invoice_number_per_batch(self) -> None:
        with self.assertRaises(SampleAutomationPdfError) as context:
            validate_confirmed_rows([{
                "rowId": "a-1",
                "sourceId": "pdf-a",
                "sourceFile": "a.pdf",
                "sourcePage": 1,
                "purchaseOrder": "4501900001",
                "noOfCarton": "3",
            }])

        messages = [message for detail in context.exception.details for message in detail["messages"]]
        self.assertTrue(any("PODD DATE" in message for message in messages))
        self.assertTrue(any("inv number" in message for message in messages))

    def test_confirm_rejects_invalid_calendar_date(self) -> None:
        with self.assertRaises(SampleAutomationPdfError) as context:
            validate_confirmed_rows([{
                "rowId": "a-1",
                "sourceId": "pdf-a",
                "sourceFile": "a.pdf",
                "sourcePage": 1,
                "purchaseOrder": "4501900001",
                "noOfCarton": "3",
                "poddDate": "2026-02-30",
                "invoiceNumber": "INV-1111",
            }])

        self.assertIn("YYYY-MM-DD", str(context.exception.details))

    def test_workbook_matches_the_five_column_vent_template(self) -> None:
        content = build_confirmed_workbook_bytes([
            {
                "purchaseOrder": "0902806223",
                "changeEquipmentId": "1111",
                "noOfCarton": "3",
                "poddDate": "2026-07-23",
                "invoiceNumber": "INV-1111",
            },
        ])
        workbook = load_workbook(BytesIO(content), data_only=False)
        worksheet = workbook["PDF Summary"]
        self.assertEqual(tuple(cell.value for cell in worksheet[1]), SUMMARY_HEADERS)
        self.assertEqual(worksheet.max_column, 5)
        self.assertEqual(worksheet["A2"].value, 1111)
        self.assertEqual(worksheet["B2"].value, "0902806223")
        self.assertEqual(worksheet["C2"].value, 3)
        self.assertEqual(worksheet["D2"].value.date().isoformat(), "2026-07-23")
        self.assertEqual(worksheet["D2"].number_format, "yyyy/m/d")
        self.assertEqual(worksheet["E2"].value, "INV-1111")
        self.assertEqual(worksheet["A1"].font.name, "Verdana")
        self.assertEqual(worksheet["A1"].font.sz, 14)
        self.assertTrue(worksheet["A1"].font.bold)
        self.assertEqual(worksheet["A1"].fill.fgColor.rgb[-6:], "3D95FF")
        self.assertEqual(worksheet["A1"].alignment.horizontal, "left")
        self.assertEqual(worksheet.row_dimensions[1].height, 48)
        self.assertEqual(worksheet["A2"].font.name, "Verdana")
        self.assertEqual(worksheet["A2"].font.sz, 8)
        self.assertEqual(worksheet["A2"].fill.fgColor.rgb[-6:], "FFFFFF")
        self.assertEqual(worksheet["A2"].border.left.color.rgb[-6:], "0144D0")
        self.assertEqual(worksheet["A2"].alignment.horizontal, "center")
        self.assertTrue(worksheet["E2"].alignment.wrap_text)
        self.assertEqual(worksheet.row_dimensions[2].height, 20.1)
        self.assertAlmostEqual(worksheet.column_dimensions["A"].width, 44.1363636363636)
        self.assertAlmostEqual(worksheet.column_dimensions["B"].width, 14.7090909090909)
        self.assertAlmostEqual(worksheet.column_dimensions["C"].width, 14.2818181818182)
        self.assertAlmostEqual(worksheet.column_dimensions["D"].width, 21.5727272727273)
        self.assertAlmostEqual(worksheet.column_dimensions["E"].width, 23.0)
        self.assertIsNone(worksheet.freeze_panes)
        self.assertTrue(worksheet.sheet_view.showGridLines)
        self.assertEqual(len(worksheet.tables), 0)


if __name__ == "__main__":
    unittest.main()
