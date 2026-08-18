import os
import sys
import tempfile
from typing import Any, Dict, List
import unittest

import openpyxl
import pandas as pd


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.jane_module import JaneModule


class JaneModuleWorkbookTests(unittest.TestCase):
    def setUp(self):
        self.module = JaneModule()
        self.last_process_logs: List[str] = []

    def _tms_row(
        self,
        working_number: str,
        article_number: str,
        country: str,
        customer_no: str,
        po_number: int,
        po_line: int,
        ordered_quantity: int,
    ) -> Dict[str, Any]:
        return {
            "Working Number": working_number,
            "PO Number": po_number,
            "Market PO Number": po_number,
            "PO Line Item #": po_line,
            "Company Code": "TMS",
            "Article Number": article_number,
            "Article Description": f"{article_number} color",
            "Customer Request Date (CRD)": "2026-07-01",
            "PODD": "2026-07-10",
            "Plant Code": "P1",
            "Customer Size Run": "",
            "Technical Notation": "",
            "Shipment Mode": "Ocean",
            "Gps Customer Number": customer_no,
            "Country/Region": country,
            "Technical Size": "36",
            "Customer Size": "36",
            "Ordered Quantity": ordered_quantity,
            "Factory": "F1",
        }

    def _country_rows(self, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        return [
            {
                "CST NO": row["Gps Customer Number"],
                "DESTINATION": row["Country/Region"],
                "REGION": "EMEA" if row["Country/Region"] in {"SOUTH AFRICA", "USA", "CANADA"} else "APAC",
            }
            for row in rows
        ]

    def _process_rows(
        self,
        rows: List[Dict[str, Any]],
        working_filters: List[str] | None = None,
        country_rows: List[Dict[str, Any]] | None = None,
    ) -> openpyxl.Workbook:
        with tempfile.TemporaryDirectory() as temp_dir:
            tms_path = os.path.join(temp_dir, "Copy of TMS.xlsx")
            country_path = os.path.join(temp_dir, "country.xlsx")
            pd.DataFrame(rows).to_excel(tms_path, sheet_name="Result Set", index=False)
            pd.DataFrame(country_rows or self._country_rows(rows)).to_excel(country_path, index=False)

            result = self.module.process_reports(
                tms_path=tms_path,
                country_path=country_path,
                working_filters=working_filters,
                output_dir=temp_dir,
            )

            self.assertTrue(result["success"], result["message"])
            self.last_process_logs = list(result["logs"])
            return openpyxl.load_workbook(result["output_path"], data_only=False)

    def _summary_working_article_rows(self, wb: openpyxl.Workbook) -> List[tuple[str, str]]:
        summary_rows: List[tuple[str, str]] = []
        current_working = None
        for row in wb["Summary"].iter_rows(min_row=3, max_col=3, values_only=True):
            if row[1]:
                current_working = row[1]
            if current_working and row[2]:
                summary_rows.append((current_working, row[2]))
        return summary_rows

    def _summary_working_order(self, wb: openpyxl.Workbook) -> List[str]:
        return [
            row[0]
            for row in wb["Summary"].iter_rows(min_row=3, min_col=2, max_col=2, values_only=True)
            if row[0] and row[0] != "TOTAL"
        ]

    def _size_sections(self, ws: openpyxl.worksheet.worksheet.Worksheet) -> List[Dict[str, Any]]:
        destination_col = 14
        size_start_col = 15
        sections: List[Dict[str, Any]] = []
        row_idx = 1

        while row_idx <= ws.max_row:
            if ws.cell(row=row_idx, column=destination_col).value != "sourcing size":
                row_idx += 1
                continue

            sizes: List[str] = []
            customer_sizes: List[str] = []
            po_qty_col = None
            col_idx = size_start_col
            while col_idx <= ws.max_column:
                header = ws.cell(row=row_idx, column=col_idx).value
                if header == "PO QTY":
                    po_qty_col = col_idx
                    break
                if header:
                    sizes.append(str(header))
                    customer_sizes.append(str(ws.cell(row=row_idx + 1, column=col_idx).value))
                col_idx += 1

            self.assertIsNotNone(po_qty_col, f"PO QTY column not found for header row {row_idx}")
            each_po_total_col = int(po_qty_col) + 1
            data_start_row = row_idx + 2
            data_end_row = data_start_row - 1
            next_row = ws.max_row + 1
            for candidate_row in range(data_start_row, ws.max_row + 1):
                label = ws.cell(row=candidate_row, column=destination_col).value
                if label in {"Sub. Total ", "sourcing size"}:
                    data_end_row = candidate_row - 1
                    next_row = candidate_row + 1
                    break

            data_rows: List[Dict[str, Any]] = []
            for data_row in range(data_start_row, data_end_row + 1):
                destination = ws.cell(row=data_row, column=destination_col).value
                if not destination:
                    continue
                data_rows.append(
                    {
                        "row": data_row,
                        "po_number": ws.cell(row=data_row, column=1).value,
                        "market_po_number": ws.cell(row=data_row, column=2).value,
                        "po_line": ws.cell(row=data_row, column=3).value,
                        "destination": destination,
                        "each_po_total": ws.cell(row=data_row, column=each_po_total_col).value,
                    }
                )

            sections.append(
                {
                    "header_row": row_idx,
                    "sizes": sizes,
                    "customer_sizes": customer_sizes,
                    "data_rows": data_rows,
                }
            )
            row_idx = next_row

        return sections

    def test_subtotal_po_qty_sums_po_qty_column_rows(self):
        df = pd.DataFrame(
            [
                {
                    "Working Number": "WN-001",
                    "PO Number": 823016,
                    "Market PO Number": 823016,
                    "PO Line Item #": 10,
                    "Company Code": "TMS",
                    "Article Number": "ART-1",
                    "Customer Request Date (CRD)": "2026-07-01",
                    "PODD": "2026-07-10",
                    "Plant Code": "P1",
                    "Customer Size Run": "",
                    "Technical Notation": "",
                    "Shipment Mode": "By Sea",
                    "Gps Customer Number": "848012",
                    "Technical Size": "A28",
                    "Customer Size": "A/XS",
                    "Ordered Quantity": 58,
                },
                {
                    "Working Number": "WN-001",
                    "PO Number": 823016,
                    "Market PO Number": 823016,
                    "PO Line Item #": 20,
                    "Company Code": "TMS",
                    "Article Number": "ART-1",
                    "Customer Request Date (CRD)": "2026-07-01",
                    "PODD": "2026-07-10",
                    "Plant Code": "P1",
                    "Customer Size Run": "",
                    "Technical Notation": "",
                    "Shipment Mode": "By Sea",
                    "Gps Customer Number": "848012",
                    "Technical Size": "A32",
                    "Customer Size": "A/S",
                    "Ordered Quantity": 94,
                },
            ]
        )

        wb = self.module.create_auto_workbook(df, ["WN-001"], {}, [])
        ws = wb["WN-001"]

        subtotal_row = next(
            row_idx
            for row_idx in range(1, ws.max_row + 1)
            if ws.cell(row=row_idx, column=14).value == "Sub. Total "
        )
        po_qty_col = next(
            col_idx
            for col_idx in range(1, ws.max_column + 1)
            if ws.cell(row=1, column=col_idx).value == "PO QTY"
        )
        po_qty_letter = ws.cell(row=1, column=po_qty_col).column_letter

        self.assertEqual(
            ws.cell(row=subtotal_row, column=po_qty_col).value,
            f"=SUM({po_qty_letter}3:{po_qty_letter}{subtotal_row - 1})",
        )

    def test_korea_orders_are_combined_into_dedicated_size_section(self) -> None:
        def sized_row(
            country: str,
            customer_no: str,
            po_line: int,
            technical_size: str,
            customer_size: str,
            quantity: int,
        ) -> Dict[str, Any]:
            row = self._tms_row(
                "WN-001",
                "ART-1",
                country,
                customer_no,
                101 if country == "GERMANY" else 202,
                po_line,
                quantity,
            )
            row["Technical Size"] = technical_size
            row["Customer Size"] = customer_size
            return row

        rows = [
            sized_row("GERMANY", "1001", 10, "42", "XS", 10),
            sized_row("GERMANY", "1001", 20, "46", "S", 20),
            sized_row("GERMANY", "1001", 30, "50", "M", 30),
            sized_row("GERMANY", "1001", 40, "54", "L", 40),
            sized_row("GERMANY", "1001", 50, "58", "XL", 50),
            sized_row("KOREA", "823016", 10, "42", "XS", 7),
            sized_row("KOREA", "823016", 20, "46", "S", 62),
            sized_row("KOREA", "823016", 30, "48", "M", 114),
            sized_row("KOREA", "823016", 40, "50", "L", 136),
            sized_row("KOREA", "823016", 50, "54", "XL", 106),
            sized_row("KOREA", "823016", 60, "56", "2XL", 25),
            sized_row("KOREA", "823016", 70, "58", "3XL", 5),
        ]
        wb = self.module.create_auto_workbook(pd.DataFrame(rows), ["WN-001"], {}, [])
        ws = wb["WN-001"]
        destination_col = 14
        size_start_col = 15

        sections: List[Dict[str, Any]] = []
        row_idx = 1
        while row_idx <= ws.max_row:
            if ws.cell(row=row_idx, column=destination_col).value != "sourcing size":
                row_idx += 1
                continue

            data_start_row = row_idx + 2
            data_end_row = data_start_row - 1
            next_row = row_idx + 1
            for candidate_row in range(data_start_row, ws.max_row + 1):
                label = ws.cell(row=candidate_row, column=destination_col).value
                if label in {"Sub. Total ", "sourcing size"}:
                    data_end_row = candidate_row - 1
                    next_row = candidate_row + 1
                    break

            sizes: List[str] = []
            customer_sizes: List[str] = []
            col_idx = size_start_col
            while col_idx <= ws.max_column:
                header = ws.cell(row=row_idx, column=col_idx).value
                if header == "PO QTY":
                    break
                if header:
                    sizes.append(str(header))
                    customer_sizes.append(str(ws.cell(row=row_idx + 1, column=col_idx).value))
                col_idx += 1

            destinations = [
                str(ws.cell(row=data_row, column=destination_col).value)
                for data_row in range(data_start_row, data_end_row + 1)
                if ws.cell(row=data_row, column=destination_col).value
            ]
            sections.append(
                {
                    "sizes": sizes,
                    "customer_sizes": customer_sizes,
                    "destinations": destinations,
                }
            )
            row_idx = next_row

        korea_sections = [
            section for section in sections
            if "KOREA" in section["destinations"]
        ]
        non_korea_sections = [
            section for section in sections
            if "KOREA" not in section["destinations"]
        ]

        self.assertEqual(1, len(korea_sections), sections)
        self.assertEqual({"KOREA"}, set(korea_sections[0]["destinations"]))
        self.assertEqual(
            ["42", "46", "48", "50", "54", "56", "58"],
            korea_sections[0]["sizes"],
        )
        self.assertEqual(
            ["XS", "S", "M", "L", "XL", "2XL", "3XL"],
            korea_sections[0]["customer_sizes"],
        )
        self.assertTrue(any("GERMANY" in section["destinations"] for section in non_korea_sections))
        self.assertFalse(any("KOREA" in section["destinations"] for section in non_korea_sections))

    def test_inch_customer_sizes_with_and_without_quote_split_sections(self) -> None:
        size_pairs = [
            ("40", "28", '28"'),
            ("42", "30", '30"'),
            ("46", "32", '32"'),
            ("50", "34", '34"'),
            ("54", "36", '36"'),
            ("58", "38", '38"'),
            ("62", "40", '40"'),
        ]
        plain_rows: List[Dict[str, Any]] = []
        quoted_rows: List[Dict[str, Any]] = []
        for index, (technical_size, plain_customer_size, quoted_customer_size) in enumerate(size_pairs, 1):
            plain_row = self._tms_row(
                "WN-001",
                "ART-1",
                "BRAZIL",
                "672027",
                101,
                index * 10,
                index,
            )
            plain_row["Technical Size"] = technical_size
            plain_row["Customer Size"] = plain_customer_size
            plain_rows.append(plain_row)

            quoted_row = self._tms_row(
                "WN-001",
                "ART-1",
                "GERMANY",
                "516333",
                202,
                index * 10,
                index + 20,
            )
            quoted_row["Technical Size"] = technical_size
            quoted_row["Customer Size"] = quoted_customer_size
            quoted_rows.append(quoted_row)

        rows = quoted_rows[:-1] + plain_rows + quoted_rows[-1:]

        wb = self.module.create_auto_workbook(pd.DataFrame(rows), ["WN-001"], {}, [])
        ws = wb["WN-001"]
        destination_col = 14
        size_start_col = 15
        section_rows = [
            row_idx
            for row_idx in range(1, ws.max_row + 1)
            if ws.cell(row=row_idx, column=destination_col).value == "sourcing size"
        ]

        sections: List[Dict[str, Any]] = []
        for header_row in section_rows:
            sizes: List[str] = []
            customer_sizes: List[str] = []
            col_idx = size_start_col
            while col_idx <= ws.max_column:
                header = ws.cell(row=header_row, column=col_idx).value
                if header == "PO QTY":
                    break
                if header:
                    sizes.append(str(header))
                    customer_sizes.append(str(ws.cell(row=header_row + 1, column=col_idx).value))
                col_idx += 1

            data_start_row = header_row + 2
            data_end_row = data_start_row - 1
            for candidate_row in range(data_start_row, ws.max_row + 1):
                label = ws.cell(row=candidate_row, column=destination_col).value
                if label in {"Sub. Total ", "sourcing size"}:
                    data_end_row = candidate_row - 1
                    break

            destinations = [
                str(ws.cell(row=data_row, column=destination_col).value)
                for data_row in range(data_start_row, data_end_row + 1)
                if ws.cell(row=data_row, column=destination_col).value
            ]
            column_totals = [
                sum(
                    ws.cell(row=data_row, column=size_start_col + offset).value or 0
                    for data_row in range(data_start_row, data_end_row + 1)
                )
                for offset in range(len(sizes))
            ]
            sections.append(
                {
                    "sizes": sizes,
                    "customer_sizes": customer_sizes,
                    "destinations": destinations,
                    "column_totals": column_totals,
                }
            )

        self.assertEqual(2, len(sections), sections)
        sections_by_customer_size = {
            tuple(section["customer_sizes"]): section
            for section in sections
        }
        plain_section = sections_by_customer_size[("28", "30", "32", "34", "36", "38", "40")]
        quoted_section = sections_by_customer_size[('28"', '30"', '32"', '34"', '36"', '38"', '40"')]

        expected_sizes = ["40", "42", "46", "50", "54", "58", "62"]
        self.assertEqual(expected_sizes, plain_section["sizes"])
        self.assertEqual(expected_sizes, quoted_section["sizes"])
        self.assertEqual({"BRAZIL"}, set(plain_section["destinations"]))
        self.assertEqual({"GERMANY"}, set(quoted_section["destinations"]))
        self.assertEqual([1, 2, 3, 4, 5, 6, 7], plain_section["column_totals"])
        self.assertEqual([21, 22, 23, 24, 25, 26, 27], quoted_section["column_totals"])

    def test_dotted_numeric_sizes_stay_distinct_and_share_one_section(self) -> None:
        size_pairs = [
            ("38", "38.", "2XS"),
            ("42", "42.", "XS"),
            ("46", "46.", "S"),
            ("50", "50.", "M"),
            ("54", "54.", "L"),
            ("58", "58.", "XL"),
            ("62", "62.", "2XL"),
        ]
        rows: List[Dict[str, Any]] = []
        for index, (plain_size, dotted_size, customer_size) in enumerate(size_pairs, 1):
            plain_row = self._tms_row(
                "SS27H20",
                "LE7952",
                "GERMANY",
                "400130",
                101,
                index * 10,
                index,
            )
            plain_row["Technical Size"] = plain_size
            plain_row["Customer Size"] = customer_size
            rows.append(plain_row)

            dotted_row = self._tms_row(
                "SS27H20",
                "LE7952",
                "GERMANY",
                "400130",
                202,
                index * 10,
                index + 20,
            )
            dotted_row["Technical Size"] = dotted_size
            dotted_row["Customer Size"] = customer_size
            rows.append(dotted_row)

        wb = self.module.create_auto_workbook(pd.DataFrame(rows), ["SS27H20"], {}, [])
        ws = wb["SS27H20"]
        destination_col = 14
        size_start_col = 15
        sections: List[Dict[str, List[str]]] = []
        for header_row in range(1, ws.max_row + 1):
            if ws.cell(row=header_row, column=destination_col).value != "sourcing size":
                continue

            sizes: List[str] = []
            customer_sizes: List[str] = []
            col_idx = size_start_col
            while col_idx <= ws.max_column:
                header = ws.cell(row=header_row, column=col_idx).value
                if header == "PO QTY":
                    break
                if header:
                    sizes.append(str(header))
                    customer_sizes.append(str(ws.cell(row=header_row + 1, column=col_idx).value))
                col_idx += 1
            sections.append({"sizes": sizes, "customer_sizes": customer_sizes})

        self.assertEqual(2, len(sections), sections)
        sections_by_sizes = {
            tuple(section["sizes"]): section
            for section in sections
        }
        expected_customer_sizes = ["2XS", "XS", "S", "M", "L", "XL", "2XL"]
        self.assertEqual(
            expected_customer_sizes,
            sections_by_sizes[("38", "42", "46", "50", "54", "58", "62")]["customer_sizes"],
        )
        self.assertEqual(
            expected_customer_sizes,
            sections_by_sizes[("38.", "42.", "46.", "50.", "54.", "58.", "62.")]["customer_sizes"],
        )

    def test_numeric_tall_sizes_share_one_section_and_sort_by_number(self) -> None:
        rows: List[Dict[str, Any]] = []
        for line, technical_size, customer_size, quantity in [
            (10, "70T", "4XLT", 4),
            (20, "62T", "2XLT", 2),
            (30, "66T", "3XLT", 3),
        ]:
            row = self._tms_row(
                "WN-001",
                "ART-1",
                "SPAIN",
                "516205",
                101,
                line,
                quantity,
            )
            row["Technical Size"] = technical_size
            row["Customer Size"] = customer_size
            rows.append(row)

        wb = self.module.create_auto_workbook(pd.DataFrame(rows), ["WN-001"], {}, [])
        sections = self._size_sections(wb["WN-001"])

        self.assertEqual(1, len(sections), sections)
        self.assertEqual(["62T", "66T", "70T"], sections[0]["sizes"])
        self.assertEqual(["2XLT", "3XLT", "4XLT"], sections[0]["customer_sizes"])

    def test_same_po_numeric_standard_and_tall_sizes_share_one_section(self) -> None:
        rows: List[Dict[str, Any]] = []
        size_pairs = [
            (10, "42", "XS", 21),
            (20, "46", "S", 43),
            (30, "50", "M", 65),
            (40, "54", "L", 47),
            (50, "58", "XL", 23),
            (60, "62T", "2XLT", 2),
            (70, "66T", "3XLT", 4),
            (80, "70T", "4XLT", 4),
        ]
        for line, technical_size, customer_size, quantity in size_pairs:
            row = self._tms_row(
                "WN-001",
                "ART-1",
                "SPAIN",
                "516205",
                101,
                line,
                quantity,
            )
            row["Market PO Number"] = 202
            row["Customer Size Run"] = "2X"
            row["Technical Size"] = technical_size
            row["Customer Size"] = customer_size
            rows.append(row)

        wb = self.module.create_auto_workbook(pd.DataFrame(rows), ["WN-001"], {}, [])
        sections = self._size_sections(wb["WN-001"])

        self.assertEqual(1, len(sections), sections)
        self.assertEqual(
            ["42", "46", "50", "54", "58", "62T", "66T", "70T"],
            sections[0]["sizes"],
        )
        self.assertEqual(
            ["XS", "S", "M", "L", "XL", "2XLT", "3XLT", "4XLT"],
            sections[0]["customer_sizes"],
        )
        self.assertEqual("0000000101", sections[0]["data_rows"][0]["po_number"])
        self.assertEqual("0000000202", sections[0]["data_rows"][0]["market_po_number"])

    def test_different_po_numeric_standard_and_tall_sizes_stay_separate_sections(self) -> None:
        rows: List[Dict[str, Any]] = []
        for line, technical_size, customer_size, quantity in [
            (10, "42", "XS", 21),
            (20, "46", "S", 43),
        ]:
            row = self._tms_row(
                "WN-001",
                "ART-1",
                "SPAIN",
                "516205",
                101,
                line,
                quantity,
            )
            row["Market PO Number"] = 202
            row["Customer Size Run"] = "2X"
            row["Technical Size"] = technical_size
            row["Customer Size"] = customer_size
            rows.append(row)

        for line, technical_size, customer_size, quantity in [
            (10, "50", "M", 65),
            (20, "54", "L", 47),
        ]:
            row = self._tms_row(
                "WN-001",
                "ART-1",
                "SPAIN",
                "516205",
                505,
                line,
                quantity,
            )
            row["Market PO Number"] = 606
            row["Customer Size Run"] = "2X"
            row["Technical Size"] = technical_size
            row["Customer Size"] = customer_size
            rows.append(row)

        for line, technical_size, customer_size, quantity in [
            (60, "62T", "2XLT", 2),
            (70, "66T", "3XLT", 4),
        ]:
            row = self._tms_row(
                "WN-001",
                "ART-1",
                "SPAIN",
                "516205",
                303,
                line,
                quantity,
            )
            row["Market PO Number"] = 404
            row["Customer Size Run"] = "2X"
            row["Technical Size"] = technical_size
            row["Customer Size"] = customer_size
            rows.append(row)

        wb = self.module.create_auto_workbook(pd.DataFrame(rows), ["WN-001"], {}, [])
        sections = self._size_sections(wb["WN-001"])

        self.assertEqual(2, len(sections), sections)
        self.assertEqual(["42", "46", "50", "54"], sections[0]["sizes"])
        self.assertEqual(["62T", "66T"], sections[1]["sizes"])

    def test_japan_standard_and_tall_customer_sizes_share_one_section(self) -> None:
        rows: List[Dict[str, Any]] = []
        size_pairs = [
            ("A38", "J/XS"),
            ("A40", "J/S"),
            ("A44", "J/M"),
            ("A46", "J/L"),
            ("A50", "J/XL"),
            ("A54", "J/2XL"),
            ("A58", "J/3XL"),
            ("A62", "J/4XL"),
            ("A66", "J/5XL"),
            ("A46T", "J/LT"),
            ("A50T", "J/XLT"),
            ("A54T", "J/2XLT"),
            ("A58T", "J/3XLT"),
            ("A62T", "J/4XLT"),
        ]
        for index, (technical_size, customer_size) in enumerate(size_pairs, 1):
            row = self._tms_row(
                "WN-001",
                "ART-1",
                "JAPAN",
                "804028",
                101,
                index * 10,
                index,
            )
            row["Technical Size"] = technical_size
            row["Customer Size"] = customer_size
            rows.append(row)

        wb = self.module.create_auto_workbook(pd.DataFrame(rows), ["WN-001"], {}, [])
        sections = self._size_sections(wb["WN-001"])

        self.assertEqual(1, len(sections), sections)
        self.assertEqual(
            [
                "A38",
                "A40",
                "A44",
                "A46",
                "A46T",
                "A50",
                "A50T",
                "A54",
                "A54T",
                "A58",
                "A58T",
                "A62",
                "A62T",
                "A66",
            ],
            sections[0]["sizes"],
        )
        self.assertEqual(
            [
                "J/XS",
                "J/S",
                "J/M",
                "J/L",
                "J/LT",
                "J/XL",
                "J/XLT",
                "J/2XL",
                "J/2XLT",
                "J/3XL",
                "J/3XLT",
                "J/4XL",
                "J/4XLT",
                "J/5XL",
            ],
            sections[0]["customer_sizes"],
        )
        self.assertEqual({"JAPAN"}, {row["destination"] for row in sections[0]["data_rows"]})
        self.assertEqual("0000000101", sections[0]["data_rows"][0]["po_number"])
        self.assertEqual("0000000101", sections[0]["data_rows"][0]["market_po_number"])

    def test_po_number_reappears_per_size_section_without_duplicate_po_total(self) -> None:
        standard_row = self._tms_row("WN-001", "ART-1", "GERMANY", "516333", 101, 10, 10)
        standard_row["Technical Size"] = "42"
        standard_row["Customer Size"] = "XS"
        asian_row = self._tms_row("WN-001", "ART-1", "GERMANY", "516333", 101, 20, 20)
        asian_row["Technical Size"] = "A38"
        asian_row["Customer Size"] = "A/XS"

        wb = self.module.create_auto_workbook(pd.DataFrame([standard_row, asian_row]), ["WN-001"], {}, [])
        sections = self._size_sections(wb["WN-001"])

        self.assertEqual(2, len(sections), sections)
        self.assertEqual(
            ["0000000101", "0000000101"],
            [section["data_rows"][0]["po_number"] for section in sections],
        )
        self.assertEqual(
            ["0000000101", "0000000101"],
            [section["data_rows"][0]["market_po_number"] for section in sections],
        )
        each_po_total_values = [
            row["each_po_total"]
            for section in sections
            for row in section["data_rows"]
            if row["each_po_total"]
        ]
        self.assertEqual(1, len(each_po_total_values), each_po_total_values)
        self.assertTrue(str(each_po_total_values[0]).startswith("=SUMIFS("))

    def test_south_africa_is_merged_into_europe_category(self) -> None:
        rows = [
            self._tms_row("WN-001", "ART-1", "SOUTH AFRICA", "1001", 101, 10, 400),
        ]

        wb = self._process_rows(rows)
        ws = wb["WN-001"]
        category_helper_col = next(
            col_idx
            for col_idx in range(1, ws.max_column + 1)
            if ws.cell(row=1, column=col_idx).value == "_Jane_CATEGORY"
        )
        category_labels = [
            ws.cell(row=row_idx, column=6).value
            for row_idx in range(1, ws.max_row + 1)
        ]
        data_categories = [
            ws.cell(row=row_idx, column=category_helper_col).value
            for row_idx in range(2, ws.max_row + 1)
            if ws.cell(row=row_idx, column=category_helper_col).value
        ]

        self.assertIn("欧美单", category_labels)
        self.assertNotIn("南非单", category_labels)
        self.assertEqual(["欧美单"], data_categories)

    def test_legacy_south_africa_category_is_merged_into_europe_category(self) -> None:
        rows = [
            self._tms_row("WN-001", "ART-1", "", "1001", 101, 10, 400),
        ]
        country_rows = [
            {
                "CST NO": "1001",
                "DESTINATION": "",
                "REGION": "",
                "CATEGORY": "南非单",
            }
        ]

        wb = self._process_rows(rows, country_rows=country_rows)
        ws = wb["WN-001"]
        category_helper_col = next(
            col_idx
            for col_idx in range(1, ws.max_column + 1)
            if ws.cell(row=1, column=col_idx).value == "_Jane_CATEGORY"
        )
        data_categories = [
            ws.cell(row=row_idx, column=category_helper_col).value
            for row_idx in range(2, ws.max_row + 1)
            if ws.cell(row=row_idx, column=category_helper_col).value
        ]

        self.assertEqual(["欧美单"], data_categories)

    def test_process_reports_sorts_by_click_sort_priority(self) -> None:
        rows = [
            self._tms_row("WN-2", "ART-2", "CANADA", "1002", 206, 10, 60),
            self._tms_row("WN-1", "ART-2", "BRAZIL", "1002", 104, 10, 40),
            self._tms_row("WN-1", "ART-2", "GERMANY", "1002", 103, 10, 30),
            self._tms_row("WN-1", "ART-1", "GERMANY", "1001", 102, 10, 20),
            self._tms_row("WN-1", "ART-1", "GERMANY", "1001", 101, 10, 10),
            self._tms_row("WN-10", "ART-0", "USA", "9999", 305, 10, 50),
        ]

        sorted_rows = self.module.sort_tms_rows_for_generation(pd.DataFrame(rows))
        self.assertEqual(
            [104, 101, 102, 103, 206, 305],
            list(sorted_rows["PO Number"]),
        )

        wb = self._process_rows(rows)

        self.assertEqual(
            [
                "Summary",
                "WN-1",
                "WN-2",
                "WN-10",
                "PO_Text_Compare",
                "Details_Compare",
            ],
            wb.sheetnames,
        )
        self.assertEqual(
            [
                ("WN-1", "ART-1"),
                ("WN-1", "ART-2"),
                ("WN-2", "ART-2"),
                ("WN-10", "ART-0"),
            ],
            self._summary_working_article_rows(wb),
        )

    def test_detail_sort_uses_country_file_destination_when_tms_country_is_blank(self) -> None:
        rows = [
            self._tms_row("WN-001", "ART-1", "", "1002", 102, 10, 20),
            self._tms_row("WN-001", "ART-1", "", "1001", 101, 10, 10),
        ]
        country_lookup = {
            "001002": {"destination": "ITALY"},
            "001001": {"destination": "GERMANY"},
        }

        sorted_rows = self.module.sort_tms_rows_for_generation(pd.DataFrame(rows), country_lookup)

        self.assertEqual([101, 102], list(sorted_rows["PO Number"]))

    def test_summary_sorts_articles_within_same_working_number(self) -> None:
        rows = [
            self._tms_row("WN-001", "LJ7420", "UNITED STATES", "600000", 202, 10, 20),
            self._tms_row("WN-001", "LJ7421", "COLOMBIA", "659018", 101, 10, 10),
        ]

        wb = self._process_rows(rows)

        self.assertEqual(
            [("WN-001", "LJ7420"), ("WN-001", "LJ7421")],
            self._summary_working_article_rows(wb),
        )

    def test_working_sheet_detail_rows_sort_within_size_section(self) -> None:
        rows = [
            self._tms_row("WN-001", "LK0680", "CHINA", "825066", 300, 20, 20),
            self._tms_row("WN-001", "LK0680", "INDONESIA", "800005", 100, 10, 10),
            self._tms_row("WN-001", "LK0682", "CHINA", "806020", 200, 10, 30),
            self._tms_row("WN-001", "LK0680", "CHINA", "806020", 180, 30, 40),
            self._tms_row("WN-001", "LK0680", "CHINA", "806020", 180, 10, 50),
            self._tms_row("WN-001", "LK0682", "CHINA", "825066", 301, 10, 60),
            self._tms_row("WN-001", "LK0682", "INDONESIA", "800005", 101, 10, 70),
        ]

        wb = self.module.create_auto_workbook(pd.DataFrame(rows), ["WN-001"], {}, [])
        ws = wb["WN-001"]
        destination_col = 14
        data_rows: List[tuple[str, str, str, Any, Any]] = []
        for row_idx in range(3, ws.max_row + 1):
            destination = ws.cell(row=row_idx, column=destination_col).value
            if destination == "Sub. Total ":
                break
            if not destination:
                continue
            data_rows.append(
                (
                    str(destination),
                    str(ws.cell(row=row_idx, column=13).value),
                    str(ws.cell(row=row_idx, column=6).value),
                    ws.cell(row=row_idx, column=1).value,
                    ws.cell(row=row_idx, column=3).value,
                )
            )

        self.assertEqual(
            [
                ("CHINA", "806020", "LK0680", "0000000180", 10),
                ("CHINA", "806020", "LK0680", None, 30),
                ("CHINA", "806020", "LK0682", "0000000200", 10),
                ("CHINA", "825066", "LK0680", "0000000300", 20),
                ("CHINA", "825066", "LK0682", "0000000301", 10),
                ("INDONESIA", "800005", "LK0680", "0000000100", 10),
                ("INDONESIA", "800005", "LK0682", "0000000101", 10),
            ],
            data_rows,
        )

    def test_summary_working_order_uses_natural_ascending_working_number(self) -> None:
        rows = [
            self._tms_row("RC2702OW006", "LK0670", "GERMANY", "1001", 1006, 10, 240),
            self._tms_row("RC2702OW005", "LK0670", "GERMANY", "1001", 1005, 10, 170),
            self._tms_row("RC2702OW001", "LK0670", "GERMANY", "1001", 1001, 10, 600),
            self._tms_row("RC2702OW000", "LK0670", "GERMANY", "1001", 1000, 10, 754),
        ]

        wb = self._process_rows(rows)

        self.assertEqual(
            ["RC2702OW000", "RC2702OW001", "RC2702OW005", "RC2702OW006"],
            self._summary_working_order(wb),
        )
        self.assertEqual(
            [
                "Summary",
                "RC2702OW000",
                "RC2702OW001",
                "RC2702OW005",
                "RC2702OW006",
                "PO_Text_Compare",
                "Details_Compare",
            ],
            wb.sheetnames,
        )

    def test_summary_working_order_places_suffix_after_base_working_number(self) -> None:
        rows = [
            self._tms_row("RC2701OW001", "LI8292", "GERMANY", "1001", 1001, 10, 100),
            self._tms_row("RC2701OW000A", "LI8290", "GERMANY", "1001", 1002, 10, 100),
            self._tms_row("RC2701OW000", "LI8286", "GERMANY", "1001", 1003, 10, 100),
        ]

        wb = self._process_rows(rows)

        self.assertEqual(
            ["RC2701OW000", "RC2701OW000A", "RC2701OW001"],
            self._summary_working_order(wb),
        )

    def test_working_filter_sorts_filtered_rows_by_click_sort_priority(self) -> None:
        rows = [
            self._tms_row("WN-1", "ART-1", "BRAZIL", "1002", 103, 10, 30),
            self._tms_row("WN-10", "ART-1", "GERMANY", "1001", 102, 10, 20),
            self._tms_row("WN-2", "ART-1", "GERMANY", "1001", 101, 10, 10),
        ]

        wb = self._process_rows(rows, working_filters=["WN-1", "WN-10", "WN-2"])

        self.assertEqual(
            [
                "Summary",
                "WN-1",
                "WN-2",
                "WN-10",
                "PO_Text_Compare",
                "Details_Compare",
            ],
            wb.sheetnames,
        )

    def test_process_adds_po_and_field_comparison_sheets(self) -> None:
        rows = [
            self._tms_row(
                "WN-1",
                "ART-1",
                "GERMANY",
                "1001",
                1001,
                10,
                2,
            ),
            self._tms_row(
                "WN-1",
                "ART-1",
                "GERMANY",
                "1001",
                1001,
                20,
                3,
            ),
        ]

        wb = self._process_rows(rows)

        self.assertIn("PO_Text_Compare", wb.sheetnames)
        self.assertIn("Details_Compare", wb.sheetnames)
        po_rows = list(
            wb["PO_Text_Compare"].iter_rows(
                min_row=2,
                values_only=True,
            )
        )
        self.assertEqual(1, len(po_rows))
        self.assertEqual((True, True, "OK"), po_rows[0][1:4])

        details = wb["Details_Compare"]
        headers = [cell.value for cell in details[1]]
        self.assertIn("Source - Shipment Mode", headers)
        self.assertIn("Generated - Shipment Mode", headers)
        self.assertIn("Source - 36", headers)
        self.assertIn("Generated - 36", headers)
        self.assertIn("Source - PO QTY", headers)
        self.assertIn("Generated - EACH PO TOTAL QTY", headers)
        status_col = headers.index("Status") + 1
        self.assertEqual(
            ["OK", "OK"],
            [
                details.cell(row_index, status_col).value
                for row_index in (2, 3)
            ],
        )

    def test_comparison_uses_generated_order_for_each_po_total_across_sections(
        self,
    ) -> None:
        asian_size_row = self._tms_row(
            "WN-1",
            "ART-1",
            "GERMANY",
            "1001",
            1001,
            10,
            2,
        )
        asian_size_row["Technical Size"] = "A38"
        asian_size_row["Customer Size"] = "A/XS"
        numeric_size_row = self._tms_row(
            "WN-1",
            "ART-1",
            "GERMANY",
            "1001",
            1001,
            20,
            3,
        )

        workbook = self._process_rows(
            [asian_size_row, numeric_size_row]
        )

        details = workbook["Details_Compare"]
        headers = [cell.value for cell in details[1]]
        status_col = headers.index("Status") + 1
        self.assertEqual(
            ["OK", "OK"],
            [
                details.cell(row_index, status_col).value
                for row_index in (2, 3)
            ],
        )

    def test_comparison_uses_safe_sheet_name_and_reserves_diagnostic_names(
        self,
    ) -> None:
        rows = [
            self._tms_row(
                "WN/1",
                "ART-1",
                "GERMANY",
                "1001",
                1001,
                10,
                2,
            ),
            self._tms_row(
                "po_text_compare",
                "ART-2",
                "GERMANY",
                "1001",
                1002,
                10,
                3,
            ),
        ]

        workbook = self._process_rows(rows)

        self.assertIn("WN-1", workbook.sheetnames)
        self.assertIn("po_text_compare_1", workbook.sheetnames)
        self.assertEqual(
            "sourcing size",
            workbook["po_text_compare_1"]["N1"].value,
        )
        self.assertEqual(
            "PO Number",
            workbook["PO_Text_Compare"]["A1"].value,
        )
        details = workbook["Details_Compare"]
        headers = [cell.value for cell in details[1]]
        status_col = headers.index("Status") + 1
        self.assertEqual(
            {"OK"},
            {
                details.cell(row_index, status_col).value
                for row_index in range(2, details.max_row + 1)
            },
        )
        self.assertEqual(
            {"WN-1", "po_text_compare_1"},
            {
                details.cell(row_index, 1).value
                for row_index in range(2, details.max_row + 1)
            },
        )
        summary = workbook["Summary"]
        renamed_summary_row = next(
            row_index
            for row_index in range(3, summary.max_row + 1)
            if summary.cell(row_index, 2).value == "po_text_compare"
        )
        summary_formula = summary.cell(renamed_summary_row, 6).value
        self.assertIsInstance(summary_formula, str)
        self.assertIn(
            "'po_text_compare_1'!",
            summary_formula,
        )
        self.assertFalse(
            any(
                "统计区跳过" in log
                for log in self.last_process_logs
            )
        )


if __name__ == "__main__":
    unittest.main()
