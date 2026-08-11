import os
import sys
import tempfile
import unittest
from datetime import date

from openpyxl import Workbook, load_workbook


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.eric_module import EricModule, YTIC_DESTINATION_HEADERS, YTIC_SP_HEADERS


class EricModuleYticSourceTests(unittest.TestCase):
    def setUp(self):
        self.module = EricModule()

    def test_autofit_columns_ignores_formula_source_text(self):
        wb = Workbook()
        ws = wb.active
        ws.append(["DATE MARGIN", "DESCRIPTION"])
        ws.append(["=IF(OR(G2=\"\",H2=\"\"),\"\",G2-H2)", "ordinary value controls width"])

        self.module.autofit_columns(ws, min_width=8, max_width=42)

        self.assertEqual(ws.column_dimensions["A"].width, 13)
        self.assertEqual(ws.column_dimensions["B"].width, 31)

    def test_extract_sp_rows_uses_actual_confirmation_sections(self):
        rows = [
            ["*CUSTOMER  PO NUMBER"],
            ["0902792931", "Adidas Originals", "May - Oct", "2026", "CO-BA15", 106],
            [],
            ["", "PO Line Items"],
            [],
            [
                "",
                "",
                "*STYLE NUMBER",
                "PO LINE NUMBER",
                "CUSTOMER SEASON",
                "CUSTOMER SEASON YEAR",
                "PARENT STYLE",
                "TMS OFFICE",
                "PRODCUTION DIVISION",
                "DISTRIBUTOR DIVISION",
                "*CUSTOMER  DELIVERY  DATE",
                "*SHIP MODE",
                "*DESTINATION",
                "PO QTY",
                "SIZE RANGE",
                "UOM",
                "SALES CONFIRMATION NUMBER",
                "SC STATUS",
                "PURCHASE CONFIRMATION NUMBER",
                "PC STATUS",
            ],
            [
                "",
                "",
                "RC2606OW000",
                1,
                "FW26",
                "2026",
                "",
                "TM4",
                "",
                "ISC",
                46218,
                "By Sea",
                "United Arab Emirates",
                106,
                "2T,3T,4T,5T,2XS,XS,S,M,L,XL",
                "PIECES",
            ],
            [],
            ["", "", "", "PO Sub Details"],
            [],
            ["", "", "", "", "COLOR", "SIZE", "QTY", "PC NO", "ADJ QTY"],
            ["", "", "", "", "LI2854", "XS", 32, 1],
            [],
            ["", "", "", "Sales Confirmation"],
            [],
            [
                "",
                "",
                "",
                "",
                "CUSTOMER",
                "*SELLER/SUPPLIER",
                "*BILL TO",
                "*CONSIGNEE",
                "MAX ALLOW SHIP (%)",
                "MAX ALLOW SHORT SHIP (%)",
                "REQUIRED DELIVERY DATE",
                "SHIP MODE",
                "QUOTA CTRY",
                "SALES CONFIRMATION NUMBER",
                "PO QTY",
                "FOB",
            ],
            [
                "",
                "",
                "",
                "",
                "Adidas Originals",
                "TMS Fashion (H.K.) Ltd.",
                "Adidas International Trading AG",
                "Adidas Emerging Markets FZE",
                0,
                0,
                46218,
                "By Sea",
                "United Arab Emirates",
                "",
                106,
                16.5,
            ],
            [],
            ["", "", "", "Purchase Confirmation"],
            [],
            [
                "",
                "",
                "",
                "",
                "PC NUMBER",
                "FACTORY",
                "*BILL TO",
                "*CONSIGNEE",
                "SHIP TO",
                "MAX ALLOW SHIP (%)",
                "REQUIRED DELIVERY DATE",
                "SHIP MODE",
                "CTRY ORIGIN",
            ],
            [
                "",
                "",
                "",
                "",
                1,
                "Yuen Thai Industrial Company Ltd.",
                "TMS Fashion (H.K.) Ltd.",
                "Adidas Emerging Markets FZE",
                "Retail Logistics LLC, Dubai, UAE",
                0,
                46208,
                "By Sea",
                "United Arab Emirates",
            ],
        ]

        rows_out = self.module.extract_sp_rows_from_source(rows)

        self.assertEqual(
            rows_out,
            [
                [
                    "0902792931",
                    "RC2606OW000",
                    "FW26",
                    "2026",
                    "",
                    "TM4",
                    "",
                    "ISC",
                    46218,
                    "",
                    "By Sea",
                    "United Arab Emirates",
                    106,
                    "2T,3T,4T,5T,2XS,XS,S,M,L,XL",
                    "PIECES",
                ],
                [
                    "",
                    "",
                    "Adidas Originals",
                    "TMS Fashion (H.K.) Ltd.",
                    "Adidas International Trading AG",
                    "Adidas Emerging Markets FZE",
                    0,
                    0,
                    46218,
                    10,
                    "By Sea",
                    "United Arab Emirates",
                    "",
                    "",
                    "",
                ],
                [
                    "",
                    "",
                    1,
                    "Yuen Thai Industrial Company Ltd.",
                    "TMS Fashion (H.K.) Ltd.",
                    "Adidas Emerging Markets FZE",
                    "Retail Logistics LLC, Dubai, UAE",
                    0,
                    46208,
                    "",
                    "By Sea",
                    "United Arab Emirates",
                    "",
                    "",
                    "",
                ],
            ],
        )

    def test_build_size_check_rows_prefers_ytic_order(self):
        final_map = {
            ("0902773420", "KV1165", "2XS"): 25,
            ("0902792931", "LI2854", "XS"): 32,
            ("0902775685", "KV1165", "XS"): 51,
        }
        ytic_map = {
            ("0902792931", "LI2854", "XS"): 32,
            ("0902775685", "KV1165", "XS"): 51,
            ("0902773420", "KV1165", "2XS"): 25,
        }
        ytic_order = [
            ("0902792931", "LI2854", "XS"),
            ("0902775685", "KV1165", "XS"),
            ("0902773420", "KV1165", "2XS"),
        ]

        rows = self.module.build_size_check_rows(final_map, ytic_map, ytic_order)

        self.assertEqual([row[:3] for row in rows], [list(key) for key in ytic_order])

    def test_build_size_check_rows_uses_check_scope_when_order_is_provided(self):
        final_map = {
            ("0902791698", "KY5192", "A/XS"): 238,
            ("0902788658", "KY5192", "A/XS"): 160,
            ("0902830623", "KY5193", "A/2XS"): 57,
        }
        ytic_map = {
            ("0902810812", "KY5192", "A/XS"): 224,
            ("0902791698", "KY5192", "A/XS"): 238,
            ("0902788658", "KY5192", "A/XS"): 160,
        }
        check_order = [
            ("0902810812", "KY5192", "A/XS"),
            ("0902791698", "KY5192", "A/XS"),
            ("0902788658", "KY5192", "A/XS"),
        ]

        rows = self.module.build_size_check_rows(final_map, ytic_map, check_order)

        self.assertEqual([row[:3] for row in rows], [list(key) for key in check_order])

    def test_normalize_ship_mode_matches_ytic_destination_rules(self):
        self.assertEqual(self.module.normalize_ship_mode("By Sea"), "Ocean")
        self.assertEqual(self.module.normalize_ship_mode("By Courier"), "Air Express")
        self.assertEqual(self.module.normalize_ship_mode("By Courier", "Germany"), "Ocean")

    def test_build_final_shipment_mode_index_uses_po_and_style(self):
        final_data = {
            "records": [
                {
                    "PO Number1": 902885740,
                    "Working Number": " rc2701ow008a ",
                    "Shipment Mode": " SPEED TRUCK ",
                },
                {
                    "PO Number1": "0902885740",
                    "Working Number": "RC2701OW008A",
                    "Shipment Mode": "speed truck",
                },
                {
                    "PO Number1": "0902885740",
                    "Working Number": "RC2701OW009A",
                    "Shipment Mode": "Ocean",
                },
            ]
        }

        index = self.module.build_final_shipment_mode_index(final_data)

        speed_truck = index[("0902885740", "RC2701OW008A")]
        self.assertEqual(speed_truck.status, "resolved")
        self.assertEqual(speed_truck.value, "SPEED TRUCK")
        self.assertEqual(speed_truck.diagnostic, "")
        self.assertEqual(
            index[("0902885740", "RC2701OW009A")].value,
            "Ocean",
        )

    def test_build_final_shipment_mode_index_reports_missing_and_conflict(self):
        final_data = {
            "records": [
                {
                    "PO Number1": "0902885741",
                    "Working Number": "RC2701OW008A",
                    "Shipment Mode": None,
                },
                {
                    "PO Number1": "0902885742",
                    "Working Number": "RC2701OW008A",
                    "Shipment Mode": "SPEED TRUCK",
                },
                {
                    "PO Number1": "0902885742",
                    "Working Number": "RC2701OW008A",
                    "Shipment Mode": "Ocean",
                },
            ]
        }

        index = self.module.build_final_shipment_mode_index(final_data)

        missing = index[("0902885741", "RC2701OW008A")]
        self.assertEqual(missing.status, "missing")
        self.assertEqual(missing.value, "")
        self.assertEqual(
            missing.diagnostic,
            "未匹配 Size Breakdown Shipment Mode",
        )
        conflict = index[("0902885742", "RC2701OW008A")]
        self.assertEqual(conflict.status, "conflict")
        self.assertEqual(conflict.value, "")
        self.assertEqual(
            conflict.diagnostic,
            "运输方式冲突：Ocean / SPEED TRUCK",
        )

    def test_destination_rows_use_size_breakdown_mode_by_po_and_style(self):
        def destination_row(po: str, style: str, source_mode: str) -> list[object]:
            return [
                po,
                style,
                "SS27",
                "2027",
                "TM4",
                "ISC",
                date(2026, 11, 7),
                date(2026, 11, 7),
                0,
                source_mode,
                "wrong check-derived value",
                "",
                "Hong Kong",
                "HONG KONG",
                1,
                401,
                "2332,2432",
                "PIECES",
            ]

        final_data = {
            "records": [
                {
                    "PO Number1": "0902885740",
                    "Working Number": "RC2701OW008A",
                    "Shipment Mode": "SPEED TRUCK",
                    "PODD": date(2026, 11, 7),
                },
                {
                    "PO Number1": "0902885740",
                    "Working Number": "RC2701OW009A",
                    "Shipment Mode": "Ocean",
                    "PODD": date(2026, 11, 7),
                },
                {
                    "PO Number1": "0902885742",
                    "Working Number": "RC2701OW008A",
                    "Shipment Mode": "SPEED TRUCK",
                    "PODD": date(2026, 11, 7),
                },
                {
                    "PO Number1": "0902885742",
                    "Working Number": "RC2701OW008A",
                    "Shipment Mode": "Ocean",
                    "PODD": date(2026, 11, 7),
                },
            ]
        }
        ytic_data = {
            "destination_headers": list(YTIC_DESTINATION_HEADERS),
            "destination_rows": [
                destination_row("0902885740", "RC2701OW008A", "By Truck"),
                destination_row("0902885740", "RC2701OW009A", "By Sea"),
                destination_row("0902885742", "RC2701OW008A", "By Truck"),
                destination_row("0902885743", "RC2701OW008A", "By Sea"),
            ],
        }

        rows = self.module.build_destination_rows_for_reconciliation(final_data, ytic_data)

        self.assertEqual(rows[0][9], "By Truck")
        self.assertEqual(rows[0][10], "SPEED TRUCK")
        self.assertIsNone(rows[0][11])
        self.assertEqual(rows[1][10], "Ocean")
        self.assertIs(rows[1][11], True)
        self.assertIsNone(rows[2][10])
        self.assertEqual(rows[2][11], "运输方式冲突：Ocean / SPEED TRUCK")
        self.assertIsNone(rows[3][10])
        self.assertEqual(rows[3][11], "未匹配 Size Breakdown Shipment Mode")

    def test_reconciliation_final_data_preserves_size_breakdown_shipment_mode(self):
        final_headers = [
            "PO Number",
            "Working Number",
            "Article Number",
            "PODD",
            "Shipment Mode",
            "Gps Customer Number",
            "Country",
            "PO Number1",
            "Article Number1",
            "Size",
            "Quantity",
        ]
        final_data = {
            "headers": final_headers,
            "records": [
                {
                    "PO Number": "0902856509",
                    "Working Number": "F26SMU39",
                    "Article Number": "LC8156",
                    "PODD": "09/16/2026",
                    "Shipment Mode": "Air",
                    "Gps Customer Number": "823016",
                    "Country": "KOREA",
                    "PO Number1": "0902856509",
                    "Article Number1": "LC8156",
                    "Size": "XS",
                    "Quantity": 106,
                },
                {
                    "PO Number": "",
                    "Working Number": "F26SMU39",
                    "Article Number": "LC8156",
                    "PODD": "09/16/2026",
                    "Shipment Mode": "Air",
                    "Gps Customer Number": "823016",
                    "Country": "KOREA",
                    "PO Number1": "0902856509",
                    "Article Number1": "LC8156",
                    "Size": "S",
                    "Quantity": 420,
                },
                {
                    "PO Number": "0902847925",
                    "Working Number": "F26SMU39",
                    "Article Number": "LC8156",
                    "PODD": "08/15/2026",
                    "Shipment Mode": "Air",
                    "Gps Customer Number": "804028",
                    "Country": "JAPAN",
                    "PO Number1": "0902847925",
                    "Article Number1": "LC8156",
                    "Size": "J/XS",
                    "Quantity": 118,
                },
            ],
        }

        ytic_data = {
            "size_rows": [],
            "destination_headers": list(YTIC_DESTINATION_HEADERS),
            "destination_rows": [
                [
                    "0902856509",
                    "LC8156",
                    "FW26",
                    "2026",
                    "TM4",
                    "Inline Original",
                    "09/16/2026",
                    "09/16/2026",
                    0,
                    "By Sea",
                    "Ocean",
                    "",
                    "Korea",
                    "KOREA",
                    1,
                    2707,
                    "XS,S,M,L,XL,2XL,3XL",
                    "PIECES",
                ],
            ],
            "sp_headers": list(YTIC_SP_HEADERS),
            "sp_rows": [],
        }

        with tempfile.TemporaryDirectory() as temp_dir:
            output_file = os.path.join(temp_dir, "eric_reconcile.xlsx")
            self.module.write_reconciliation_workbook(
                output_file,
                final_data,
                ytic_data,
                [],
                [],
                [],
            )

            wb = load_workbook(output_file, read_only=True, data_only=True)
            try:
                rows = list(wb["Final_Data"].iter_rows(values_only=True))
                shipment_mode_index = rows[0].index("Shipment Mode")
                self.assertEqual(rows[1][shipment_mode_index], "Air")
                self.assertEqual(rows[2][shipment_mode_index], "Air")
                self.assertEqual(rows[3][shipment_mode_index], "Air")
            finally:
                wb.close()

    def test_reconciliation_workbook_contains_required_sheets_and_text_compare(self):
        final_data = {
            "headers": ["PO Number", "Working Number", "PODD", "PO Number1"],
            "records": [
                {
                    "PO Number": "0902792931",
                    "Working Number": "RC2606OW000",
                    "PODD": date(2026, 9, 30),
                    "PO Number1": "0902792931",
                },
                {
                    "PO Number": "",
                    "Working Number": "RC2606OW000",
                    "PODD": date(2026, 9, 30),
                    "PO Number1": "0902792931",
                },
                {
                    "PO Number": "0902775685",
                    "Working Number": "RC2606OW000",
                    "PODD": date(2026, 10, 31),
                    "PO Number1": "0902775685",
                },
                {
                    "PO Number": "0902773420",
                    "Working Number": "RC2606OW000",
                    "PODD": date(2026, 11, 7),
                    "PO Number1": "0902773420",
                },
            ],
        }

        def destination_note_row(
            source_ship_mode: str | None,
            ship_mode: str | None,
        ) -> list[object]:
            return [
                "0900000001",
                "RC2606OW000",
                "FW26",
                "2026",
                "TM4",
                "ISC",
                date(2026, 10, 7),
                date(2026, 10, 7),
                0,
                source_ship_mode,
                ship_mode,
                "",
                "United Arab Emirates",
                "UNITED ARAB EMIRATES",
                1,
                106,
                "2T,3T,4T,5T,2XS,XS,S,M,L,XL",
                "PIECES",
            ]

        ytic_data = {
            "size_rows": [],
            "destination_headers": list(YTIC_DESTINATION_HEADERS),
            "destination_rows": [
                [
                    "0902792931",
                    "RC2606OW000",
                    "FW26",
                    "2026",
                    "TM4",
                    "ISC",
                    date(2026, 10, 7),
                    date(2026, 10, 7),
                    0,
                    "By Sea",
                    "Ocean",
                    "",
                    "United Arab Emirates",
                    "UNITED ARAB EMIRATES",
                    1,
                    106,
                    "2T,3T,4T,5T,2XS,XS,S,M,L,XL",
                    "PIECES",
                ],
                [
                    "0902775685",
                    "RC2606OW000",
                    "FW26",
                    "2026",
                    "TM4",
                    "ISC",
                    date(2026, 10, 15),
                    date(2026, 10, 15),
                    10,
                    "By Truck",
                    "By Truck",
                    "",
                    "United Arab Emirates",
                    "UNITED ARAB EMIRATES",
                    "0",
                    106,
                    "2T,3T,4T,5T,2XS,XS,S,M,L,XL",
                    "PIECES",
                ],
                [
                    "0900000001",
                    "RC2606OW000",
                    "FW26",
                    "2026",
                    "TM4",
                    "ISC",
                    date(2026, 10, 7),
                    date(2026, 10, 7),
                    0,
                    " by sea ",
                    "oCeAn",
                    "",
                    "United Arab Emirates",
                    "UNITED ARAB EMIRATES",
                    1,
                    106,
                    "2T,3T,4T,5T,2XS,XS,S,M,L,XL",
                    "PIECES",
                ],
                destination_note_row("By Sea", "Air"),
                destination_note_row("By Truck", "Ocean"),
                destination_note_row(None, "Ocean"),
                destination_note_row("By Sea", None),
            ],
            "sp_headers": list(YTIC_SP_HEADERS),
            "sp_rows": [
                [
                    "0902792931",
                    "RC2606OW000",
                    "FW26",
                    "2026",
                    "",
                    "TM4",
                    "",
                    "ISC",
                    46218,
                    "",
                    "By Sea",
                    "Germany",
                    106,
                    "2T,3T,4T,5T,2XS,XS,S,M,L,XL",
                    "PIECES",
                ],
                [
                    "",
                    "",
                    "Adidas Originals",
                    "TMS Fashion (H.K.) Ltd.",
                    "Adidas International Trading AG",
                    "Adidas Emerging Markets FZE",
                    0,
                    0,
                    46218,
                    10,
                    "By Sea",
                    "United kingdom",
                    "",
                    "",
                    "",
                ],
                [
                    "",
                    "",
                    1,
                    "Yuen Thai Industrial Company Ltd.",
                    "TMS Fashion (H.K.) Ltd.",
                    "Adidas Emerging Markets FZE",
                    "Retail Logistics LLC, Dubai, UAE",
                    0,
                    46208,
                    "",
                    "By Sea",
                    "United Arab Emirates",
                    "",
                    "",
                    "",
                ],
            ],
        }
        size_check_rows = [
            ["0902792931", "LI2854", "XS", 32, 32, 0, "OK"],
            ["0902810812", "KY5192", "A/XS", None, 224, None, "YTIC_ONLY"],
            ["0902830623", "KY5193", "A/2XS", 57, None, None, "FINAL_ONLY"],
            ["0902791698", "KY5192", "A/XS", 238, 224, 14, "QTY_DIFF"],
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output_file = os.path.join(temp_dir, "eric_reconcile.xlsx")
            self.module.write_reconciliation_workbook(
                output_file,
                final_data,
                ytic_data,
                size_check_rows,
                [],
                [],
            )

            wb = load_workbook(output_file, read_only=False, data_only=False)
            try:
                self.assertEqual(
                    wb.sheetnames,
                    [
                        "Size_Check",
                        "Final_Data",
                        "Destination_Extract",
                        "SP_Extract",
                        "PO_Text_Compare",
                    ],
                )
                self.assertNotIn("Destination1Extract", wb.sheetnames)
                size_rows = list(wb["Size_Check"].iter_rows(values_only=True))
                self.assertEqual(
                    size_rows,
                    [
                        (
                            "PO Number",
                            "Article Number",
                            "Size",
                            "PO Quantity",
                            "Final Quantity",
                            "margin",
                            "Remarks",
                        ),
                        ("0902792931", "LI2854", "XS", 32, 32, "=E2-D2", None),
                        (
                            "0902810812",
                            "KY5192",
                            "A/XS",
                            224,
                            None,
                            "=E3-D3",
                            "Final_Data 未匹配到对应 PO/Article/Size",
                        ),
                        (
                            "0902830623",
                            "KY5193",
                            "A/2XS",
                            None,
                            57,
                            "=E4-D4",
                            "YTIC Size 未匹配到对应 PO/Article/Size",
                        ),
                        (
                            "0902791698",
                            "KY5192",
                            "A/XS",
                            224,
                            238,
                            "=E5-D5",
                            "数量不一致",
                        ),
                        (None, None, None, "=SUM(D2:D5)", "=SUM(E2:E5)", "=E6-D6", None),
                    ],
                )
                self.assertNotEqual(wb["Size_Check"]["F1"].fill.fgColor.rgb, "FFFFFF00")
                self.assertNotEqual(wb["Size_Check"]["F2"].fill.fgColor.rgb, "FFFFFF00")
                self.assertEqual(wb["Size_Check"].freeze_panes, "A2")
                self.assertEqual(wb["Destination_Extract"].freeze_panes, "C2")
                self.assertEqual(wb["SP_Extract"].freeze_panes, "C2")
                destination_sheet = wb["Destination_Extract"]

                def read_date(cell_address):
                    value = destination_sheet[cell_address].value
                    return value.date() if hasattr(value, "date") else value

                self.assertEqual(destination_sheet["H1"].value, "PODD")
                self.assertEqual(read_date("G2"), date(2026, 10, 7))
                self.assertEqual(read_date("H2"), date(2026, 9, 30))
                self.assertEqual(destination_sheet["I2"].value, '=IF(OR(G2="",H2=""),"",G2-H2)')
                self.assertEqual(read_date("G3"), date(2026, 10, 15))
                self.assertEqual(read_date("H3"), date(2026, 10, 31))
                self.assertEqual(destination_sheet["I3"].value, '=IF(OR(G3="",H3=""),"",G3-H3)')
                self.assertEqual(read_date("G4"), date(2026, 10, 7))
                self.assertIsNone(destination_sheet["H4"].value)
                self.assertNotEqual(destination_sheet["H4"].value, "#N/A")
                self.assertEqual(destination_sheet["I4"].value, '=IF(OR(G4="",H4=""),"",G4-H4)')
                self.assertNotEqual(destination_sheet["I4"].value, "#N/A")
                self.assertEqual(destination_sheet.column_dimensions["I"].width, 13)
                for cell_address in ("K2", "K3", "K4", "K5", "K6", "K7", "K8"):
                    self.assertIsNone(destination_sheet[cell_address].value)
                for cell_address in ("L2", "L3", "L4", "L5", "L6", "L7", "L8"):
                    self.assertEqual(
                        destination_sheet[cell_address].value,
                        "未匹配 Size Breakdown Shipment Mode",
                    )
                self.assertIs(wb["Destination_Extract"]["O2"].value, True)
                self.assertIs(wb["Destination_Extract"]["O3"].value, False)
                self.assertEqual(wb["SP_Extract"]["J3"].value, "=I3-I4")
                self.assertIsNone(wb["SP_Extract"]["J4"].value)
                sp_sheet = wb["SP_Extract"]
                self.assertEqual(sp_sheet["H1"].value, "CONSIGNEE ADDRESS")
                self.assertEqual(sp_sheet["I1"].value, "*CUSTOMER DELIVERY DATE")
                highlighted_fill = "FFEBF1DE"
                for cell_address in ("A2", "L2", "O2", "A3", "L3", "O3"):
                    self.assertEqual(sp_sheet[cell_address].fill.fgColor.rgb, highlighted_fill)
                for cell_address in ("A4", "L4", "O4"):
                    self.assertNotEqual(sp_sheet[cell_address].fill.fgColor.rgb, highlighted_fill)
                self.assertNotEqual(
                    wb["Destination_Extract"]["A2"].fill.fgColor.rgb,
                    highlighted_fill,
                )
                rows = list(wb["PO_Text_Compare"].iter_rows(values_only=True))
                self.assertEqual(
                    rows,
                    [
                        (
                            "PO Number",
                            "In Size Breakdown Excel",
                            "In Check Excel",
                            "Status",
                        ),
                        ("0902792931", True, True, "OK"),
                        ("0902775685", True, True, "OK"),
                        ("0900000001", False, True, "Check Excel only"),
                        ("0902773420", True, False, "Size Breakdown Excel only"),
                    ],
                )
            finally:
                wb.close()

    def test_reconciliation_workbook_omits_size_check_total_when_empty(self):
        final_data = {
            "headers": ["PO Number", "Working Number"],
            "records": [],
        }
        ytic_data = {
            "size_rows": [],
            "destination_headers": list(YTIC_DESTINATION_HEADERS),
            "destination_rows": [],
            "sp_headers": list(YTIC_SP_HEADERS),
            "sp_rows": [],
        }

        with tempfile.TemporaryDirectory() as temp_dir:
            output_file = os.path.join(temp_dir, "eric_reconcile.xlsx")
            self.module.write_reconciliation_workbook(
                output_file,
                final_data,
                ytic_data,
                [],
                [],
                [],
            )

            wb = load_workbook(output_file, read_only=True, data_only=False)
            try:
                size_rows = list(wb["Size_Check"].iter_rows(values_only=True))
                self.assertEqual(
                    size_rows,
                    [
                        (
                            "PO Number",
                            "Article Number",
                            "Size",
                            "PO Quantity",
                            "Final Quantity",
                            "margin",
                            "Remarks",
                        ),
                    ],
                )
            finally:
                wb.close()


if __name__ == "__main__":
    unittest.main()
