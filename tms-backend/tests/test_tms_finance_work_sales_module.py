import os
import sys
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch

import openpyxl
from fastapi import FastAPI
from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.tms_finance_work_sales_module import (  # noqa: E402
    TmsFinanceWorkSalesModule,
)


BULK_SALES_HEADERS = [
    "R",
    "MONTH",
    "YEAR",
    "SALES INVOICE NUMBER",
    "SALES INVOICE DATE",
    "*SALES INVOICE AMT (GROSS)",
    "*SALES INVOICE AMT (NET)",
    "TAX (%)",
    "TAX AMT",
    "*BUYER NAME",
    "BILL TO",
    "FACTORY  PAYMENT TERM",
    "BUYER PAYMENT TERM",
    "ACTUAL BUYER PAYMENT TERM",
    "STYLE NUMBER",
    "CUSTOMER SEASON",
    "ORDER NUMBER",
    "COLOR CODE",
    "FACTORY  CURRENCY",
    "FACTORY  UNIT PX",
    "BUYER  CURRENCY",
    "BUYER  UNIT PX",
    "ESTIMATED LANDED COST UNIT PRICE (USD)",
    "ESTIMATED LANDED COST AMOUNT (USD)",
    "ACT SAILING DATE",
    "PROJECTED SAILING DATE",
    "REAL FACTORY  PRICE / USD",
    "ROE AGREED",
    "*ORDER QTY",
    "SHIP QTY",
    "L/C NUMBER",
    "INVOICE STATUS",
    "NAME OF FACTORY",
    "LCs BENEFICIARY",
    "PUR INVOICE AMOUNT",
    "SHIP MODE",
    "ACTUAL SHIP MODE",
    "HANDOVER DATE",
]

SALES_HEADERS = [
    "Style Number",
    "Unit Price(include VAT)",
    "Unit Price(exclude VAT)",
    "Ship Quantity",
    "Total price excluding VAT and VAS",
    "VAS",
    "Promo price upcharge",
    "Sales Amount after deduction",
    "VAT Amount",
    "Gross Amount(include the VAT)",
    "AR Amount",
    "Total amount in Iplex system (include VAT)",
    "Total amount in Iplex system (exclude VAT)",
    "difference",
    "",
    "MERCH",
    "HANDOVER DATE",
    "SALES INVOICE NUMBER",
]

PURCHASE_HEADERS = [
    "Style Number",
    "Unit Price(include VAT)",
    "Unit Price(exclude VAT)",
    "Ship Quantity",
    "Purchase Amount",
    "NET RE-ROUTE SURCHARGE",
    "VAT Amount",
    "RE-ROUTE SURCHARGE",
    "Gross Amount",
    "AP Amount",
    "Total amount in Iplex system (include VAT)",
    "Total amount in Iplex system (exclude VAT)",
    "difference",
    "",
    "",
    "MERCH",
    "HANDOVER DATE",
    "SALES INVOICE NUMBER",
]

SPLIT_PURCHASE_HEADERS = [
    "Style Number",
    "Unit Price (include VAT)",
    "Unit Price (exclude VAT)",
    "Ship Quantity",
    "Purchase Amount",
    "NET RE-ROUTE SURCHARGE",
    "VAT Amount",
    "RE-ROUTE SURCHARGE",
    "Gross Amount",
    "AP Amount",
    "Total amount in Iplex system (include VAT)",
    "Total amount in Iplex system (exclude VAT)",
    "Difference",
    "",
    "MERCH",
    "PODD",
    "SALES INVOICE NUMBER",
]

SPLIT_SALES_HEADERS = [
    "Style Number",
    "Unit Price (include VAT)",
    "Unit Price (exclude VAT)",
    "Ship Quantity",
    "Total price excluding VAT and VAS",
    "VAS",
    "Promo price upcharge",
    "Sales Amount after deduction",
    "VAT Amount",
    "Gross Amount (include the VAT)",
    "AR Amount",
    "Total amount in Iplex system (include VAT)",
    "Total amount in Iplex system (exclude VAT)",
    "Difference",
    "",
    "MERCH",
    "PODD",
    "SALES INVOICE NUMBER",
]


