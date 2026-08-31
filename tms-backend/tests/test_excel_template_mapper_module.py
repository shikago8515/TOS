import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import openpyxl
from openpyxl.styles import PatternFill
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.table import Table


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.excel_template_mapper_module import (  # noqa: E402
    ExcelTemplateFieldMapping,
    ExcelTemplateMapperConfig,
    ExcelTemplateMapperModule,
    SheetData,
)


class ExcelTemplateMapperModuleTests(unittest.TestCase):
    def test_inspect_reads_xlsx_headers_and_sample_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            self._write_source_workbook(source_path)

            module = ExcelTemplateMapperModule()
            inspection = module.inspect_workbook(source_path, sheet_name="Source", header_row=1)

        self.assertEqual(inspection["sheets"], [
            {"name": "Source", "max_row": 3, "max_column": 3},
        ])
        self.assertEqual(inspection["selected_sheet"]["name"], "Source")
        self.assertEqual(inspection["selected_sheet"]["data_row_count"], 2)
        self.assertEqual(
            inspection["selected_sheet"]["headers"],
            [
                {"index": 1, "letter": "A", "label": "PO Number", "sample_value": "PO-001"},
                {"index": 2, "letter": "B", "label": "Style Name", "sample_value": "Jacket"},
                {"index": 3, "letter": "C", "label": "Qty", "sample_value": "12"},
            ],
        )
        self.assertEqual(
            inspection["selected_sheet"]["sample_rows"],
            [
                {"row_number": 2, "values": ["PO-001", "Jacket", "12"]},
                {"row_number": 3, "values": ["PO-002", "Pants", "8"]},
            ],
        )

    def test_process_writes_mapped_source_values_into_template(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)

            module = ExcelTemplateMapperModule()
            result = module.process_files(
                source_path=source_path,
                template_path=template_path,
                config=ExcelTemplateMapperConfig(
                    source_sheet_name="Source",
                    template_sheet_name="Template",
                    source_header_row=1,
                    source_data_start_row=2,
                    template_header_row=1,
                    template_data_start_row=2,
                    mappings=[
                        ExcelTemplateFieldMapping(target_column=1, source_column=1, target_header="Order"),
                        ExcelTemplateFieldMapping(target_column=2, source_column=2, target_header="Style"),
                        ExcelTemplateFieldMapping(target_column=3, source_column=3, target_header="Quantity"),
                    ],
                ),
                output_dir=temp_dir,
            )

            workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            sheet = workbook["Template"]
            workbook.close()

        self.assertTrue(result["output_path"].endswith(".xlsx"))
        self.assertEqual(result["source_row_count"], 2)
        self.assertEqual(result["written_row_count"], 2)
        self.assertEqual(result["mapped_field_count"], 3)
        self.assertEqual(result["unmapped_required_fields"], [])
        self.assertEqual(sheet.cell(row=1, column=1).value, "Order")
        self.assertEqual(sheet.cell(row=2, column=1).value, "PO-001")
        self.assertEqual(sheet.cell(row=2, column=2).value, "Jacket")
        self.assertEqual(sheet.cell(row=2, column=3).value, 12)
        self.assertEqual(sheet.cell(row=3, column=1).value, "PO-002")
        self.assertEqual(sheet.cell(row=3, column=2).value, "Pants")
        self.assertEqual(sheet.cell(row=3, column=3).value, 8)

    def test_process_rejects_merged_cells_in_managed_data_region(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)
            workbook = openpyxl.load_workbook(template_path)
            workbook["Template"].merge_cells("A3:B3")
            workbook.save(template_path)
            workbook.close()

            with self.assertRaises(ValueError) as context:
                ExcelTemplateMapperModule().process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=self._default_config(),
                    output_dir=temp_dir,
                )

        self.assertEqual(
            str(context.exception),
            "模板数据区包含合并单元格，无法安全扩展，请取消合并后重试",
        )

    def test_process_returns_table_and_validation_warnings(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)
            workbook = openpyxl.load_workbook(template_path)
            sheet = workbook["Template"]
            sheet.add_table(Table(displayName="TemplateTable", ref="A1:C2"))
            validation = DataValidation(type="list", formula1='"A,B"')
            validation.add("B2:B3")
            sheet.add_data_validation(validation)
            workbook.save(template_path)
            workbook.close()

            result = ExcelTemplateMapperModule().process_files(
                source_path=source_path,
                template_path=template_path,
                config=self._default_config(),
                output_dir=temp_dir,
            )

        self.assertEqual(
            result["template_warnings"],
            [
                "模板数据区位于 Excel Table 范围内，新增行后请复核 Table 范围。",
                "模板种子行包含数据验证，新增行后请复核验证范围。",
            ],
        )

    def test_process_clears_stale_managed_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            source = openpyxl.Workbook()
            source_sheet = source.active
            source_sheet.title = "Source"
            source_sheet.append(["PO Number", "Style Name", "Qty"])
            source_sheet.append(["PO-001", "Jacket", 12])
            source.save(source_path)
            source.close()

            template = openpyxl.Workbook()
            template_sheet = template.active
            template_sheet.title = "Template"
            template_sheet.append(["Order", "Style", "Quantity", "Comment"])
            for row_number in range(2, 6):
                template_sheet.append([
                    f"old-order-{row_number}",
                    f"old-style-{row_number}",
                    row_number,
                    f"keep-{row_number}",
                ])
            archive_sheet = template.create_sheet("Keep")
            archive_sheet["A1"] = "unchanged"
            template.save(template_path)
            template.close()

            result = ExcelTemplateMapperModule().process_files(
                source_path=source_path,
                template_path=template_path,
                config=self._default_config(),
                output_dir=temp_dir,
            )
            result_workbook = openpyxl.load_workbook(result["output_path"])
            try:
                sheet = result_workbook["Template"]
                self.assertEqual(sheet["A2"].value, "PO-001")
                self.assertIsNone(sheet["A3"].value)
                self.assertIsNone(sheet["C5"].value)
                self.assertEqual(sheet["D5"].value, "keep-5")
                self.assertEqual(result_workbook["Keep"]["A1"].value, "unchanged")
            finally:
                result_workbook.close()

    def test_process_empty_source_clears_managed_data_and_returns_zero(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            source = openpyxl.Workbook()
            source_sheet = source.active
            source_sheet.title = "Source"
            source_sheet.append(["PO Number", "Style Name", "Qty"])
            source.save(source_path)
            source.close()
            self._write_template_workbook(template_path)

            result = ExcelTemplateMapperModule().process_files(
                source_path=source_path,
                template_path=template_path,
                config=self._default_config(),
                output_dir=temp_dir,
            )
            result_workbook = openpyxl.load_workbook(result["output_path"])
            try:
                self.assertEqual(result["source_row_count"], 0)
                self.assertEqual(result["written_row_count"], 0)
                self.assertIsNone(result_workbook["Template"]["A2"].value)
            finally:
                result_workbook.close()

    def test_process_translates_seed_formulas_and_copies_style_defaults_and_row_height(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_formula_template_workbook(template_path)
            result = ExcelTemplateMapperModule().process_files(
                source_path=source_path,
                template_path=template_path,
                config=self._formula_config(),
                output_dir=temp_dir,
            )
            result_workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                sheet = result_workbook["Template"]
                self.assertEqual(result["written_row_count"], 2)
                self.assertEqual(sheet["C2"].value, '=A2&"-"&B2')
                self.assertEqual(sheet["C3"].value, '=A3&"-"&B3')
                self.assertEqual(sheet["D2"].value, "READY")
                self.assertEqual(sheet["D3"].value, "READY")
                self.assertEqual(sheet.row_dimensions[3].height, 28)
                self.assertEqual(sheet["C3"]._style, sheet["C2"]._style)
            finally:
                result_workbook.close()

    def test_mapped_source_value_overrides_seed_formula(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_formula_template_workbook(template_path)
            result = ExcelTemplateMapperModule().process_files(
                source_path=source_path,
                template_path=template_path,
                config=self._formula_config(map_computed=True),
                output_dir=temp_dir,
            )
            result_workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
            try:
                sheet = result_workbook["Template"]
                self.assertEqual(sheet["C2"].value, 12)
                self.assertEqual(sheet["C3"].value, 8)
            finally:
                result_workbook.close()

    def test_process_accepts_xls_as_source_workbook(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "legacy-source.xls"
            template_path = Path(temp_dir) / "template.xlsx"
            source_path.write_bytes(b"legacy-xls-placeholder")
            self._write_template_workbook(template_path)
            source_sheet = SheetData(
                name="Source",
                rows=[["PO Number", "Style Name", "Qty"], ["PO-001", "Jacket", 12]],
                max_row=2,
                max_column=3,
            )
            config = ExcelTemplateMapperConfig(
                source_sheet_name="Source",
                template_sheet_name="Template",
                source_header_row=1,
                source_data_start_row=2,
                template_header_row=1,
                template_data_start_row=2,
                mappings=[
                    ExcelTemplateFieldMapping(target_column=1, source_column=1),
                    ExcelTemplateFieldMapping(target_column=2, source_column=2),
                    ExcelTemplateFieldMapping(target_column=3, source_column=3),
                ],
            )
            module = ExcelTemplateMapperModule()
            with patch.object(module, "_read_workbook", return_value=[source_sheet]):
                result = module.process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=config,
                    output_dir=temp_dir,
                )

            result_workbook = openpyxl.load_workbook(result["output_path"])
            try:
                self.assertEqual(result_workbook["Template"]["A2"].value, "PO-001")
                self.assertTrue(result["output_path"].endswith(".xlsx"))
            finally:
                result_workbook.close()

    def test_process_rejects_xls_as_template_workbook(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "legacy-template.xls"
            self._write_source_workbook(source_path)
            template_path.write_bytes(b"legacy-xls-placeholder")

            with self.assertRaisesRegex(ValueError, "模板文件仅支持 .xlsx / .xlsm"):
                ExcelTemplateMapperModule().process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=self._mapping_config(),
                    output_dir=temp_dir,
                )

    def test_process_preserves_xlsm_vba_project(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "macro-template.xlsm"
            self._write_source_workbook(source_path)
            self._write_macro_enabled_template(template_path)
            result = ExcelTemplateMapperModule().process_files(
                source_path=source_path,
                template_path=template_path,
                config=self._mapping_config(),
                output_dir=temp_dir,
            )
            self.assertTrue(result["output_path"].endswith(".xlsm"))
            with zipfile.ZipFile(result["output_path"]) as output_zip:
                self.assertEqual(output_zip.read("xl/vbaProject.bin"), b"test-vba-project")

    def test_process_closes_xlsm_vba_archive(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "macro-template.xlsm"
            source_path.write_bytes(b"source-placeholder")
            self._write_macro_enabled_template(template_path)
            source_sheet = SheetData(
                name="Source",
                rows=[["PO Number", "Style Name", "Qty"], ["PO-001", "Jacket", 12]],
                max_row=2,
                max_column=3,
            )
            loaded_workbooks: list[openpyxl.Workbook] = []
            real_load_workbook = openpyxl.load_workbook

            def capture_load_workbook(*args: object, **kwargs: object) -> openpyxl.Workbook:
                workbook = real_load_workbook(*args, **kwargs)
                loaded_workbooks.append(workbook)
                return workbook

            module = ExcelTemplateMapperModule()
            with patch.object(module, "_read_workbook", return_value=[source_sheet]), patch(
                "modules.excel_template_mapper_module.openpyxl.load_workbook",
                side_effect=capture_load_workbook,
            ):
                module.process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=self._mapping_config(),
                    output_dir=temp_dir,
                )

            vba_workbooks = [
                workbook
                for workbook in loaded_workbooks
                if getattr(workbook, "vba_archive", None) is not None
            ]
            self.assertEqual(len(vba_workbooks), 1)
            self.assertIsNone(vba_workbooks[0].vba_archive.fp)

    def test_rejects_signed_or_activex_xlsm_before_saving(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            template_path = Path(temp_dir) / "unsafe-template.xlsm"
            module = ExcelTemplateMapperModule()
            for part_name in (
                "xl/vbaProjectSignature.bin",
                "xl/vbaProjectSignatureAgile.bin",
                "xl/vbaProjectSignatureV3.bin",
                "xl/activeX/activeX1.bin",
                "xl/ctrlProps/ctrlProp1.xml",
                "_xmlsignatures/sig1.xml",
            ):
                with self.subTest(part_name=part_name):
                    self._write_macro_enabled_template(
                        template_path,
                        extra_parts=(part_name,),
                    )
                    with self.assertRaisesRegex(ValueError, "数字签名或 ActiveX"):
                        module.validate_template_workbook(template_path)

    def test_rejects_invalid_or_disguised_xlsm_with_stable_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            template_path = Path(temp_dir) / "invalid-template.xlsm"
            module = ExcelTemplateMapperModule()
            invalid_templates = {
                "not_zip": b"not-an-ooxml-zip",
                "disguised_zip": None,
            }
            for case_name, payload in invalid_templates.items():
                with self.subTest(case_name=case_name):
                    if payload is None:
                        with zipfile.ZipFile(template_path, "w") as fake_zip:
                            fake_zip.writestr("readme.txt", b"not an Excel workbook")
                    else:
                        template_path.write_bytes(payload)
                    with self.assertRaisesRegex(
                        ValueError,
                        "模板文件格式无效，无法读取 .xlsm 工作簿",
                    ):
                        module.validate_template_workbook(template_path)

            with zipfile.ZipFile(template_path, "w") as malformed_zip:
                malformed_zip.writestr("[Content_Types].xml", b"not xml")
                malformed_zip.writestr("xl/workbook.xml", b"not xml")
            with self.assertRaisesRegex(
                ValueError,
                "模板文件格式无效，无法读取 .xlsm 工作簿",
            ):
                module.validate_template_workbook(template_path)

    def test_process_rejects_unmapped_required_template_field(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)

            module = ExcelTemplateMapperModule()
            with self.assertRaisesRegex(ValueError, "Style"):
                module.process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=ExcelTemplateMapperConfig(
                        source_sheet_name="Source",
                        template_sheet_name="Template",
                        source_header_row=1,
                        source_data_start_row=2,
                        template_header_row=1,
                        template_data_start_row=2,
                        mappings=[
                            ExcelTemplateFieldMapping(target_column=1, source_column=1, target_header="Order"),
                            ExcelTemplateFieldMapping(
                                target_column=2,
                                source_column=0,
                                target_header="Style",
                                required=True,
                            ),
                        ],
                    ),
                    output_dir=temp_dir,
                )

    def test_process_rejects_template_data_start_row_at_header_without_modifying_template(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)
            config = ExcelTemplateMapperConfig(
                source_sheet_name="Source",
                template_sheet_name="Template",
                source_header_row=1,
                source_data_start_row=2,
                template_header_row=1,
                template_data_start_row=1,
                mappings=[
                    ExcelTemplateFieldMapping(target_column=1, source_column=1),
                    ExcelTemplateFieldMapping(target_column=2, source_column=2),
                    ExcelTemplateFieldMapping(target_column=3, source_column=3),
                ],
            )

            with self.assertRaisesRegex(ValueError, "模板写入起始行必须位于模板表头行之后"):
                ExcelTemplateMapperModule().process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=config,
                    output_dir=temp_dir,
                )

            template_workbook = openpyxl.load_workbook(template_path)
            try:
                sheet = template_workbook["Template"]
                self.assertEqual(
                    [sheet.cell(row=1, column=column).value for column in range(1, 5)],
                    ["Order", "Style", "Quantity", "Comment"],
                )
            finally:
                template_workbook.close()

    def test_process_rejects_source_column_outside_selected_sheet_before_writing(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)
            config = self._default_config()
            config.mappings[0] = ExcelTemplateFieldMapping(
                target_column=1,
                source_column=999,
                target_header="Order",
            )

            with self.assertRaisesRegex(
                ValueError,
                "源文件列超出可用范围：999；可用列范围 1-3",
            ):
                ExcelTemplateMapperModule().process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=config,
                    output_dir=temp_dir,
                )

            self._assert_template_data_unchanged(template_path)
            self.assertEqual(list(Path(temp_dir).glob("excel_template_mapper_*")), [])

    def test_process_rejects_target_column_outside_selected_sheet_before_writing(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)
            config = self._default_config()
            config.mappings[0] = ExcelTemplateFieldMapping(
                target_column=999,
                source_column=1,
                target_header="Order",
            )

            with self.assertRaisesRegex(
                ValueError,
                "模板目标列超出可用范围：999；可用列范围 1-4",
            ):
                ExcelTemplateMapperModule().process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=config,
                    output_dir=temp_dir,
                )

            self._assert_template_data_unchanged(template_path)
            self.assertEqual(list(Path(temp_dir).glob("excel_template_mapper_*")), [])

    def test_process_rejects_duplicate_target_columns_before_writing(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)
            config = self._default_config()
            config.mappings[1] = ExcelTemplateFieldMapping(
                target_column=1,
                source_column=2,
                target_header="Style",
            )

            with self.assertRaisesRegex(ValueError, "模板目标列不可重复：1"):
                ExcelTemplateMapperModule().process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=config,
                    output_dir=temp_dir,
                )

            self._assert_template_data_unchanged(template_path)
            self.assertEqual(list(Path(temp_dir).glob("excel_template_mapper_*")), [])

    def test_inspect_rejects_missing_sheet(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            self._write_source_workbook(source_path)

            module = ExcelTemplateMapperModule()
            with self.assertRaisesRegex(ValueError, "Missing") as context:
                module.inspect_workbook(source_path, sheet_name="Missing", header_row=1)

        message = str(context.exception)
        self.assertIn("source.xlsx", message)
        self.assertIn("Source", message)
        self.assertIn("可用 sheet", message)

    def test_process_rejects_missing_template_sheet_with_available_sheets(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source_path = Path(temp_dir) / "source.xlsx"
            template_path = Path(temp_dir) / "template.xlsx"
            self._write_source_workbook(source_path)
            self._write_template_workbook(template_path)

            module = ExcelTemplateMapperModule()
            with self.assertRaisesRegex(ValueError, "MissingTemplate") as context:
                module.process_files(
                    source_path=source_path,
                    template_path=template_path,
                    config=ExcelTemplateMapperConfig(
                        source_sheet_name="Source",
                        template_sheet_name="MissingTemplate",
                        source_header_row=1,
                        source_data_start_row=2,
                        template_header_row=1,
                        template_data_start_row=2,
                        mappings=[
                            ExcelTemplateFieldMapping(target_column=1, source_column=1, target_header="Order"),
                        ],
                    ),
                    output_dir=temp_dir,
                )

        message = str(context.exception)
        self.assertIn("template.xlsx", message)
        self.assertIn("Template", message)
        self.assertIn("可用 sheet", message)

    def _write_source_workbook(self, path: Path) -> None:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = "Source"
        sheet.append(["PO Number", "Style Name", "Qty"])
        sheet.append(["PO-001", "Jacket", 12])
        sheet.append(["PO-002", "Pants", 8])
        workbook.save(path)

    def _assert_template_data_unchanged(self, path: Path) -> None:
        workbook = openpyxl.load_workbook(path)
        try:
            sheet = workbook["Template"]
            self.assertEqual(
                [sheet.cell(row=2, column=column).value for column in range(1, 5)],
                [None, None, None, "keep"],
            )
        finally:
            workbook.close()

    def _write_template_workbook(self, path: Path) -> None:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = "Template"
        sheet.append(["Order", "Style", "Quantity", "Comment"])
        sheet.append(["", "", "", "keep"])
        workbook.save(path)

    def _write_formula_template_workbook(self, path: Path) -> None:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = "Template"
        sheet.append(["Order", "Style", "Computed", "State"])
        sheet.append([None, None, '=A2&"-"&B2', "READY"])
        sheet.row_dimensions[2].height = 28
        sheet["C2"].fill = PatternFill(fill_type="solid", fgColor="00FFF2CC")
        sheet["C2"].number_format = "@"
        workbook.save(path)
        workbook.close()

    def _default_config(self) -> ExcelTemplateMapperConfig:
        return ExcelTemplateMapperConfig(
            source_sheet_name="Source",
            template_sheet_name="Template",
            source_header_row=1,
            source_data_start_row=2,
            template_header_row=1,
            template_data_start_row=2,
            mappings=[
                ExcelTemplateFieldMapping(target_column=1, source_column=1, target_header="Order"),
                ExcelTemplateFieldMapping(target_column=2, source_column=2, target_header="Style"),
                ExcelTemplateFieldMapping(target_column=3, source_column=3, target_header="Quantity"),
            ],
        )

    def _formula_config(self, *, map_computed: bool = False) -> ExcelTemplateMapperConfig:
        computed_source_column = 3 if map_computed else 0
        return ExcelTemplateMapperConfig(
            source_sheet_name="Source",
            template_sheet_name="Template",
            source_header_row=1,
            source_data_start_row=2,
            template_header_row=1,
            template_data_start_row=2,
            mappings=[
                ExcelTemplateFieldMapping(target_column=1, source_column=1, target_header="Order"),
                ExcelTemplateFieldMapping(target_column=2, source_column=2, target_header="Style"),
                ExcelTemplateFieldMapping(
                    target_column=3,
                    source_column=computed_source_column,
                    target_header="Computed",
                    required=False,
                ),
                ExcelTemplateFieldMapping(
                    target_column=4,
                    source_column=0,
                    target_header="State",
                    required=False,
                ),
            ],
        )

    def _write_macro_enabled_template(
        self,
        path: Path,
        *,
        extra_parts: tuple[str, ...] = (),
    ) -> None:
        base_path = path.with_suffix(".xlsx")
        self._write_template_workbook(base_path)
        with zipfile.ZipFile(base_path, "r") as source_zip, zipfile.ZipFile(
            path,
            "w",
            compression=zipfile.ZIP_DEFLATED,
        ) as destination_zip:
            for item in source_zip.infolist():
                payload = source_zip.read(item.filename)
                if item.filename == "[Content_Types].xml":
                    text = payload.decode("utf-8").replace(
                        "</Types>",
                        '<Override PartName="/xl/vbaProject.bin" '
                        'ContentType="application/vnd.ms-office.vbaProject"/></Types>',
                    )
                    payload = text.encode("utf-8")
                elif item.filename == "xl/_rels/workbook.xml.rels":
                    relationships = payload.decode("utf-8").replace(
                        "</Relationships>",
                        '<Relationship Id="rIdVba" '
                        'Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" '
                        'Target="vbaProject.bin"/></Relationships>',
                    )
                    payload = relationships.encode("utf-8")
                destination_zip.writestr(item, payload)
            destination_zip.writestr("xl/vbaProject.bin", b"test-vba-project")
            for name in extra_parts:
                destination_zip.writestr(name, b"unsupported")
        base_path.unlink()

    @staticmethod
    def _mapping_config() -> ExcelTemplateMapperConfig:
        return ExcelTemplateMapperConfig(
            source_sheet_name="Source",
            template_sheet_name="Template",
            source_header_row=1,
            source_data_start_row=2,
            template_header_row=1,
            template_data_start_row=2,
            mappings=[
                ExcelTemplateFieldMapping(target_column=1, source_column=1),
                ExcelTemplateFieldMapping(target_column=2, source_column=2),
                ExcelTemplateFieldMapping(target_column=3, source_column=3),
            ],
        )


if __name__ == "__main__":
    unittest.main()
