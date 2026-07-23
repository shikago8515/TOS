from __future__ import annotations

from io import BytesIO
import unittest

from openpyxl import load_workbook

from modules.sample_automation_pdf_module import (
    SUMMARY_HEADERS,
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
            },
            {
                "rowId": "a-2",
                "sourceId": "pdf-a",
                "sourceFile": "a.pdf",
                "sourcePage": 1,
                "purchaseOrder": "4501900002",
                "changeEquipmentId": "9998",
                "noOfCarton": "",
            },
        ])
        self.assertEqual([row["changeEquipmentId"] for row in rows], ["1111", "1111"])

    def test_workbook_contains_only_the_three_execution_columns(self) -> None:
        content = build_confirmed_workbook_bytes([
            {
                "purchaseOrder": "0902806223",
                "changeEquipmentId": "1111",
                "noOfCarton": "3",
            },
        ])
        workbook = load_workbook(BytesIO(content), data_only=False)
        worksheet = workbook["PDF Summary"]
        self.assertEqual(tuple(cell.value for cell in worksheet[1]), SUMMARY_HEADERS)
        self.assertEqual(worksheet.max_column, 3)
        self.assertEqual(worksheet["A2"].value, 902806223)
        self.assertEqual(worksheet["A2"].number_format, "0000000000")
        self.assertEqual(worksheet["B2"].value, "1111")
        self.assertEqual(worksheet["C2"].value, 3)


if __name__ == "__main__":
    unittest.main()