def _bulk_rows() -> list[dict[str, object]]:
    return [
        {
            "invoice": "14-05-26-0063",
            "invoice_date": datetime(2026, 5, 7),
            "style": "RC2610OW001.",
            "order": "0901888496",
            "buyer_unit_price": 125.17,
            "factory_unit_price": 113.82,
            "quantity": 2977,
            "sales_amount_net": 422682.26,
            "purchase_amount": 338842.14,
            "handover_date": datetime(2026, 5, 7),
        },
        {
            "invoice": "14-05-26-0063",
            "invoice_date": datetime(2026, 5, 7),
            "style": "RC2610OW000.",
            "order": "0901888497",
            "buyer_unit_price": 127.3,
            "factory_unit_price": 115.6,
            "quantity": 5053,
            "sales_amount_net": 729646.74,
            "purchase_amount": 584126.8,
            "handover_date": datetime(2026, 5, 7),
        },
        {
            "invoice": "14-05-26-0063",
            "invoice_date": datetime(2026, 5, 7),
            "style": "RC2610OW000.",
            "order": "0901888498",
            "buyer_unit_price": 127.3,
            "factory_unit_price": 115.6,
            "quantity": 5574,
            "sales_amount_net": 804878.47,
            "purchase_amount": 644354.4,
            "handover_date": datetime(2026, 5, 7),
        },
        {
            "invoice": "14-05-26-0063",
            "invoice_date": datetime(2026, 5, 7),
            "style": "RC2610OW001.",
            "order": "0901888499",
            "buyer_unit_price": 125.17,
            "factory_unit_price": 113.82,
            "quantity": 2896,
            "sales_amount_net": 411181.68,
            "purchase_amount": 329622.72,
            "handover_date": datetime(2026, 5, 7),
        },
        {
            "invoice": "14-05-26-0062",
            "invoice_date": datetime(2026, 5, 7),
            "style": "RC2610OW000.",
            "order": "0901888497",
            "buyer_unit_price": 127.3,
            "factory_unit_price": 115.6,
            "quantity": 1804,
            "sales_amount_net": 260496.63,
            "purchase_amount": 208542.4,
            "handover_date": datetime(2026, 5, 7),
        },
        {
            "invoice": "14-05-26-0062",
            "invoice_date": datetime(2026, 5, 7),
            "style": "RC2610OW001.",
            "order": "0901888500",
            "buyer_unit_price": 125.17,
            "factory_unit_price": 113.82,
            "quantity": 1442,
            "sales_amount_net": 204740,
            "purchase_amount": 164128.44,
            "handover_date": datetime(2026, 5, 7),
        },
        {
            "invoice": "14-05-26-0062",
            "invoice_date": datetime(2026, 5, 7),
            "style": "RC2610OW001.",
            "order": "0901888501",
            "buyer_unit_price": 125.17,
            "factory_unit_price": 113.82,
            "quantity": 1504,
            "sales_amount_net": 213542.96,
            "purchase_amount": 171185.28,
            "handover_date": datetime(2026, 5, 7),
        },
        {
            "invoice": "14-05-26-0062",
            "invoice_date": datetime(2026, 5, 7),
            "style": "RC2610OW000.",
            "order": "0901888502",
            "buyer_unit_price": 127.3,
            "factory_unit_price": 115.6,
            "quantity": 2005,
            "sales_amount_net": 289520.93,
            "purchase_amount": 231778,
            "handover_date": datetime(2026, 5, 7),
        },
    ]


def _old_target_row() -> dict[str, object]:
    return {
        "invoice": "14-04-26-0001",
        "style": "OLDSTYLE.",
        "buyer_unit_price": 99.9,
        "factory_unit_price": 88.8,
        "quantity": 10,
        "sales_amount_net": 1128.87,
        "purchase_amount": 888.0,
        "handover_date": datetime(2026, 4, 30),
    }


class TmsFinanceWorkSalesModuleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.module = TmsFinanceWorkSalesModule()

    def _create_bulk_sales_workbook(self, path: str, rows: list[dict[str, object]]) -> None:
        workbook = openpyxl.Workbook()
        ws = workbook.active
        ws.title = "Sheet1"
        ws.append(BULK_SALES_HEADERS)
        for row in rows:
            values = {header: "" for header in BULK_SALES_HEADERS}
            values.update(
                {
                    "MONTH": "5",
                    "YEAR": "2026",
                    "SALES INVOICE NUMBER": row["invoice"],
                    "SALES INVOICE DATE": row.get("invoice_date"),
                    "*SALES INVOICE AMT (NET)": row["sales_amount_net"],
                    "STYLE NUMBER": row["style"],
                    "ORDER NUMBER": row["order"],
                    "FACTORY  CURRENCY": "RMB",
                    "FACTORY  UNIT PX": row["factory_unit_price"],
                    "BUYER  CURRENCY": "RMB",
                    "BUYER  UNIT PX": row["buyer_unit_price"],
                    "SHIP QTY": row["quantity"],
                    "PUR INVOICE AMOUNT": row["purchase_amount"],
                    "HANDOVER DATE": row["handover_date"],
                }
            )
            ws.append([values[header] for header in BULK_SALES_HEADERS])
        workbook.save(path)

    def _create_turnover_workbook(self, path: str, rows: list[dict[str, object]]) -> None:
        workbook = openpyxl.Workbook()
        ws = workbook.active
        ws.title = "Turnover Details"
        ws["A1"] = "Turnover Details MAY 2026"
        ws["E2"] = "SALES"
        ws["F2"] = "OTHER INCOME"
        ws["I2"] = "TAX"
        ws["J2"] = "AR"
        for column, header in enumerate(SALES_HEADERS, start=1):
            ws.cell(3, column).value = header
        for row_index, row in enumerate(rows, start=4):
            self._write_sales_template_row(ws, row_index, row)
        sales_total_row = 4 + len(rows)
        self._write_total_row(ws, sales_total_row, 4, sales_total_row - 1)
        ws.cell(sales_total_row + 1, 9).value = f"=I{sales_total_row}"

        purchase_title_row = sales_total_row + 4
        purchase_header_row = sales_total_row + 6
        ws.cell(purchase_title_row, 1).value = "Purchase Details MAY 2026"
        ws.cell(purchase_title_row + 1, 5).value = "Purchase"
        for column, header in enumerate(PURCHASE_HEADERS, start=1):
            ws.cell(purchase_header_row, column).value = header
        for row_index, row in enumerate(rows, start=purchase_header_row + 1):
            self._write_purchase_template_row(ws, row_index, row)
        purchase_total_row = purchase_header_row + 1 + len(rows)
        self._write_total_row(ws, purchase_total_row, purchase_header_row + 1, purchase_total_row - 1)
        workbook.save(path)

    def _create_empty_turnover_template(
        self,
        path: str,
        sales_blank_rows: int = 8,
    ) -> None:
        workbook = openpyxl.Workbook()
        ws = workbook.active
        ws.title = "Turnover Details"
        ws["A1"] = "Turnover Details MAY 2026"
        ws["E2"] = "SALES"
        ws["F2"] = "OTHER INCOME"
        ws["I2"] = "TAX"
        ws["J2"] = "AR"
        for column, header in enumerate(SALES_HEADERS, start=1):
            ws.cell(3, column).value = header

        purchase_title_row = 4 + sales_blank_rows + 4
        purchase_header_row = purchase_title_row + 2
        ws.cell(purchase_title_row, 1).value = "Purchase Details MAY 2026"
        ws.cell(purchase_title_row + 1, 5).value = "Purchase"
        for column, header in enumerate(PURCHASE_HEADERS, start=1):
            ws.cell(purchase_header_row, column).value = header
        workbook.save(path)

    def _create_split_turnover_template(
        self,
        path: str,
        rows: list[dict[str, object]] | None = None,
    ) -> None:
        rows = rows or []
        workbook = openpyxl.Workbook()
        sales_ws = workbook.active
        sales_ws.title = "Sales Details"
        purchase_ws = workbook.create_sheet("Purchase Details")

        for ws, title, headers in (
            (sales_ws, "Sales Details", SPLIT_SALES_HEADERS),
            (purchase_ws, "Purchase Details", SPLIT_PURCHASE_HEADERS),
        ):
            ws["A1"] = title
            ws["B1"] = datetime(2026, 5, 1)
            ws["B1"].number_format = "mm/yyyy"
            for column, header in enumerate(headers, start=1):
                ws.cell(2, column).value = header

        for row_index, row in enumerate(rows, start=3):
            self._write_sales_template_row(sales_ws, row_index, row)
            self._write_split_purchase_template_row(purchase_ws, row_index, row)
        workbook.save(path)

    def _write_sales_template_row(self, ws, row_index: int, row: dict[str, object]) -> None:
        ws.cell(row_index, 1).value = row["style"]
        ws.cell(row_index, 3).value = row["buyer_unit_price"]
        ws.cell(row_index, 4).value = row["quantity"]
        ws.cell(row_index, 5).value = f"=ROUND(C{row_index}*D{row_index},2)"
        ws.cell(row_index, 6).value = f"=ROUND(0.483581*D{row_index},2)"
        ws.cell(row_index, 8).value = f"=ROUND(E{row_index}+F{row_index}+G{row_index},2)"
        ws.cell(row_index, 9).value = f"=ROUND(H{row_index}*0.13,2)"
        ws.cell(row_index, 10).value = f"=H{row_index}+I{row_index}"
        ws.cell(row_index, 12).value = row["sales_amount_net"]
        ws.cell(row_index, 14).value = f"=J{row_index}-L{row_index}"
        ws.cell(row_index, 15).value = "Issued VAT inv."
        ws.cell(row_index, 16).value = "Caroline"
        ws.cell(row_index, 17).value = row["handover_date"]
        ws.cell(row_index, 18).value = row["invoice"]

    def _write_purchase_template_row(self, ws, row_index: int, row: dict[str, object]) -> None:
        ws.cell(row_index, 1).value = row["style"]
        ws.cell(row_index, 3).value = row["factory_unit_price"]
        ws.cell(row_index, 4).value = row["quantity"]
        ws.cell(row_index, 5).value = f"=ROUND(C{row_index}*D{row_index},2)"
        ws.cell(row_index, 7).value = f"=ROUND((E{row_index})*0.13,2)"
        ws.cell(row_index, 9).value = f"=E{row_index}+G{row_index}+F{row_index}"
        ws.cell(row_index, 12).value = row["purchase_amount"]
        ws.cell(row_index, 13).value = f"=E{row_index}-L{row_index}"
        ws.cell(row_index, 14).value = "received VAT inv."
        ws.cell(row_index, 16).value = "Caroline"
        ws.cell(row_index, 17).value = row["handover_date"]
        ws.cell(row_index, 18).value = row["invoice"]

    def _write_split_purchase_template_row(
        self,
        ws,
        row_index: int,
        row: dict[str, object],
    ) -> None:
        ws.cell(row_index, 1).value = row["style"]
        ws.cell(row_index, 3).value = row["factory_unit_price"]
        ws.cell(row_index, 4).value = row["quantity"]
        ws.cell(row_index, 5).value = f"=ROUND(C{row_index}*D{row_index},2)"
        ws.cell(row_index, 7).value = f"=ROUND((E{row_index})*0.13,2)"
        ws.cell(row_index, 9).value = f"=E{row_index}+G{row_index}+F{row_index}"
        ws.cell(row_index, 12).value = row["purchase_amount"]
        ws.cell(row_index, 13).value = f"=E{row_index}-L{row_index}"
        ws.cell(row_index, 14).value = "received VAT inv."
        ws.cell(row_index, 15).value = "Caroline"
        ws.cell(row_index, 16).value = row["handover_date"]
        ws.cell(row_index, 17).value = row["invoice"]

    def _write_total_row(self, ws, total_row: int, start_row: int, end_row: int) -> None:
        for column in range(4, 15):
            letter = openpyxl.utils.get_column_letter(column)
            ws.cell(total_row, column).value = f"=SUM({letter}{start_row}:{letter}{end_row})"

    def test_rebuilds_empty_turnover_details_from_bulk_sales_rows(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bulk sales.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            self._create_bulk_sales_workbook(bulk_path, _bulk_rows())
            self._create_empty_turnover_template(turnover_path)

            result = self.module.process_files(
                bulk_sales_path=bulk_path,
                turnover_path=turnover_path,
                output_dir=tmpdir,
            )

            self.assertTrue(result["success"])
            self.assertEqual(result["source_row_count"], 8)
            self.assertEqual(result["sales_written_count"], 8)
            self.assertEqual(result["purchase_written_count"], 8)
            self.assertEqual(result["cleared_sales_count"], 0)
            self.assertEqual(result["cleared_purchase_count"], 0)
            self.assertEqual(result["sales_appended_count"], 8)
            self.assertEqual(result["purchase_appended_count"], 8)
            self.assertEqual(result["duplicate_count"], 0)
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                ws = output_wb["Turnover Details"]
                self.assertNotIn("Work Sales Summary", output_wb.sheetnames)
                self.assertEqual(ws.cell(4, 1).value, "RC2610OW001.")
                self.assertEqual(ws.cell(4, 3).value, 125.17)
                self.assertEqual(ws.cell(4, 4).value, 2977)
                self.assertEqual(ws.cell(4, 12).value, 422682.26)
                self.assertEqual(ws.cell(4, 15).value, "Issued VAT inv.")
                self.assertEqual(ws.cell(4, 16).value, "Caroline")
                self.assertEqual(ws.cell(4, 18).value, "14-05-26-0063")
                self.assertEqual(ws.cell(4, 5).value, "=ROUND(C4*D4,2)")
                self.assertEqual(ws.cell(4, 6).value, "=ROUND(0.483581*D4,2)")
                self.assertEqual(ws.cell(12, 4).value, "=SUM(D4:D11)")
                self.assertEqual(ws.cell(13, 9).value, "=I12")
                self.assertEqual(ws.cell(16, 1).value, "Purchase Details MAY 2026")
                self.assertEqual(ws.cell(18, 1).value, "Style Number")
                self.assertEqual(ws.cell(19, 1).value, "RC2610OW001.")
                self.assertEqual(ws.cell(19, 3).value, 113.82)
                self.assertEqual(ws.cell(19, 4).value, 2977)
                self.assertEqual(ws.cell(19, 12).value, 338842.14)
                self.assertEqual(ws.cell(19, 14).value, "received VAT inv.")
                self.assertEqual(ws.cell(19, 16).value, "Caroline")
                self.assertEqual(ws.cell(19, 18).value, "14-05-26-0063")
                self.assertEqual(ws.cell(19, 5).value, "=ROUND(C19*D19,2)")
                self.assertEqual(ws.cell(27, 4).value, "=SUM(D19:D26)")
            finally:
                output_wb.close()

    def test_reads_bulk_sales_from_candidate_sheet_and_header_row(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bulk sales.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            self._create_bulk_sales_workbook(bulk_path, _bulk_rows())
            self._create_empty_turnover_template(turnover_path)

            workbook = openpyxl.load_workbook(bulk_path)
            workbook["Sheet1"].title = "BULK DATA"
            data_ws = workbook["BULK DATA"]
            data_ws.insert_rows(1, 39)
            cover = workbook.create_sheet("Cover", 0)
            cover.append(["STYLE NUMBER"])
            workbook.active = 0
            workbook.save(bulk_path)

            result = self.module.process_files(
                bulk_sales_path=bulk_path,
                turnover_path=turnover_path,
                output_dir=tmpdir,
            )

            self.assertTrue(result["success"])
            self.assertEqual(result["source_row_count"], 8)

    def test_missing_bulk_sales_columns_reports_file_and_sheet(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bad bulk.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            workbook = openpyxl.Workbook()
            ws = workbook.active
            ws.title = "BULK DATA"
            ws.append(["STYLE NUMBER", "SHIP QTY"])
            workbook.save(bulk_path)
            self._create_empty_turnover_template(turnover_path)

            with self.assertRaises(ValueError) as ctx:
                self.module.process_files(
                    bulk_sales_path=bulk_path,
                    turnover_path=turnover_path,
                    output_dir=tmpdir,
                )

            message = str(ctx.exception)
            self.assertIn("bad bulk.xlsx", message)
            self.assertIn("BULK DATA", message)
            self.assertIn("SALES INVOICE NUMBER", message)

    def test_replaces_existing_turnover_details_instead_of_appending(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bulk sales.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            self._create_bulk_sales_workbook(bulk_path, _bulk_rows())
            self._create_turnover_workbook(turnover_path, [_old_target_row()])

            result = self.module.process_files(
                bulk_sales_path=bulk_path,
                turnover_path=turnover_path,
                output_dir=tmpdir,
            )

            self.assertEqual(result["source_row_count"], 8)
            self.assertEqual(result["sales_written_count"], 8)
            self.assertEqual(result["purchase_written_count"], 8)
            self.assertEqual(result["cleared_sales_count"], 1)
            self.assertEqual(result["cleared_purchase_count"], 1)
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                ws = output_wb["Turnover Details"]
                details_values = [
                    ws.cell(row, column).value
                    for row in range(1, ws.max_row + 1)
                    for column in range(1, ws.max_column + 1)
                ]
                self.assertNotIn("OLDSTYLE.", details_values)
                self.assertEqual(ws.cell(4, 1).value, "RC2610OW001.")
                self.assertEqual(ws.cell(11, 1).value, "RC2610OW000.")
                self.assertEqual(ws.cell(12, 4).value, "=SUM(D4:D11)")
                self.assertEqual(ws.cell(19, 1).value, "RC2610OW001.")
                self.assertEqual(ws.cell(26, 1).value, "RC2610OW000.")
                self.assertEqual(ws.cell(27, 4).value, "=SUM(D19:D26)")
            finally:
                output_wb.close()

    def test_expands_turnover_details_when_source_exceeds_blank_template_capacity(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bulk sales.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            self._create_bulk_sales_workbook(bulk_path, _bulk_rows())
            self._create_empty_turnover_template(turnover_path, sales_blank_rows=1)

            result = self.module.process_files(
                bulk_sales_path=bulk_path,
                turnover_path=turnover_path,
                output_dir=tmpdir,
            )

            self.assertEqual(result["sales_written_count"], 8)
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                ws = output_wb["Turnover Details"]
                self.assertEqual(ws.cell(16, 1).value, "Purchase Details MAY 2026")
                self.assertEqual(ws.cell(18, 1).value, "Style Number")
                self.assertEqual(ws.cell(27, 4).value, "=SUM(D19:D26)")
            finally:
                output_wb.close()

    def test_rebuilds_split_sales_and_purchase_template_with_podd_dates(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bulk sales.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            self._create_bulk_sales_workbook(bulk_path, _bulk_rows())
            self._create_split_turnover_template(turnover_path, [_old_target_row()])

            result = self.module.process_files(
                bulk_sales_path=bulk_path,
                turnover_path=turnover_path,
                output_dir=tmpdir,
            )

            self.assertTrue(result["success"])
            self.assertEqual(result["source_row_count"], 8)
            self.assertEqual(result["sales_written_count"], 8)
            self.assertEqual(result["purchase_written_count"], 8)
            self.assertEqual(result["cleared_sales_count"], 1)
            self.assertEqual(result["cleared_purchase_count"], 1)
            output_wb = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                self.assertIn("Sales Details", output_wb.sheetnames)
                self.assertIn("Purchase Details", output_wb.sheetnames)
                self.assertNotIn("Turnover Details", output_wb.sheetnames)

                sales_ws = output_wb["Sales Details"]
                purchase_ws = output_wb["Purchase Details"]
                self.assertEqual(sales_ws["B1"].value, datetime(2026, 5, 1))
                self.assertEqual(purchase_ws["B1"].value, datetime(2026, 5, 1))
                self.assertEqual(sales_ws["B1"].number_format, "mm/yyyy")
                self.assertEqual(purchase_ws["B1"].number_format, "mm/yyyy")
                self.assertEqual(sales_ws.cell(2, 17).value, "PODD")
                self.assertEqual(purchase_ws.cell(2, 16).value, "PODD")

                all_values = [
                    ws.cell(row, column).value
                    for ws in (sales_ws, purchase_ws)
                    for row in range(1, ws.max_row + 1)
                    for column in range(1, ws.max_column + 1)
                ]
                self.assertNotIn("OLDSTYLE.", all_values)

                self.assertEqual(sales_ws.cell(3, 1).value, "RC2610OW001.")
                self.assertEqual(sales_ws.cell(3, 3).value, 125.17)
                self.assertEqual(sales_ws.cell(3, 4).value, 2977)
                self.assertEqual(sales_ws.cell(3, 12).value, 422682.26)
                self.assertEqual(sales_ws.cell(3, 15).value, "Issued VAT inv.")
                self.assertEqual(sales_ws.cell(3, 16).value, "Caroline")
                self.assertEqual(sales_ws.cell(3, 17).value, datetime(2026, 5, 7))
                self.assertEqual(sales_ws.cell(3, 18).value, "14-05-26-0063")
                self.assertEqual(sales_ws.cell(3, 5).value, "=ROUND(C3*D3,2)")
                self.assertEqual(sales_ws.cell(11, 4).value, "=SUM(D3:D10)")
                self.assertEqual(sales_ws.cell(12, 9).value, "=I11")

                self.assertEqual(purchase_ws.cell(3, 1).value, "RC2610OW001.")
                self.assertEqual(purchase_ws.cell(3, 3).value, 113.82)
                self.assertEqual(purchase_ws.cell(3, 4).value, 2977)
                self.assertEqual(purchase_ws.cell(3, 12).value, 338842.14)
                self.assertEqual(purchase_ws.cell(3, 14).value, "received VAT inv.")
                self.assertEqual(purchase_ws.cell(3, 15).value, "Caroline")
                self.assertEqual(purchase_ws.cell(3, 16).value, datetime(2026, 5, 7))
                self.assertEqual(purchase_ws.cell(3, 17).value, "14-05-26-0063")
                self.assertEqual(purchase_ws.cell(3, 5).value, "=ROUND(C3*D3,2)")
                self.assertEqual(purchase_ws.cell(11, 4).value, "=SUM(D3:D10)")
            finally:
                output_wb.close()

    def test_rejects_turnover_workbook_without_turnover_details_sheet(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bulk sales.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            self._create_bulk_sales_workbook(bulk_path, _bulk_rows())
            workbook = openpyxl.Workbook()
            workbook.active.title = "Other"
            workbook.save(turnover_path)

            with self.assertRaisesRegex(ValueError, "Turnover Details"):
                self.module.process_files(
                    bulk_sales_path=bulk_path,
                    turnover_path=turnover_path,
                    output_dir=tmpdir,
                )

    def test_api_processes_bulk_sales_and_turnover_uploads(self) -> None:
        from api.tms_finance_work_sales_api import router

        app = FastAPI()
        app.include_router(router, prefix="/api")
        client = TestClient(app)

        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bulk sales.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            self._create_bulk_sales_workbook(bulk_path, _bulk_rows())
            self._create_turnover_workbook(turnover_path, [_old_target_row()])

            with open(bulk_path, "rb") as bulk_file, open(
                turnover_path,
                "rb",
            ) as turnover_file:
                response = client.post(
                    "/api/tms-finance/work-sales/process",
                    files={
                        "bulk_sales_file": (
                            "bulk sales.xlsx",
                            bulk_file,
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                        "turnover_file": (
                            "turnover.xlsx",
                            turnover_file,
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    },
                )

            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertEqual(payload["source_row_count"], 8)
            self.assertEqual(payload["sales_written_count"], 8)
            self.assertEqual(payload["purchase_written_count"], 8)
            self.assertEqual(payload["cleared_sales_count"], 1)
            self.assertEqual(payload["cleared_purchase_count"], 1)
            self.assertEqual(payload["sales_appended_count"], 8)
            self.assertEqual(payload["purchase_appended_count"], 8)
            self.assertIn("output_file", payload)

            download_response = client.get(
                f"/api/tms-finance/work-sales/download/{payload['output_file']}",
            )
            self.assertEqual(download_response.status_code, 200)

    def test_api_processes_split_turnover_template_uploads(self) -> None:
        from api.tms_finance_work_sales_api import router

        app = FastAPI()
        app.include_router(router, prefix="/api")
        client = TestClient(app)

        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bulk sales.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            self._create_bulk_sales_workbook(bulk_path, _bulk_rows())
            self._create_split_turnover_template(turnover_path)

            with open(bulk_path, "rb") as bulk_file, open(turnover_path, "rb") as turnover_file:
                response = client.post(
                    "/api/tms-finance/work-sales/process",
                    files={
                        "bulk_sales_file": (
                            "bulk sales.xlsx",
                            bulk_file,
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                        "turnover_file": (
                            "turnover.xlsx",
                            turnover_file,
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    },
                )

            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertEqual(payload["source_row_count"], 8)
            self.assertEqual(payload["sales_written_count"], 8)
            self.assertEqual(payload["purchase_written_count"], 8)
            self.assertIn("output_file", payload)

            download_response = client.get(
                f"/api/tms-finance/work-sales/download/{payload['output_file']}",
            )
            self.assertEqual(download_response.status_code, 200)

    def test_api_rejects_invalid_bulk_sales_extension(self) -> None:
        from api.tms_finance_work_sales_api import router

        app = FastAPI()
        app.include_router(router, prefix="/api")
        client = TestClient(app)

        response = client.post(
            "/api/tms-finance/work-sales/process",
            files={
                "bulk_sales_file": ("bulk.txt", b"bad", "text/plain"),
                "turnover_file": ("turnover.xlsx", b"bad", "application/octet-stream"),
            },
        )

        self.assertEqual(response.status_code, 400)

    def test_api_preserves_actionable_workbook_diagnostic_without_internal_path(self) -> None:
        from api.tms_finance_work_sales_api import router

        app = FastAPI()
        app.include_router(router, prefix="/api")
        client = TestClient(app)

        with tempfile.TemporaryDirectory() as tmpdir:
            bulk_path = os.path.join(tmpdir, "bad bulk.xlsx")
            turnover_path = os.path.join(tmpdir, "turnover.xlsx")
            workbook = openpyxl.Workbook()
            ws = workbook.active
            ws.title = "BULK DATA"
            ws.append(["STYLE NUMBER", "SHIP QTY"])
            workbook.save(bulk_path)
            workbook.close()
            self._create_empty_turnover_template(turnover_path)

            with open(bulk_path, "rb") as bulk_file, open(turnover_path, "rb") as turnover_file:
                response = client.post(
                    "/api/tms-finance/work-sales/process",
                    files={
                        "bulk_sales_file": (
                            "bad bulk.xlsx",
                            bulk_file,
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                        "turnover_file": (
                            "turnover.xlsx",
                            turnover_file,
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        ),
                    },
                )

            self.assertEqual(response.status_code, 422)
            detail = response.json()["detail"]
            self.assertIn("bad bulk.xlsx", detail)
            self.assertIn("BULK DATA", detail)
            self.assertIn("SALES INVOICE NUMBER", detail)
            self.assertNotIn(os.path.abspath(tmpdir), response.text)
            self.assertNotIn("tms_finance_work_sales_", response.text)
            self.assertNotIn("bulk_sales_bad bulk.xlsx", detail)

    def test_api_hides_unknown_processing_exception(self) -> None:
        from api import tms_finance_work_sales_api

        app = FastAPI()
        app.include_router(tms_finance_work_sales_api.router, prefix="/api")
        client = TestClient(app)

        with patch.object(
            tms_finance_work_sales_api.logger,
            "exception",
        ) as log_exception, patch.object(
            tms_finance_work_sales_api.tms_finance_work_sales_module,
            "process_files",
            side_effect=ValueError(
                r"内部状态无效 customer=SYNTHETIC_PII; Nested.from_tree() failed "
                r"with token=secret-token at "
                r"D:\private\customers\secret.xlsx"
            ),
        ):
            response = client.post(
                "/api/tms-finance/work-sales/process",
                files={
                    "bulk_sales_file": (
                        "bulk.xlsx",
                        b"not-read-because-module-is-mocked",
                        "application/octet-stream",
                    ),
                    "turnover_file": (
                        "turnover.xlsx",
                        b"not-read-because-module-is-mocked",
                        "application/octet-stream",
                    ),
                },
            )

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json()["detail"], "处理失败，请查看诊断日志或稍后重试")
        self.assertNotIn("secret", response.text.lower())
        self.assertNotIn("SYNTHETIC_PII", response.text)
        self.assertNotIn("Nested", response.text)
        self.assertNotIn("D:\\private", response.text)
        log_exception.assert_called_once_with(
            "TMS finance Work Sales processing failed"
        )


if __name__ == "__main__":
    unittest.main()
