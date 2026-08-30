
# -*- coding: utf-8 -*-
"""
Sophia & Tina 报表生成模块
从 TMS工具_20260518_2100.pyw 提取的核心逻辑
创建时间: 2026-05-18
"""

import logging
import os
import openpyxl
import pandas as pd
import subprocess
import tempfile
import zipfile
from collections import defaultdict
from datetime import datetime
from openpyxl.styles import Font, PatternFill, Alignment, Border
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.utils.datetime import to_excel
from typing import List, Dict, Any, Optional, Tuple, Set
from xml.etree import ElementTree
from xml.sax.saxutils import escape

# 导入工具模块
import sys
sys.path.append(os.path.join(os.path.dirname(__file__), '..'))
from utils.file_utils import (
    build_generated_output_filename,
    create_thin_border,
    ensure_dir,
    write_generated_output_atomically,
)
from utils.excel_header_detection import HeaderDetectionError, normalize_alnum_header, scan_rows_for_header
from utils.public_error_utils import PROCESSING_ERROR_MESSAGE, PublicProcessingError


logger = logging.getLogger(__name__)


PIVOT_TEMPLATE_FILENAME = "sophia_tina_pivot_template.xlsx"


def _unique_existing_order(paths: List[str]) -> List[str]:
    seen: Set[str] = set()
    unique_paths: List[str] = []
    for path in paths:
        normalized = os.path.abspath(path)
        if normalized not in seen:
            seen.add(normalized)
            unique_paths.append(normalized)
    return unique_paths


def _candidate_pivot_template_paths() -> List[str]:
    paths: List[str] = []
    # 模板既要支持源码运行，也要支持 PyInstaller runtime；按优先级列候选路径，不把路径写死。
    override_path = os.environ.get("TOS_SOPHIA_TINA_TEMPLATE_PATH")
    if override_path:
        paths.append(override_path)

    module_dir = os.path.dirname(__file__)
    paths.append(os.path.join(module_dir, "..", "templates", PIVOT_TEMPLATE_FILENAME))

    runtime_root = getattr(sys, "_MEIPASS", None)
    if runtime_root:
        paths.append(os.path.join(runtime_root, "templates", PIVOT_TEMPLATE_FILENAME))

    if getattr(sys, "frozen", False):
        paths.append(os.path.join(os.path.dirname(sys.executable), "_internal", "templates", PIVOT_TEMPLATE_FILENAME))

    return _unique_existing_order(paths)


def _resolve_pivot_template_path() -> str:
    candidates = _candidate_pivot_template_paths()
    for candidate in candidates:
        if os.path.exists(candidate):
            return candidate
    return candidates[0]


class SophiaTinaModule:
    """Sophia & Tina 报表生成业务逻辑"""

    RESULT_HEADERS = [
        'Pack',
        'Season',
        'Factory',
        'Working Number',
        'Article Number',
        'Article Name',
        'CRD',
        'PODD',
        'Gps Customer Number',
        'Country/Region',
        'Shipment Method',
        'Freight Pay Method',
        'Marketing Forecast(M)',
        'Quantity',
        'Factory Price(USD)',
        'Factory Amount(USD)',
        'TMS Price(USD)',
        'TMS Amount(USD)',
    ]

    ARTICLE_PRIORITY = {
        'FINAL': 0,
        'P2': 1,
        'P1': 2,
        'PREC': 3,
    }

    OOXML_MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    OOXML_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    OOXML_MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006"
    OOXML_X14_NS = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"
    OOXML_X14AC_NS = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"
    OOXML_X15_NS = "http://schemas.microsoft.com/office/spreadsheetml/2010/11/main"
    OOXML_X15AC_NS = "http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac"
    OOXML_XML_NS = "http://www.w3.org/XML/1998/namespace"
    OOXML_DRAWING_MAIN_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
    OOXML_CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart"
    OOXML_CHART_2007_NS = "http://schemas.microsoft.com/office/drawing/2007/8/2/chart"
    OOXML_SPREADSHEET_DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
    OOXML_DRAWING_SLICER_2010_NS = "http://schemas.microsoft.com/office/drawing/2010/slicer"
    OPC_CONTENT_TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
    OPC_RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
    COUNTRY_SOURCE_SHEET = "Country Analysis Source"
    SHIP_METHOD_SOURCE_SHEET = "Ship Method Source"
    S2S_SOURCE_SHEET = "S2S Development Source"
    COUNTRY_SUMMARY_BUCKETS = [
        ("CHINA", "China Order"),
        ("UNITED STATES", "USA Order"),
        ("OTHER COUNTRIES", "Other Order"),
    ]
    COUNTRY_SUMMARY_HEADER_STYLE = 25
    COUNTRY_SUMMARY_TEXT_STYLE = 9
    COUNTRY_SUMMARY_PERCENT_STYLE = 10
    COUNTRY_SUMMARY_CURRENCY_STYLE = 11
    COUNTRY_SUMMARY_LIGHT_FILL_RGB = "FFF2F2F2"
    COUNTRY_SUMMARY_GRAY_FILL_RGB = "FFD9D9D9"
    MONTHLY_YEAR_TOTAL_FILL_RGB = "FFBFBFBF"
    HELPER_WORKSHEETS = [
        ("xl/worksheets/sheet13.xml", COUNTRY_SOURCE_SHEET, "rId22", "18"),
        ("xl/worksheets/sheet14.xml", SHIP_METHOD_SOURCE_SHEET, "rId23", "19"),
        ("xl/worksheets/sheet15.xml", S2S_SOURCE_SHEET, "rId24", "20"),
    ]
    COUNTRY_PIVOT_CACHE_ID = "500"
    S2S_PIVOT_CACHE_ID = "501"
    RESULT_PIVOT_CACHE_EXTENSION_ID = "7"
    Y2Y_PIVOT_CACHE_EXTENSION_ID = "6"
    Y2Y_CHART_SOURCE_START_COLUMN = "H"
    Y2Y_CHART_SOURCE_START_ROW = 41
    Y2Y_CHART_PIVOT_START_ROW = 38
    Y2Y_CHART_PIVOT_END_ROW = 52
    Y2Y_SLICER_TEMPLATE_ENTRIES = {
        "xl/slicers/slicer1.xml",
        "xl/slicerCaches/slicerCache1.xml",
    }
    Y2Y_NATIVE_TEMPLATE_ENTRIES = {
        "xl/pivotTables/pivotTable5.xml",
        "xl/pivotTables/pivotTable6.xml",
        "xl/pivotTables/_rels/pivotTable5.xml.rels",
        "xl/pivotTables/_rels/pivotTable6.xml.rels",
        "xl/pivotCache/pivotCacheDefinition1.xml",
        "xl/pivotCache/pivotCacheRecords1.xml",
        "xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels",
        *Y2Y_SLICER_TEMPLATE_ENTRIES,
    }
    SHIP_METHOD_TOTAL_FILL_RGB = "FFD9D9D9"
    SHIP_METHOD_GROUP_TOTAL_FILL_RGB = "FFBFBFBF"
    SHIP_METHOD_FACTORY_TOTAL_FILL_RGB = "FFA6A6A6"
    FORMULA_DEFAULT_ROW_HEIGHT = "18"
    FORMULA_HEADER_ROW_HEIGHT = "24"
    PIVOT_TEMPLATE_PATH = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "..", "templates", PIVOT_TEMPLATE_FILENAME)
    )

    def __init__(
        self,
        preserve_native_pivots: bool = False,
        excel_normalize: Optional[bool] = None,
    ) -> None:
        self.preserve_native_pivots = preserve_native_pivots
        self.excel_normalize = (
            self._default_excel_normalize_enabled()
            if excel_normalize is None
            else excel_normalize
        )
        self.last_excel_normalize_warning: Optional[str] = None

    def read_excel_files(self, file_list: List[str]) -> Optional[pd.DataFrame]:
        """读取多个Excel文件并合并数据"""
        dfs: List[pd.DataFrame] = []
        logs: List[str] = []

        for file_path in file_list:
            try:
                df = pd.read_excel(file_path)
                dfs.append(df)
                logs.append(f"  - 读取成功：{os.path.basename(file_path)}，共 {len(df)} 行")
            except Exception:
                logger.exception("Sophia/Tina workbook read failed: file=%s", os.path.basename(file_path))
                logs.append(f"  ⚠️ 读取失败：{os.path.basename(file_path)}，请确认文件可被 Excel 正常打开")

        if len(dfs) == 0:
            return None, logs

        if len(dfs) == 1:
            return dfs[0], logs

        # 合并多个DataFrame
        result = pd.concat(dfs, axis=0, ignore_index=True)
        logs.append(f"  ✅ 合并成功，总计 {len(result)} 行")

        return result, logs

    def save_st_result(
        self,
        results: List[Dict[str, Any]],
        output_path: str,
        diagnostics: Optional[List[Dict[str, Any]]] = None,
        development_style_rows: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        """保存 Sophia & Tina 结果报表"""

        template_path = _resolve_pivot_template_path()
        if not os.path.exists(template_path):
            raise FileNotFoundError(f"Sophia/Tina pivot template not found: {template_path}")

        self._save_st_result_from_pivot_template(
            results,
            output_path,
            diagnostics or [],
            development_style_rows or [],
            template_path,
        )
        self.last_excel_normalize_warning = self._normalize_generated_workbook_with_excel(output_path)
        return

        wb = openpyxl.Workbook()
        thin_border = create_thin_border()
        self._write_summary_sheets(wb, results, development_style_rows or [], thin_border)

        ws = wb.create_sheet("Result")
        header_fill = PatternFill(start_color='FF4472C4', end_color='FF4472C4', fill_type='solid')
        odd_row_fill = PatternFill(start_color='FFF2F2F2', end_color='FFF2F2F2', fill_type='solid')
        conflict_fill = PatternFill(start_color='FFFFF2CC', end_color='FFFFF2CC', fill_type='solid')
        missing_fill = PatternFill(start_color='FFFFE5E5', end_color='FFFFE5E5', fill_type='solid')

        ws.row_dimensions[1].height = 30
        for col_idx, header in enumerate(self.RESULT_HEADERS, 1):
            cell = ws.cell(row=1, column=col_idx, value=header)
            cell.font = Font(bold=True, color='FFFFFFFF', size=11)
            cell.fill = header_fill
            cell.alignment = Alignment(horizontal='center', vertical='center')
            cell.border = thin_border

        for row_idx, result in enumerate(results, 2):
            ws.row_dimensions[row_idx].height = 20
            is_odd_row = ((row_idx - 2) % 2 == 0)
            row_fill = odd_row_fill if is_odd_row else None

            for col_idx, header in enumerate(self.RESULT_HEADERS, 1):
                if header == 'Factory Amount(USD)':
                    value = f"=N{row_idx}*M{row_idx}"
                elif header == 'TMS Amount(USD)':
                    value = f"=P{row_idx}*M{row_idx}"
                else:
                    value = result.get(header)
                ws.cell(row=row_idx, column=col_idx, value=value)

            for col_idx in range(1, len(self.RESULT_HEADERS) + 1):
                cell = ws.cell(row=row_idx, column=col_idx)
                cell.border = thin_border
                cell.alignment = Alignment(horizontal='center', vertical='center')
                if row_fill:
                    cell.fill = row_fill

            if result.get('_factory_price_conflict'):
                ws.cell(row=row_idx, column=14).fill = conflict_fill
                ws.cell(row=row_idx, column=15).fill = conflict_fill
            if result.get('_missing_factory_price'):
                ws.cell(row=row_idx, column=14).fill = missing_fill
                ws.cell(row=row_idx, column=15).fill = missing_fill
            if result.get('_missing_tms_price'):
                ws.cell(row=row_idx, column=16).fill = missing_fill
                ws.cell(row=row_idx, column=17).fill = missing_fill
            if result.get('_missing_article'):
                for col_idx in (2, 12, 16, 17):
                    ws.cell(row=row_idx, column=col_idx).fill = missing_fill
            if result.get('_missing_pack') or result.get('_ambiguous_pack'):
                ws.cell(row=row_idx, column=1).fill = missing_fill if result.get('_missing_pack') else conflict_fill

        ws.freeze_panes = "A2"
        if ws.max_row >= 1:
            table_ref = f"A1:{openpyxl.utils.get_column_letter(len(self.RESULT_HEADERS))}{max(ws.max_row, 1)}"
            table = Table(displayName="Table1", ref=table_ref)
            table.tableStyleInfo = TableStyleInfo(
                name="TableStyleMedium2",
                showFirstColumn=False,
                showLastColumn=False,
                showRowStripes=True,
                showColumnStripes=False,
            )
            ws.add_table(table)

        for row_idx in range(2, ws.max_row + 1):
            for col_idx in (7, 8):
                ws.cell(row=row_idx, column=col_idx).number_format = 'yyyy-mm-dd'
            ws.cell(row=row_idx, column=13).number_format = '#,##0'
            for col_idx in (14, 15, 16, 17):
                ws.cell(row=row_idx, column=col_idx).number_format = '$#,##0.00'

        # 自动调整列宽，避免业务侧打开后需要手动拉宽。
        self._adjust_column_widths(ws, min_widths={
            1: 14,
            2: 12,
            3: 12,
            4: 18,
            5: 14,
            6: 30,
            7: 13,
            8: 13,
            9: 18,
            10: 18,
            11: 18,
            12: 22,
            13: 12,
            14: 18,
            15: 20,
            16: 16,
            17: 18,
        })

        self._write_rules_sheet(wb, thin_border)
        self._write_diagnostics_sheet(wb, diagnostics or [], thin_border)

        wb.save(output_path)

    def _save_st_result_from_pivot_template(
        self,
        results: List[Dict[str, Any]],
        output_path: str,
        diagnostics: List[Dict[str, Any]],
        development_style_rows: List[Dict[str, Any]],
        template_path: str,
    ) -> None:
        """Write editable Result data into the native PivotTable template."""
        sorted_results = self._sorted_result_rows(results)
        # 原生 PivotCache 依赖 Table1 的 source range；Result 行数变化时必须同步表范围。
        result_end_column = openpyxl.utils.get_column_letter(len(self.RESULT_HEADERS))
        table_ref = f"A1:{result_end_column}{max(len(sorted_results) + 1, 2)}"
        replacements = self._build_pivot_template_replacements(
            sorted_results,
            diagnostics,
            development_style_rows,
            table_ref,
            template_path,
        )
        # 旧静态 Y2Y 表方案保留供回退：默认输出跳过模板里的 Y2Y slicer。
        # skip_entries = {"xl/calcChain.xml", *self.Y2Y_SLICER_TEMPLATE_ENTRIES}
        skip_entries = {"xl/calcChain.xml"}
        if not self.preserve_native_pivots:
            # 兼容无原生 PivotTable 的回退模式时，移除旧 pivot 关系，避免 Excel 打开时报修复。
            with zipfile.ZipFile(template_path, "r") as archive:
                skip_entries.update(
                    name
                    for name in archive.namelist()
                    if name.startswith(("xl/pivotTables/", "xl/pivotCache/", "pivotCache/"))
                    and name not in self.Y2Y_NATIVE_TEMPLATE_ENTRIES
                )
        self._replace_xlsx_entries(template_path, output_path, replacements, skip_entries)

    def _build_pivot_template_replacements(
        self,
        results: List[Dict[str, Any]],
        diagnostics: List[Dict[str, Any]],
        development_style_rows: List[Dict[str, Any]],
        table_ref: str,
        template_path: str,
    ) -> Dict[str, Optional[bytes]]:
        # openpyxl 不能可靠保留/创建原生 PivotTable，这里直接替换 OOXML 片段以保留模板的数据透视表。
        with zipfile.ZipFile(template_path, "r") as archive:
            styles_xml, style_ids = self._updated_styles_xml(archive.read("xl/styles.xml"))
            if not self.preserve_native_pivots:
                return self._build_formula_template_replacements(
                    archive,
                    results,
                    diagnostics,
                    development_style_rows,
                    table_ref,
                    styles_xml,
                    style_ids,
                )
            country_rows = self._country_analysis_source_rows(results)
            ship_method_rows = self._ship_method_source_rows(results)
            s2s_rows = self._s2s_development_source_rows(results, development_style_rows)
            s2s_display_rows = self._s2s_development_analysis_display_rows(s2s_rows)
            y2y_years = self._y2y_years(results)
            include_y2y_qty_percent_chart = len(y2y_years) >= 2
            y2y_qty_percent_chart_rows = self._y2y_qty_percent_chart_source_rows(results, y2y_years)
            y2y_quantity_chart_values = self._y2y_quantity_chart_values(results, y2y_years)
            y2y_qty_percent_chart_values = self._y2y_qty_percent_chart_values(y2y_qty_percent_chart_rows)
            result_factory_shared_items = self._result_factory_shared_items(results)
            y2y_right_pivot_ref = self._y2y_right_pivot_location_ref(y2y_years)
            country_ref = f"A1:J{max(len(country_rows) + 1, 1)}"
            ship_method_ref = f"A1:I{max(len(ship_method_rows) + 1, 1)}"
            s2s_ref = f"A1:E{max(len(s2s_rows) + 1, 1)}"
            s2s_pivot_ref = f"A1:E{max(len(s2s_display_rows) + 1, 1)}"

            replacements: Dict[str, Optional[bytes]] = {
                "xl/styles.xml": styles_xml,
                "xl/worksheets/sheet3.xml": self._updated_country_summary_sheet_xml(
                    archive.read("xl/worksheets/sheet3.xml"),
                    results,
                    1,
                    "Season",
                    style_ids,
                ),
                "xl/worksheets/sheet4.xml": self._updated_country_summary_sheet_xml(
                    archive.read("xl/worksheets/sheet4.xml"),
                    results,
                    1,
                    "Year",
                    style_ids,
                ),
                "xl/worksheets/sheet7.xml": self._ship_method_analysis_sheet_xml(results, style_ids),
                "xl/worksheets/_rels/sheet3.xml.rels": self._without_pivot_table_relationship(
                    archive.read("xl/worksheets/_rels/sheet3.xml.rels")
                ),
                "xl/worksheets/_rels/sheet4.xml.rels": self._without_pivot_table_relationship(
                    archive.read("xl/worksheets/_rels/sheet4.xml.rels")
                ),
                "xl/worksheets/_rels/sheet7.xml.rels": self._without_pivot_table_relationship(
                    archive.read("xl/worksheets/_rels/sheet7.xml.rels")
                ),
                "xl/worksheets/sheet8.xml": self._development_style_qty_sheet_xml(development_style_rows, style_ids),
                "xl/worksheets/sheet9.xml": self._with_pivot_table_definition(
                    self._s2s_development_analysis_sheet_xml(s2s_rows),
                    "rId1",
                ),
                "xl/worksheets/sheet10.xml": self._result_sheet_xml(results, table_ref, style_ids),
                "xl/worksheets/sheet11.xml": self._rules_sheet_xml(),
                "xl/worksheets/sheet12.xml": self._diagnostics_sheet_xml(diagnostics),
                "xl/worksheets/sheet13.xml": self._simple_sheet_xml(
                    [
                        "Season",
                        "Years",
                        "Factory",
                        "Country Group",
                        "Quantity",
                        "Quantity % (S)",
                        "Quantity % (Y)",
                        "TMS Amount (USD)",
                        "TMS Amount % (S)",
                        "TMS Amount % (Y)",
                    ],
                    country_rows,
                    '<cols><col min="1" max="4" width="20" customWidth="1"/>'
                    '<col min="5" max="10" width="18" customWidth="1"/></cols>',
                ),
                "xl/worksheets/sheet14.xml": self._simple_sheet_xml(
                    [
                        "Factory",
                        "Years",
                        "PODD",
                        "Shipment Method",
                        "Freight Pay Method",
                        "Quantity",
                        "Quantity (%)",
                        "TMS Amount (USD)",
                        "TMS Amount (%)",
                    ],
                    ship_method_rows,
                    '<cols><col min="1" max="5" width="18" customWidth="1"/>'
                    '<col min="6" max="9" width="18" customWidth="1"/></cols>',
                ),
                "xl/worksheets/sheet15.xml": self._s2s_development_source_sheet_xml(s2s_rows),
            }
            replacements["xl/tables/table1.xml"] = self._updated_table_xml(
                archive.read("xl/tables/table1.xml"),
                table_ref,
            )
            replacements["xl/workbook.xml"] = self._updated_workbook_xml(
                archive.read("xl/workbook.xml"),
                preserve_y2y_slicer=True,
            )
            replacements["xl/_rels/workbook.xml.rels"] = self._updated_workbook_relationships(
                archive.read("xl/_rels/workbook.xml.rels"),
                preserve_y2y_slicer=True,
            )
            replacements["[Content_Types].xml"] = self._updated_content_types(
                archive.read("[Content_Types].xml"),
                include_y2y_qty_percent_chart,
                preserve_y2y_slicer=True,
            )
            replacements["xl/pivotCache/pivotCacheDefinition3.xml"] = self._pivot_cache_definition_xml(
                self.SHIP_METHOD_SOURCE_SHEET,
                ship_method_ref,
                [
                    ("Factory", "0"),
                    ("Years", "0"),
                    ("PODD", "0"),
                    ("Shipment Method", "0"),
                    ("Freight Pay Method", "0"),
                    ("Quantity", "3"),
                    ("Quantity (%)", "10"),
                    ("TMS Amount (USD)", "166"),
                    ("TMS Amount (%)", "10"),
                ],
            )
            replacements["xl/pivotCache/pivotCacheDefinition5.xml"] = self._pivot_cache_definition_xml(
                self.COUNTRY_SOURCE_SHEET,
                country_ref,
                [
                    ("Season", "0"),
                    ("Years", "0"),
                    ("Factory", "0"),
                    ("Country Group", "0"),
                    ("Quantity", "3"),
                    ("Quantity % (S)", "10"),
                    ("Quantity % (Y)", "10"),
                    ("TMS Amount (USD)", "166"),
                    ("TMS Amount % (S)", "10"),
                    ("TMS Amount % (Y)", "10"),
                ],
            )
            replacements["xl/pivotCache/pivotCacheDefinition6.xml"] = self._pivot_cache_definition_xml(
                self.S2S_SOURCE_SHEET,
                s2s_ref,
                [
                    ("Season", "0"),
                    ("Factory", "0"),
                    ("Development Style Count", "3"),
                    ("Bulk Style Count", "3"),
                    ("Bulk Qty (pcs)", "3"),
                ],
            )
            replacements["xl/pivotCache/pivotCacheRecords5.xml"] = self._empty_pivot_cache_records_xml()
            replacements["xl/pivotCache/pivotCacheRecords6.xml"] = self._empty_pivot_cache_records_xml()
            replacements["xl/pivotCache/_rels/pivotCacheDefinition5.xml.rels"] = self._pivot_cache_relationship_xml(5)
            replacements["xl/pivotCache/_rels/pivotCacheDefinition6.xml.rels"] = self._pivot_cache_relationship_xml(6)
            replacements["xl/pivotTables/pivotTable1.xml"] = self._updated_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable1.xml"),
                "279",
                [18, 7, 2],
                [-2],
                [
                    ("Quantity (Y)", 13, None, "3"),
                    ("Factory Amount (USD)", 15, None, "44"),
                    ("TMS Amount (USD)", 17, None, "44"),
                ],
                19,
            )
            replacements["xl/pivotTables/pivotTable2.xml"] = self._updated_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable2.xml"),
                "274",
                [1, 2],
                [-2],
                [
                    ("Quantity (Y)", 13, None, "3"),
                    ("Factory Amount (USD)", 15, None, "167"),
                    ("TMS Amount (USD)", 17, None, "167"),
                ],
                21,
            )
            replacements["xl/pivotTables/pivotTable3.xml"] = self._updated_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable3.xml"),
                self.COUNTRY_PIVOT_CACHE_ID,
                [0, 2],
                [3, -2],
                [
                    ("Quantity (Y)", 4, None, "3"),
                    ("Quantity Percentage (%)", 5, None, "10"),
                    ("TMS Amount (USD)", 7, None, "166"),
                    ("TMS Amount Percentage (%)", 8, None, "10"),
                ],
                10,
            )
            replacements["xl/pivotTables/pivotTable4.xml"] = self._updated_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable4.xml"),
                self.COUNTRY_PIVOT_CACHE_ID,
                [1, 2],
                [3, -2],
                [
                    ("Quantity (Y)", 4, None, "3"),
                    ("Quantity (%)", 6, None, "10"),
                    ("TMS Amount (USD)", 7, None, "166"),
                    ("TMS Amount (%)", 9, None, "10"),
                ],
                10,
            )
            replacements["xl/pivotTables/pivotTable8.xml"] = self._updated_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable8.xml"),
                "267",
                [0, 1, 2, 3],
                [-2],
                [
                    ("Quantity (Y)", 4, None, "3"),
                    ("Quantity (%)", 5, None, "10"),
                    ("TMS Amount (USD)", 6, None, "166"),
                    ("TMS Amount (%)", 7, None, "10"),
                ],
                8,
            )
            replacements["xl/pivotTables/pivotTable9.xml"] = self._updated_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable9.xml"),
                self.S2S_PIVOT_CACHE_ID,
                [0, 1],
                [-2],
                [
                    ("Development Style Count", 2, None, "3"),
                    ("Bulk Style Count", 3, None, "3"),
                    ("Bulk Qty (pcs)", 4, None, "3"),
                ],
                5,
                location_ref=s2s_pivot_ref,
            )
            replacements["xl/pivotTables/pivotTable5.xml"] = self._y2y_chart_data_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable5.xml"),
                y2y_right_pivot_ref,
            )
            replacements["xl/pivotTables/pivotTable6.xml"] = self._y2y_summary_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable6.xml")
            )
            replacements["xl/pivotTables/pivotTable7.xml"] = self._updated_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable7.xml"),
                "274",
                [2, 7],
                [-2],
                [
                    ("Quantity (Y)", 13, None, "3"),
                    ("Average Fty px (USD)", 19, None, "44"),
                    ("Factory Amount (USD)", 15, None, "44"),
                    ("Average TMS px (USD)", 20, None, "44"),
                    ("TMS Amount (USD)", 17, None, "44"),
                ],
                21,
            )
            replacements["xl/charts/chart1.xml"] = self._y2y_quantity_chart_xml(
                y2y_years,
                y2y_quantity_chart_values,
            )
            if include_y2y_qty_percent_chart:
                replacements["xl/charts/chart2.xml"] = self._y2y_qty_percent_chart_xml(
                    y2y_years,
                    y2y_qty_percent_chart_values,
                )
            else:
                replacements["xl/charts/chart2.xml"] = None
            # 旧静态 Y2Y 表方案保留供回退：sheet5 会写入静态辅助数据并移除 slicer。
            # replacements["xl/worksheets/sheet5.xml"] = self._updated_y2y_sheet_without_slicer_xml(
            #     archive.read("xl/worksheets/sheet5.xml"),
            #     y2y_qty_percent_chart_rows,
            # )
            replacements["xl/worksheets/sheet5.xml"] = self._updated_y2y_sheet_without_slicer_xml(
                archive.read("xl/worksheets/sheet5.xml"),
                [],
                preserve_slicer=True,
                style_ids=style_ids,
            )
            # 旧静态 Y2Y 表方案保留供回退：sheet5 rels 会删除 slicer 关系。
            # replacements["xl/worksheets/_rels/sheet5.xml.rels"] = (
            #     self._updated_y2y_sheet_relationships_without_slicer_xml(
            #         archive.read("xl/worksheets/_rels/sheet5.xml.rels")
            #     )
            # )
            replacements["xl/worksheets/_rels/sheet5.xml.rels"] = self._updated_y2y_sheet_relationships_without_slicer_xml(
                archive.read("xl/worksheets/_rels/sheet5.xml.rels"),
                preserve_slicer=True,
            )
            replacements["xl/slicerCaches/slicerCache1.xml"] = self._updated_y2y_slicer_cache_xml(
                archive.read("xl/slicerCaches/slicerCache1.xml"),
                result_factory_shared_items,
            )
            replacements["xl/drawings/drawing1.xml"] = self._updated_y2y_drawing_xml(
                archive.read("xl/drawings/drawing1.xml"),
                include_y2y_qty_percent_chart,
                preserve_slicer=True,
            )
            replacements["xl/drawings/_rels/drawing1.xml.rels"] = self._updated_y2y_drawing_relationships_xml(
                archive.read("xl/drawings/_rels/drawing1.xml.rels"),
                include_y2y_qty_percent_chart,
            )

            for name in archive.namelist():
                if name.startswith("xl/pivotCache/pivotCacheDefinition") and name.endswith(".xml"):
                    if name not in replacements:
                        pivot_cache_extension_id: Optional[str] = None
                        clear_pivot_cache_extension_id = False
                        if name == "xl/pivotCache/pivotCacheDefinition1.xml":
                            pivot_cache_extension_id = self.Y2Y_PIVOT_CACHE_EXTENSION_ID
                        elif name == "xl/pivotCache/pivotCacheDefinition4.xml":
                            pivot_cache_extension_id = self.RESULT_PIVOT_CACHE_EXTENSION_ID
                        replacements[name] = self._updated_pivot_cache_xml(
                            archive.read(name),
                            table_ref,
                            result_factory_shared_items,
                            pivot_cache_extension_id,
                            clear_pivot_cache_extension_id,
                        )
                elif name.startswith("xl/pivotCache/pivotCacheRecords") and name.endswith(".xml"):
                    replacements[name] = self._empty_pivot_cache_records_xml()

        return replacements

    def _build_formula_template_replacements(
        self,
        archive: zipfile.ZipFile,
        results: List[Dict[str, Any]],
        diagnostics: List[Dict[str, Any]],
        development_style_rows: List[Dict[str, Any]],
        table_ref: str,
        styles_xml: bytes,
        style_ids: Dict[str, int],
    ) -> Dict[str, Optional[bytes]]:
        """Build the Excel-compatible workbook without creating Pivot parts."""
        country_rows = self._country_analysis_source_rows(results)
        ship_method_rows = self._ship_method_source_rows(results)
        s2s_rows = self._s2s_development_source_rows(results, development_style_rows)
        y2y_years = self._y2y_years(results)
        include_y2y_qty_percent_chart = len(y2y_years) >= 2
        y2y_quantity_chart_values = self._y2y_quantity_chart_values(results, y2y_years)
        y2y_percent_rows = self._y2y_qty_percent_chart_source_rows(
            results,
            y2y_years,
        )
        y2y_qty_percent_chart_values = self._y2y_qty_percent_chart_values(y2y_percent_rows)
        # 旧静态 Y2Y 表方案保留供回退：生成 sheet5 的普通公式表，并把 Y2Y Qty % 数据写到 T/U 辅助区。
        # include_y2y_qty_percent_chart = True
        # y2y_percent_rows = self._y2y_qty_percent_chart_source_rows(
        #     results,
        #     y2y_years,
        #     include_first_year=True,
        # )
        # y2y_sheet_xml, y2y_helper_start_row = self._y2y_formula_sheet_xml(
        #     results,
        #     y2y_years,
        #     style_ids,
        # )
        y2y_helper_start_row = self.Y2Y_CHART_SOURCE_START_ROW
        y2y_right_pivot_ref = self._y2y_right_pivot_location_ref(y2y_years)
        result_factory_shared_items = self._result_factory_shared_items(results)
        factories = sorted({self._clean_text(row.get("Factory")) for row in results if self._clean_text(row.get("Factory"))})
        factory_list_end_row = len(factories) + 2

        workbook_xml = self._updated_formula_workbook_xml(
            self._updated_workbook_xml(archive.read("xl/workbook.xml")),
            factory_list_end_row,
            native_y2y=True,
        )
        workbook_relationships = self._formula_workbook_relationships_with_y2y_native(
            self._updated_workbook_relationships(
                archive.read("xl/_rels/workbook.xml.rels"),
                preserve_y2y_slicer=True,
            )
        )
        # 旧静态 Y2Y 表方案保留供回退：默认输出移除所有原生 PivotTable / Slicer 关系。
        # workbook_relationships = self._without_native_pivot_relationships(
        #     self._updated_workbook_relationships(archive.read("xl/_rels/workbook.xml.rels"))
        # )
        content_types = self._formula_content_types_with_y2y_native(
            self._updated_content_types(
                archive.read("[Content_Types].xml"),
                include_y2y_qty_percent_chart,
                preserve_y2y_slicer=True,
            )
        )
        # 旧静态 Y2Y 表方案保留供回退：默认输出移除所有原生 PivotTable / Slicer content type。
        # content_types = self._without_native_pivot_content_types(
        #     self._updated_content_types(
        #         archive.read("[Content_Types].xml"),
        #         include_y2y_qty_percent_chart,
        #     )
        # )

        replacements: Dict[str, Optional[bytes]] = {
            "xl/styles.xml": styles_xml,
            "xl/worksheets/sheet1.xml": self._monthly_formula_sheet_xml(results, style_ids),
            "xl/worksheets/sheet2.xml": self._seasonal_formula_sheet_xml(results, style_ids),
            "xl/worksheets/sheet3.xml": self._updated_country_summary_sheet_xml(
                archive.read("xl/worksheets/sheet3.xml"), results, 1, "Season", style_ids
            ),
            "xl/worksheets/sheet4.xml": self._updated_country_summary_sheet_xml(
                archive.read("xl/worksheets/sheet4.xml"), results, 1, "Year", style_ids
            ),
            # 旧静态 Y2Y 表方案保留供回退：
            # "xl/worksheets/sheet5.xml": y2y_sheet_xml,
            "xl/worksheets/sheet5.xml": self._updated_y2y_sheet_without_slicer_xml(
                archive.read("xl/worksheets/sheet5.xml"),
                [],
                preserve_slicer=True,
                style_ids=style_ids,
            ),
            "xl/worksheets/sheet6.xml": self._factory_order_formula_sheet_xml(results, style_ids),
            "xl/worksheets/sheet7.xml": self._ship_method_analysis_sheet_xml(results, style_ids),
            "xl/worksheets/sheet8.xml": self._development_style_qty_sheet_xml(development_style_rows, style_ids),
            "xl/worksheets/sheet9.xml": self._s2s_formula_analysis_sheet_xml(s2s_rows, style_ids),
            "xl/worksheets/sheet10.xml": self._result_sheet_xml(
                results,
                table_ref,
                style_ids,
                structured_formulas=True,
            ),
            "xl/worksheets/sheet11.xml": self._rules_sheet_xml(),
            "xl/worksheets/sheet12.xml": self._diagnostics_sheet_xml(diagnostics),
            "xl/worksheets/sheet13.xml": self._country_source_with_factory_list_xml(
                country_rows,
                factories,
            ),
            "xl/worksheets/sheet14.xml": self._simple_sheet_xml(
                [
                    "Factory",
                    "Years",
                    "PODD",
                    "Shipment Method",
                    "Freight Pay Method",
                    "Quantity",
                    "Quantity (%)",
                    "TMS Amount (USD)",
                    "TMS Amount (%)",
                ],
                ship_method_rows,
                '<cols><col min="1" max="5" width="18" customWidth="1"/>'
                '<col min="6" max="9" width="18" customWidth="1"/></cols>',
            ),
            "xl/worksheets/sheet15.xml": self._s2s_development_source_sheet_xml(
                s2s_rows,
                include_result_formulas=True,
            ),
            "xl/tables/table1.xml": self._updated_table_xml(
                archive.read("xl/tables/table1.xml"),
                table_ref,
                calculated_columns={
                    "Factory Amount(USD)": self._result_table_product_formula(
                        "Factory Price(USD)"
                    ),
                    "TMS Amount(USD)": self._result_table_product_formula(
                        "TMS Price(USD)"
                    ),
                },
            ),
            "xl/workbook.xml": workbook_xml,
            "xl/_rels/workbook.xml.rels": workbook_relationships,
            "[Content_Types].xml": content_types,
            "xl/charts/chart1.xml": self._y2y_bar_chart_xml(
                years=y2y_years,
                title="Y2Y Quantity",
                series_label="Quantity (Y)",
                value_offset=0,
                value_number_format="#,##0",
                value_cache=y2y_quantity_chart_values,
                start_row=y2y_helper_start_row,
            ),
            "xl/charts/chart2.xml": (
                self._y2y_line_chart_xml(
                    # 旧静态辅助区写法保留供回退：
                    # years=y2y_years,
                    # start_year_index=0,
                    # category_column="T",
                    # value_start_column="U",
                    years=y2y_years[1:],
                    title="Y2Y Qty %",
                    series_label="Y2Y - Qty",
                    value_offset=1,
                    value_number_format="0%",
                    start_year_index=1,
                    category_column=self.Y2Y_CHART_SOURCE_START_COLUMN,
                    value_cache=y2y_qty_percent_chart_values,
                    start_row=y2y_helper_start_row,
                )
                if include_y2y_qty_percent_chart
                else None
            ),
            "xl/pivotCache/pivotCacheDefinition1.xml": self._updated_pivot_cache_xml(
                archive.read("xl/pivotCache/pivotCacheDefinition1.xml"),
                table_ref,
                result_factory_shared_items,
                self.Y2Y_PIVOT_CACHE_EXTENSION_ID,
            ),
            "xl/pivotCache/pivotCacheRecords1.xml": self._empty_pivot_cache_records_xml(),
            "xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels": self._pivot_cache_relationship_xml(1),
            "xl/pivotTables/pivotTable5.xml": self._y2y_chart_data_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable5.xml"),
                y2y_right_pivot_ref,
            ),
            "xl/pivotTables/pivotTable6.xml": self._y2y_summary_pivot_table_xml(
                archive.read("xl/pivotTables/pivotTable6.xml")
            ),
            "xl/slicerCaches/slicerCache1.xml": self._updated_y2y_slicer_cache_xml(
                archive.read("xl/slicerCaches/slicerCache1.xml"),
                result_factory_shared_items,
            ),
            "xl/drawings/drawing1.xml": self._updated_y2y_drawing_xml(
                archive.read("xl/drawings/drawing1.xml"),
                include_y2y_qty_percent_chart,
                preserve_slicer=True,
            ),
            "xl/drawings/_rels/drawing1.xml.rels": self._updated_y2y_drawing_relationships_xml(
                archive.read("xl/drawings/_rels/drawing1.xml.rels"),
                include_y2y_qty_percent_chart,
            ),
        }

        for sheet_index in range(1, 10):
            relationship_name = f"xl/worksheets/_rels/sheet{sheet_index}.xml.rels"
            if relationship_name not in archive.namelist():
                continue
            relationship_xml = archive.read(relationship_name)
            if sheet_index == 5:
                # 旧静态 Y2Y 表方案保留供回退：
                # replacements[relationship_name] = self._updated_y2y_sheet_relationships_without_slicer_xml(
                #     relationship_xml
                # )
                replacements[relationship_name] = self._updated_y2y_sheet_relationships_without_slicer_xml(
                    relationship_xml,
                    preserve_slicer=True,
                )
                continue
            replacements[relationship_name] = self._without_native_pivot_relationships(relationship_xml)
        return replacements

    @staticmethod
    def _replace_xlsx_entries(
        template_path: str,
        output_path: str,
        replacements: Dict[str, Optional[bytes]],
        skip_entries: Set[str],
    ) -> None:
        output_dir = os.path.dirname(output_path) or "."
        ensure_dir(output_dir)
        temp_file = tempfile.NamedTemporaryFile(delete=False, suffix=".xlsx", dir=output_dir)
        temp_path = temp_file.name
        temp_file.close()

        try:
            with zipfile.ZipFile(template_path, "r") as source:
                source_names = set(source.namelist())
                with zipfile.ZipFile(temp_path, "w", zipfile.ZIP_DEFLATED) as target:
                    for item in source.infolist():
                        if item.filename in skip_entries:
                            continue
                        if item.filename in replacements and replacements[item.filename] is None:
                            continue
                        data = replacements.get(item.filename)
                        if data is None:
                            data = source.read(item.filename)
                        target.writestr(item, data)

                    for name, data in replacements.items():
                        if data is not None and name not in source_names and name not in skip_entries:
                            target.writestr(name, data)

            os.replace(temp_path, output_path)
        except Exception:
            if os.path.exists(temp_path):
                os.remove(temp_path)
            raise

    @staticmethod
    def _default_excel_normalize_enabled() -> bool:
        env_value = os.environ.get("TOS_SOPHIA_TINA_EXCEL_NORMALIZE")
        if env_value is not None:
            return env_value.strip().lower() in {"1", "true", "yes", "on"}
        if os.name != "nt":
            return False
        # 单元测试默认不启动桌面 Excel；真实本地报表生成可以用 Excel 重写透视缓存。
        return "unittest" not in sys.modules

    @staticmethod
    def _excel_normalize_script() -> str:
        return r"""
$ErrorActionPreference = 'Stop'
$src = $env:TOS_SOPHIA_TINA_NORMALIZE_SOURCE
$out = $env:TOS_SOPHIA_TINA_NORMALIZE_OUTPUT
$excel = $null
$workbook = $null
$y2ySheet = $null
try {
  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $excel.EnableEvents = $false
  $excel.AskToUpdateLinks = $false
  $workbook = $excel.Workbooks.Open($src, 0, $false, 5, '', '', $true, 2, '', $false, $false, $null, $false, $true, 0)
  $y2ySheet = $workbook.Worksheets.Item("Y2Y Comparison(Qtty & Value)")
  $y2ySheet.UsedRange.HorizontalAlignment = -4108
  $y2ySheet.UsedRange.VerticalAlignment = -4108
  $workbook.SaveAs($out, 51)
} finally {
  if ($workbook -ne $null) { $workbook.Close($false) | Out-Null }
  if ($y2ySheet -ne $null) { [Runtime.InteropServices.Marshal]::ReleaseComObject($y2ySheet) | Out-Null }
  if ($excel -ne $null) { $excel.Quit() | Out-Null }
  if ($workbook -ne $null) { [Runtime.InteropServices.Marshal]::ReleaseComObject($workbook) | Out-Null }
  if ($excel -ne $null) { [Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null }
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
"""

    def _normalize_generated_workbook_with_excel(self, output_path: str) -> Optional[str]:
        if not self.excel_normalize:
            return None
        if os.name != "nt":
            return None

        absolute_output_path = os.path.abspath(output_path)
        output_dir = os.path.dirname(absolute_output_path) or "."
        try:
            handle, normalized_path = tempfile.mkstemp(
                prefix="~sophia_excel_normalized_",
                suffix=".xlsx",
                dir=output_dir,
            )
            os.close(handle)
            os.remove(normalized_path)
        except OSError:
            logger.exception("Sophia/Tina Excel normalization temporary workbook creation failed")
            return "Excel 自动刷新未完成：无法创建临时工作簿，结果文件仍已生成"

        script = self._excel_normalize_script()
        env = os.environ.copy()
        env["TOS_SOPHIA_TINA_NORMALIZE_SOURCE"] = absolute_output_path
        env["TOS_SOPHIA_TINA_NORMALIZE_OUTPUT"] = normalized_path
        try:
            completed = subprocess.run(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-STA",
                    "-Command",
                    script,
                ],
                env=env,
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.TimeoutExpired):
            if os.path.exists(normalized_path):
                os.remove(normalized_path)
            logger.exception("Sophia/Tina Excel normalization process failed")
            return "Excel 自动刷新未完成，结果文件仍已生成"

        if completed.returncode != 0 or not os.path.exists(normalized_path):
            if os.path.exists(normalized_path):
                os.remove(normalized_path)
            logger.error("Sophia/Tina Excel normalization returned code %s", completed.returncode)
            return "Excel 自动刷新未完成，结果文件仍已生成"

        try:
            os.replace(normalized_path, absolute_output_path)
        except OSError:
            if os.path.exists(normalized_path):
                os.remove(normalized_path)
            logger.exception("Sophia/Tina Excel normalization output replacement failed")
            return "Excel 自动刷新未完成：无法替换结果工作簿，原结果文件仍可下载"
        return None

    def _result_sheet_xml(
        self,
        results: List[Dict[str, Any]],
        table_ref: str,
        style_ids: Dict[str, int],
        structured_formulas: bool = False,
    ) -> bytes:
        result_column_letters = {
            header: openpyxl.utils.get_column_letter(index)
            for index, header in enumerate(self.RESULT_HEADERS, 1)
        }
        rows = [self._row_xml(1, [
            self._cell_xml(1, col_idx, header, self._result_header_style(col_idx))
            for col_idx, header in enumerate(self.RESULT_HEADERS, 1)
        ], height="30", custom_height=True)]

        for row_idx, result in enumerate(results, 2):
            cells = []
            for col_idx, header in enumerate(self.RESULT_HEADERS, 1):
                style_id = self._result_data_style(col_idx)
                if header == "Factory Price(USD)" and result.get("_factory_price_conflict"):
                    style_id = style_ids["factory_price_conflict"]
                if header == "Factory Amount(USD)":
                    cells.append(
                        self._cell_xml(
                            row_idx,
                            col_idx,
                            result.get("_factory_amount_value"),
                            style_id,
                            formula=(
                                self._result_table_product_formula("Factory Price(USD)")
                                if structured_formulas
                                else (
                                    f"{result_column_letters['Factory Price(USD)']}{row_idx}*"
                                    f"{result_column_letters['Quantity']}{row_idx}"
                                )
                            ),
                        )
                    )
                elif header == "TMS Amount(USD)":
                    cells.append(
                        self._cell_xml(
                            row_idx,
                            col_idx,
                            result.get("_tms_amount_value"),
                            style_id,
                            formula=(
                                self._result_table_product_formula("TMS Price(USD)")
                                if structured_formulas
                                else (
                                    f"{result_column_letters['TMS Price(USD)']}{row_idx}*"
                                    f"{result_column_letters['Quantity']}{row_idx}"
                                )
                            ),
                        )
                    )
                elif header in {"CRD", "PODD"}:
                    # 日期写成 Excel serial，PivotTable 和筛选器才能按日期而不是文本排序。
                    cells.append(self._date_cell_xml(row_idx, col_idx, result.get(header), style_id))
                else:
                    cells.append(self._cell_xml(row_idx, col_idx, result.get(header), style_id))
            rows.append(self._row_xml(row_idx, cells, height="20.1", custom_height=True))

        dimension = table_ref
        sheet_data = "".join(rows)
        columns_xml = (
            '<cols>'
            '<col min="1" max="1" width="15" customWidth="1"/>'
            '<col min="2" max="3" width="12" customWidth="1"/>'
            '<col min="4" max="4" width="18.42578125" customWidth="1"/>'
            '<col min="5" max="5" width="16.7109375" customWidth="1"/>'
            '<col min="6" max="6" width="31" customWidth="1"/>'
            '<col min="7" max="8" width="21" customWidth="1"/>'
            '<col min="9" max="9" width="23.28515625" customWidth="1"/>'
            '<col min="10" max="12" width="22" customWidth="1"/>'
            '<col min="13" max="13" width="23.42578125" customWidth="1"/>'
            '<col min="14" max="14" width="12" customWidth="1"/>'
            '<col min="15" max="18" width="18" customWidth="1"/>'
            '</cols>'
        )
        return self._worksheet_xml(
            dimension,
            sheet_data,
            columns_xml,
            freeze_panes=True,
            table_rel_id="rId2",
        )

    @staticmethod
    def _result_table_product_formula(price_column: str) -> str:
        return (
            f"Table1[[#This Row],[{price_column}]]*"
            "Table1[[#This Row],[Quantity]]"
        )

    def _rules_sheet_xml(self) -> bytes:
        rows = [
            ["Field", "Source / Rule"],
            ["Pack", "Factory Price Pack; match by Working Number + Season, then matched Factory Price record Pack, with Working Number fallback when unique."],
            ["Season", "TMS Price Season (M), matched by Working Number (M) + Article Number (A)."],
            ["Factory", "Allocation Factory PO -> Allocation overrides TMS Factory when provided."],
            ["Working Number", "Released / Unreleased Working Number."],
            ["Article Number", "Released / Unreleased Article Number."],
            ["Article Name", "Released / Unreleased Article Description."],
            ["CRD", "Released / Unreleased Customer Request Date (CRD)."],
            ["PODD", "Shipment Method po_delivery_date when split; otherwise Released / Unreleased PODD."],
            ["Gps Customer Number", "Released / Unreleased Gps Customer Number."],
            ["Country/Region", "Released / Unreleased Country/Region."],
            ["Shipment Method", "Shipment Method shippinginstruction_desc when split; otherwise TMS shipment field."],
            ["Freight Pay Method", "Released / Unreleased Freight Pay Method."],
            ["Marketing Forecast(M)", "TMS Price Marketing Forecast (M)."],
            ["Quantity", "Shipment Method pord_order_qty when single-combo split; otherwise TMS Ordered Quantity."],
            ["Factory Price(USD)", "Factory Price by Season + Working Number + Factory, fallback to Working Number + Factory; when multiple prices exist, keep the first matched value and highlight it."],
            ["Factory Amount(USD)", "Excel formula: Factory Price(USD) * Quantity."],
            ["TMS Price(USD)", "TMS Price Intl. FOB (C), priority Final > P2 > P1 > PREC; Factory Price TMS Price fallback."],
            ["TMS Amount(USD)", "Excel formula: TMS Price(USD) * Quantity."],
        ]
        sheet_rows = []
        for row_idx, row in enumerate(rows, 1):
            style_id = 4 if row_idx == 1 else 5
            cells = [self._cell_xml(row_idx, col_idx, value, style_id) for col_idx, value in enumerate(row, 1)]
            sheet_rows.append(self._row_xml(row_idx, cells))

        return self._worksheet_xml(
            f"A1:B{len(rows)}",
            "".join(sheet_rows),
            '<cols><col min="1" max="1" width="24" customWidth="1"/>'
            '<col min="2" max="2" width="96" customWidth="1"/></cols>',
            freeze_panes=True,
            auto_filter_ref=f"A1:B{len(rows)}",
        )

    def _diagnostics_sheet_xml(self, diagnostics: List[Dict[str, Any]]) -> bytes:
        rows: List[List[Any]] = [["Level", "Type", "Key", "Message"]]
        if diagnostics:
            rows.extend(
                [
                    [
                        item.get("level", "WARN"),
                        item.get("type", ""),
                        item.get("key", ""),
                        item.get("message", ""),
                    ]
                    for item in diagnostics
                ]
            )
        else:
            rows.append(["INFO", "OK", "", "No diagnostics."])

        sheet_rows = []
        for row_idx, row in enumerate(rows, 1):
            style_id = 4 if row_idx == 1 else 5
            cells = [self._cell_xml(row_idx, col_idx, value, style_id) for col_idx, value in enumerate(row, 1)]
            sheet_rows.append(self._row_xml(row_idx, cells, height="30" if row_idx > 1 else None))

        return self._worksheet_xml(
            f"A1:D{len(rows)}",
            "".join(sheet_rows),
            '<cols><col min="1" max="1" width="12" customWidth="1"/>'
            '<col min="2" max="2" width="24" customWidth="1"/>'
            '<col min="3" max="3" width="42" customWidth="1"/>'
            '<col min="4" max="4" width="90" customWidth="1"/></cols>',
            freeze_panes=True,
            auto_filter_ref=f"A1:D{len(rows)}",
        )

    def _development_style_qty_sheet_xml(
        self,
        development_style_rows: List[Dict[str, Any]],
        style_ids: Optional[Dict[str, int]] = None,
    ) -> bytes:
        text_style_id = self._style_id(style_ids, "formula_text", 5)
        quantity_style_id = self._style_id(style_ids, "formula_quantity", text_style_id)
        return self._simple_sheet_xml(
            ["Season", "Factory", "Development Style Count"],
            self._development_style_qty_rows(development_style_rows),
            '<cols><col min="1" max="2" width="18" customWidth="1"/>'
            '<col min="3" max="3" width="26" customWidth="1"/></cols>',
            data_style_ids=[text_style_id, text_style_id, quantity_style_id],
        )

    def _s2s_development_source_sheet_xml(
        self,
        source_rows: List[List[Any]],
        include_result_formulas: bool = False,
    ) -> bytes:
        headers = ["Season", "Factory", "Development Style Count", "Bulk Style Count", "Bulk Qty (pcs)"]
        sheet_rows = [
            self._row_xml(
                1,
                [self._cell_xml(1, col_idx, header, 4) for col_idx, header in enumerate(headers, 1)],
            )
        ]
        for row_idx, row in enumerate(source_rows, 2):
            cells = [
                self._cell_xml(row_idx, 1, row[0], 5),
                self._cell_xml(row_idx, 2, row[1], 5),
                self._cell_xml(
                    row_idx,
                    3,
                    row[2],
                    5,
                    formula=self._s2s_development_count_formula(row_idx),
                ),
                self._cell_xml(
                    row_idx,
                    4,
                    row[3],
                    5,
                    formula=None,
                ),
                self._cell_xml(
                    row_idx,
                    5,
                    row[4],
                    5,
                    formula=(
                        self._table_sumifs_formula(
                            "Quantity",
                            [
                                ("Season", self._excel_formula_string(self._clean_text(row[0]))),
                                ("Factory", self._excel_formula_string(self._clean_text(row[1]))),
                            ],
                        )
                        if include_result_formulas
                        else None
                    ),
                ),
            ]
            sheet_rows.append(self._row_xml(row_idx, cells))

        end_row = max(len(source_rows) + 1, 1)
        return self._worksheet_xml(
            f"A1:E{end_row}",
            "".join(sheet_rows),
            '<cols><col min="1" max="2" width="18" customWidth="1"/>'
            '<col min="3" max="5" width="24" customWidth="1"/></cols>',
            freeze_panes=True,
            auto_filter_ref=f"A1:E{end_row}",
        )

    @staticmethod
    def _s2s_development_count_formula(row_idx: int) -> str:
        sumifs_formula = (
            "SUMIFS('Development Style Qty'!$C:$C,"
            f"'Development Style Qty'!$A:$A,A{row_idx},"
            f"'Development Style Qty'!$B:$B,B{row_idx})"
        )
        return f'IF({sumifs_formula}=0,"",{sumifs_formula})'

    @staticmethod
    def _blank_if_zero_formula(formula: str) -> str:
        return f'IF({formula}=0,"",{formula})'

    def _simple_sheet_xml(
        self,
        headers: List[str],
        rows: List[List[Any]],
        columns_xml: str,
        data_style_ids: Optional[List[int]] = None,
    ) -> bytes:
        sheet_rows = [
            self._row_xml(
                1,
                [self._cell_xml(1, col_idx, header, 4) for col_idx, header in enumerate(headers, 1)],
            )
        ]
        for row_idx, row in enumerate(rows, 2):
            cells = [
                self._cell_xml(
                    row_idx,
                    col_idx,
                    value,
                    data_style_ids[col_idx - 1]
                    if data_style_ids and col_idx <= len(data_style_ids)
                    else 5,
                )
                for col_idx, value in enumerate(row, 1)
            ]
            sheet_rows.append(self._row_xml(row_idx, cells))

        end_column = openpyxl.utils.get_column_letter(len(headers))
        end_row = max(len(rows) + 1, 1)
        return self._worksheet_xml(
            f"A1:{end_column}{end_row}",
            "".join(sheet_rows),
            columns_xml,
            freeze_panes=True,
            auto_filter_ref=f"A1:{end_column}{end_row}",
        )

    def _formula_rows_sheet_xml(
        self,
        headers: List[str],
        rows: List[Dict[str, Any]],
        columns_xml: str,
    ) -> bytes:
        sheet_rows = [
            self._row_xml(
                1,
                [self._cell_xml(1, col_idx, header, 4) for col_idx, header in enumerate(headers, 1)],
            )
        ]
        for row_idx, row in enumerate(rows, 2):
            values = row["values"]
            formulas = row["formulas"]
            row_style_ids = row["style_ids"]
            cells = [
                self._cell_xml(
                    row_idx,
                    col_idx,
                    value,
                    row_style_ids[col_idx - 1],
                    formula=formulas[col_idx - 1],
                )
                for col_idx, value in enumerate(values, 1)
            ]
            sheet_rows.append(self._row_xml(row_idx, cells))

        end_column = openpyxl.utils.get_column_letter(len(headers))
        end_row = max(len(rows) + 1, 1)
        dimension = f"A1:{end_column}{end_row}"
        return self._worksheet_xml(
            dimension,
            "".join(sheet_rows),
            columns_xml,
            freeze_panes=True,
            auto_filter_ref=dimension,
        )

    def _formula_detail_style_ids(
        self,
        column_count: int,
        currency_columns: Set[int],
        percent_columns: Optional[Set[int]] = None,
        quantity_columns: Optional[Set[int]] = None,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> List[int]:
        percent_columns = percent_columns or set()
        quantity_columns = quantity_columns or set()
        text_style = self._style_id(style_ids, "formula_text", self.COUNTRY_SUMMARY_TEXT_STYLE)
        quantity_style = self._style_id(style_ids, "formula_quantity", text_style)
        percent_style = self._style_id(style_ids, "formula_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE)
        currency_style = self._style_id(style_ids, "formula_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE)
        return [
            percent_style
            if column_index in percent_columns
            else currency_style
            if column_index in currency_columns
            else quantity_style
            if column_index in quantity_columns
            else text_style
            for column_index in range(1, column_count + 1)
        ]

    def _formula_total_style_ids(
        self,
        column_count: int,
        currency_columns: Set[int],
        style_ids: Dict[str, int],
        percent_columns: Optional[Set[int]] = None,
        quantity_columns: Optional[Set[int]] = None,
    ) -> List[int]:
        percent_columns = percent_columns or set()
        quantity_columns = quantity_columns or set()
        text_style = self._style_id(
            style_ids,
            "formula_total_text",
            self._style_id(style_ids, "ship_method_total_text", self.COUNTRY_SUMMARY_TEXT_STYLE),
        )
        quantity_style = self._style_id(style_ids, "formula_total_quantity", text_style)
        percent_style = self._style_id(
            style_ids,
            "formula_total_percent",
            self._style_id(style_ids, "ship_method_total_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE),
        )
        currency_style = self._style_id(
            style_ids,
            "formula_total_currency",
            self._style_id(style_ids, "ship_method_total_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE),
        )
        return [
            percent_style
            if column_index in percent_columns
            else currency_style
            if column_index in currency_columns
            else quantity_style
            if column_index in quantity_columns
            else text_style
            for column_index in range(1, column_count + 1)
        ]

    def _formula_group_total_style_ids(
        self,
        column_count: int,
        currency_columns: Set[int],
        style_ids: Dict[str, int],
        percent_columns: Optional[Set[int]] = None,
        quantity_columns: Optional[Set[int]] = None,
    ) -> List[int]:
        percent_columns = percent_columns or set()
        quantity_columns = quantity_columns or set()
        text_style = self._style_id(
            style_ids,
            "formula_group_total_text",
            self._style_id(style_ids, "formula_total_text", self.COUNTRY_SUMMARY_TEXT_STYLE),
        )
        quantity_style = self._style_id(style_ids, "formula_group_total_quantity", text_style)
        percent_style = self._style_id(
            style_ids,
            "formula_group_total_percent",
            self._style_id(style_ids, "formula_total_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE),
        )
        currency_style = self._style_id(
            style_ids,
            "formula_group_total_currency",
            self._style_id(style_ids, "formula_total_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE),
        )
        return [
            percent_style
            if column_index in percent_columns
            else currency_style
            if column_index in currency_columns
            else quantity_style
            if column_index in quantity_columns
            else text_style
            for column_index in range(1, column_count + 1)
        ]

    @staticmethod
    def _table_sumifs_formula(metric_header: str, criteria: List[Tuple[str, str]]) -> str:
        arguments = [f"Table1[{metric_header}]"]
        for criteria_header, criteria_value in criteria:
            arguments.extend([f"Table1[{criteria_header}]", criteria_value])
        return f"SUMIFS({','.join(arguments)})"

    @staticmethod
    def _table_sum_formula(metric_header: str) -> str:
        return f"SUM(Table1[{metric_header}])"

    def _period_date_criteria(self, year: int, month: Optional[int] = None) -> List[Tuple[str, str]]:
        start_month = month or 1
        if month is None:
            end_formula = f'"<"&DATE({year + 1},1,1)'
        else:
            end_formula = f'"<"&EDATE(DATE({year},{month},1),1)'
        return [
            ("PODD", f'">="&DATE({year},{start_month},1)'),
            ("PODD", end_formula),
        ]

    def _monthly_formula_sheet_xml(
        self,
        results: List[Dict[str, Any]],
        style_ids: Dict[str, int],
    ) -> bytes:
        groups: Dict[Tuple[int, int, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        month_totals: Dict[Tuple[int, int], Dict[str, float]] = defaultdict(self._empty_metrics)
        for result in results:
            podd = self._to_datetime(result.get("PODD"))
            if podd is None:
                continue
            factory = self._clean_text(result.get("Factory"))
            self._add_metrics(groups[(podd.year, podd.month, factory)], result)
            self._add_metrics(month_totals[(podd.year, podd.month)], result)

        rows: List[Dict[str, Any]] = []
        detail_styles = self._formula_detail_style_ids(6, {5, 6}, quantity_columns={4}, style_ids=style_ids)
        total_styles = self._formula_total_style_ids(6, {5, 6}, style_ids, quantity_columns={4})
        monthly_total_styles = [detail_styles[0], *total_styles[1:]]
        yearly_total_styles = self._monthly_year_total_style_ids(style_ids)
        years = sorted({year for year, _month in month_totals})
        for year in years:
            year_total = self._empty_metrics()
            for group_year, month in sorted(month_totals, key=self._year_month_sort_key):
                if group_year != year:
                    continue
                month_total_metrics = month_totals[(group_year, month)]
                for metric_name in ("quantity", "factory_amount", "tms_amount"):
                    year_total[metric_name] += month_total_metrics[metric_name]
                factories = sorted(
                    factory
                    for group_factory_year, group_month, factory in groups
                    if group_factory_year == year and group_month == month
                )
                for factory_index, factory in enumerate(factories):
                    metrics = groups[(year, month, factory)]
                    criteria = [
                        *self._period_date_criteria(year, month),
                        ("Factory", self._excel_formula_string(factory)),
                    ]
                    rows.append({
                        "values": [
                            year,
                            datetime(2000, month, 1).strftime("%b"),
                            factory,
                            metrics["quantity"],
                            metrics["factory_amount"],
                            metrics["tms_amount"],
                        ],
                        "formulas": [
                            None,
                            None,
                            None,
                            self._table_sumifs_formula("Quantity", criteria),
                            self._table_sumifs_formula("Factory Amount(USD)", criteria),
                            self._table_sumifs_formula("TMS Amount(USD)", criteria),
                        ],
                        "style_ids": detail_styles,
                    })
                totals = month_totals[(year, month)]
                month_criteria = self._period_date_criteria(year, month)
                rows.append({
                    "values": [
                        year,
                        f"{datetime(2000, month, 1).strftime('%b')} Total",
                        None,
                        totals["quantity"],
                        totals["factory_amount"],
                        totals["tms_amount"],
                    ],
                    "formulas": [
                        None,
                        None,
                        None,
                        self._table_sumifs_formula("Quantity", month_criteria),
                        self._table_sumifs_formula("Factory Amount(USD)", month_criteria),
                        self._table_sumifs_formula("TMS Amount(USD)", month_criteria),
                    ],
                    "style_ids": monthly_total_styles,
                })
            year_criteria = self._period_date_criteria(year)
            rows.append({
                "values": [
                    f"{year} Total",
                    None,
                    None,
                    year_total["quantity"],
                    year_total["factory_amount"],
                    year_total["tms_amount"],
                ],
                "formulas": [
                    None,
                    None,
                    None,
                    self._table_sumifs_formula("Quantity", year_criteria),
                    self._table_sumifs_formula("Factory Amount(USD)", year_criteria),
                    self._table_sumifs_formula("TMS Amount(USD)", year_criteria),
                ],
                "style_ids": yearly_total_styles,
            })

        return self._formula_rows_sheet_xml(
            ["Years", "PODD", "Factory", "Quantity (Y)", "Factory Amount (USD)", "TMS Amount (USD)"],
            rows,
            '<cols><col min="1" max="3" width="18" customWidth="1"/>'
            '<col min="4" max="6" width="22" customWidth="1"/></cols>',
        )

    def _monthly_year_total_style_ids(self, style_ids: Dict[str, int]) -> List[int]:
        text_style = self._style_id(style_ids, "monthly_year_total_text", self.COUNTRY_SUMMARY_TEXT_STYLE)
        quantity_style = self._style_id(style_ids, "monthly_year_total_quantity", text_style)
        currency_style = self._style_id(style_ids, "monthly_year_total_currency", text_style)
        return [text_style, text_style, text_style, quantity_style, currency_style, currency_style]

    def _seasonal_formula_sheet_xml(
        self,
        results: List[Dict[str, Any]],
        style_ids: Dict[str, int],
        ) -> bytes:
        groups: Dict[Tuple[str, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        season_totals: Dict[str, Dict[str, float]] = defaultdict(self._empty_metrics)
        for result in results:
            season = self._clean_text(result.get("Season"))
            factory = self._clean_text(result.get("Factory"))
            self._add_metrics(groups[(season, factory)], result)
            self._add_metrics(season_totals[season], result)

        rows: List[Dict[str, Any]] = []
        detail_styles = self._formula_detail_style_ids(5, {4, 5}, quantity_columns={3}, style_ids=style_ids)
        total_styles = self._formula_total_style_ids(5, {4, 5}, style_ids, quantity_columns={3})
        for season in sorted(season_totals, key=self._season_sort_key):
            season_label = season or "(blank)"
            factories = sorted(factory for group_season, factory in groups if group_season == season)
            for factory_index, factory in enumerate(factories):
                metrics = groups[(season, factory)]
                criteria = [
                    ("Season", self._excel_formula_string(season)),
                    ("Factory", self._excel_formula_string(factory)),
                ]
                rows.append({
                    "values": [
                        season_label,
                        factory,
                        metrics["quantity"],
                        metrics["factory_amount"],
                        metrics["tms_amount"],
                    ],
                    "formulas": [
                        None,
                        None,
                        self._table_sumifs_formula("Quantity", criteria),
                        self._table_sumifs_formula("Factory Amount(USD)", criteria),
                        self._table_sumifs_formula("TMS Amount(USD)", criteria),
                    ],
                    "style_ids": detail_styles,
                })
            totals = season_totals[season]
            season_criteria = [("Season", self._excel_formula_string(season))]
            rows.append({
                "values": [
                    f"{season_label} Total",
                    None,
                    totals["quantity"],
                    totals["factory_amount"],
                    totals["tms_amount"],
                ],
                "formulas": [
                    None,
                    None,
                    self._table_sumifs_formula("Quantity", season_criteria),
                    self._table_sumifs_formula("Factory Amount(USD)", season_criteria),
                    self._table_sumifs_formula("TMS Amount(USD)", season_criteria),
                ],
                "style_ids": total_styles,
            })
        return self._formula_rows_sheet_xml(
            ["Season", "Factory", "Quantity (Y)", "Factory Amount (USD)", "TMS Amount (USD)"],
            rows,
            '<cols><col min="1" max="2" width="18" customWidth="1"/>'
            '<col min="3" max="5" width="22" customWidth="1"/></cols>',
        )

    def _factory_order_formula_sheet_xml(
        self,
        results: List[Dict[str, Any]],
        style_ids: Dict[str, int],
        ) -> bytes:
        factory_totals: Dict[str, Dict[str, float]] = defaultdict(self._empty_metrics)
        year_totals: Dict[Tuple[str, int], Dict[str, float]] = defaultdict(self._empty_metrics)
        for result in results:
            podd = self._to_datetime(result.get("PODD"))
            if podd is None:
                continue
            factory = self._clean_text(result.get("Factory"))
            self._add_metrics(factory_totals[factory], result)
            self._add_metrics(year_totals[(factory, podd.year)], result)

        rows: List[Dict[str, Any]] = []
        detail_styles = self._formula_detail_style_ids(6, {3, 4, 5, 6}, quantity_columns={2}, style_ids=style_ids)
        total_styles = self._formula_total_style_ids(6, {3, 4, 5, 6}, style_ids, quantity_columns={2})
        for factory in sorted(factory_totals):
            metrics = factory_totals[factory]
            row_index = len(rows) + 2
            criteria = [("Factory", self._excel_formula_string(factory))]
            rows.append({
                "values": [
                    factory,
                    metrics["quantity"],
                    metrics["factory_amount"] / metrics["quantity"] if metrics["quantity"] else 0,
                    metrics["factory_amount"],
                    metrics["tms_amount"] / metrics["quantity"] if metrics["quantity"] else 0,
                    metrics["tms_amount"],
                ],
                "formulas": [
                    None,
                    self._table_sumifs_formula("Quantity", criteria),
                    f"IFERROR(D{row_index}/B{row_index},0)",
                    self._table_sumifs_formula("Factory Amount(USD)", criteria),
                    f"IFERROR(F{row_index}/B{row_index},0)",
                    self._table_sumifs_formula("TMS Amount(USD)", criteria),
                ],
                "style_ids": total_styles,
            })
            for year in sorted(group_year for group_factory, group_year in year_totals if group_factory == factory):
                metrics = year_totals[(factory, year)]
                row_index = len(rows) + 2
                year_criteria = [
                    ("Factory", self._excel_formula_string(factory)),
                    *self._period_date_criteria(year),
                ]
                rows.append({
                    "values": [
                        year,
                        metrics["quantity"],
                        metrics["factory_amount"] / metrics["quantity"] if metrics["quantity"] else 0,
                        metrics["factory_amount"],
                        metrics["tms_amount"] / metrics["quantity"] if metrics["quantity"] else 0,
                        metrics["tms_amount"],
                    ],
                    "formulas": [
                        None,
                        self._table_sumifs_formula("Quantity", year_criteria),
                        f"IFERROR(D{row_index}/B{row_index},0)",
                        self._table_sumifs_formula("Factory Amount(USD)", year_criteria),
                        f"IFERROR(F{row_index}/B{row_index},0)",
                        self._table_sumifs_formula("TMS Amount(USD)", year_criteria),
                    ],
                    "style_ids": detail_styles,
                })
        return self._formula_rows_sheet_xml(
            [
                "Row Labels",
                "Quantity (Y)",
                "Average Fty px (USD)",
                "Factory Amount (USD)",
                "Average TMS px (USD)",
                "TMS Amount (USD)",
            ],
            rows,
            '<cols><col min="1" max="1" width="20" customWidth="1"/>'
            '<col min="2" max="6" width="22" customWidth="1"/></cols>',
        )

    def _s2s_formula_analysis_sheet_xml(
        self,
        source_rows: List[List[Any]],
        style_ids: Dict[str, int],
    ) -> bytes:
        return self._formula_rows_sheet_xml(
            ["Season", "Factory", "Development Style Count", "Bulk Style Count", "Bulk Qty (pcs)"],
            self._s2s_development_formula_rows(source_rows, style_ids),
            '<cols><col min="1" max="2" width="18" customWidth="1"/>'
            '<col min="3" max="5" width="24" customWidth="1"/></cols>',
        )

    def _s2s_development_formula_rows(
        self,
        source_rows: List[List[Any]],
        style_ids: Optional[Dict[str, int]] = None,
    ) -> List[Dict[str, Any]]:
        grouped: Dict[str, List[List[Any]]] = defaultdict(list)
        for source_row in source_rows:
            if len(source_row) >= 5:
                grouped[self._clean_text(source_row[0])].append(source_row)

        rows: List[Dict[str, Any]] = []
        detail_styles = self._formula_detail_style_ids(5, set(), quantity_columns={3, 4, 5}, style_ids=style_ids)
        total_styles = self._formula_total_style_ids(5, set(), style_ids, quantity_columns={3, 4, 5})
        grand_total_styles = self._formula_group_total_style_ids(5, set(), style_ids, quantity_columns={3, 4, 5})
        season_total_rows: List[int] = []
        for season in sorted(grouped, key=self._season_sort_key):
            season_label = season or "(blank)"
            detail_start_row = len(rows) + 2
            season_bulk_count = 0
            season_bulk_quantity = 0.0
            for factory_index, source_row in enumerate(
                sorted(grouped[season], key=lambda item: self._clean_text(item[1]))
            ):
                factory = self._clean_text(source_row[1])
                bulk_count = int(self._optional_float(source_row[3]) or 0)
                bulk_quantity = self._optional_float(source_row[4]) or 0.0
                detail_row_index = len(rows) + 2
                rows.append({
                    "values": [
                        season_label,
                        factory,
                        source_row[2],
                        bulk_count,
                        bulk_quantity,
                    ],
                    "formulas": [
                        None,
                        None,
                        self._s2s_development_count_formula(detail_row_index),
                        None,
                        self._table_sumifs_formula(
                            "Quantity",
                            [
                                ("Season", self._excel_formula_string(season)),
                                ("Factory", self._excel_formula_string(factory)),
                            ],
                        ),
                    ],
                    "style_ids": detail_styles,
                })
                season_bulk_count += bulk_count
                season_bulk_quantity += bulk_quantity
            detail_end_row = len(rows) + 1
            season_total_row = len(rows) + 2
            season_total_rows.append(season_total_row)
            rows.append({
                "values": [
                    f"{season_label} Total",
                    None,
                    None,
                    season_bulk_count,
                    season_bulk_quantity,
                ],
                "formulas": [
                    None,
                    None,
                    self._blank_if_zero_formula(f"SUM(C{detail_start_row}:C{detail_end_row})"),
                    f"SUM(D{detail_start_row}:D{detail_end_row})",
                    f"SUM(E{detail_start_row}:E{detail_end_row})",
                ],
                "style_ids": total_styles,
            })

        if season_total_rows:
            rows.append({
                "values": [
                    "Grand Total",
                    None,
                    None,
                    sum(int(self._optional_float(row[3]) or 0) for row in source_rows),
                    sum(self._optional_float(row[4]) or 0.0 for row in source_rows),
                ],
                "formulas": [
                    None,
                    None,
                    self._blank_if_zero_formula(f"SUM({','.join(f'C{row}' for row in season_total_rows)})"),
                    f"SUM({','.join(f'D{row}' for row in season_total_rows)})",
                    f"SUM({','.join(f'E{row}' for row in season_total_rows)})",
                ],
                "style_ids": grand_total_styles,
            })
        return rows

    def _s2s_development_formula(self, season: str, factory: str) -> str:
        return (
            "SUMIFS('Development Style Qty'!$C:$C,"
            f"'Development Style Qty'!$A:$A,{self._excel_formula_string(season)},"
            f"'Development Style Qty'!$B:$B,{self._excel_formula_string(factory)})"
        )

    def _s2s_distinct_working_formula(self, season: str, factory: str) -> str:
        season_value = self._excel_formula_string(season)
        factory_value = self._excel_formula_string(factory)
        return (
            "IFERROR(SUMPRODUCT("
            f"(Table1[Season]={season_value})*"
            f"(Table1[Factory]={factory_value})*"
            '(Table1[Working Number]<>"")/'
            "COUNTIFS(Table1[Season],Table1[Season],"
            "Table1[Factory],Table1[Factory],"
            "Table1[Working Number],Table1[Working Number])),0)"
        )

    def _country_source_with_factory_list_xml(
        self,
        country_rows: List[List[Any]],
        factories: List[str],
    ) -> bytes:
        headers = [
            "Season",
            "Years",
            "Factory",
            "Country Group",
            "Quantity",
            "Quantity % (S)",
            "Quantity % (Y)",
            "TMS Amount (USD)",
            "TMS Amount % (S)",
            "TMS Amount % (Y)",
            "",
            "Factory Filter",
        ]
        factory_values = ["All", *factories]
        row_count = max(len(country_rows), len(factory_values))
        sheet_rows = [
            self._row_xml(
                1,
                [self._cell_xml(1, col_idx, header, 4) for col_idx, header in enumerate(headers, 1)],
            )
        ]
        for row_offset in range(row_count):
            row_index = row_offset + 2
            values = list(country_rows[row_offset]) if row_offset < len(country_rows) else [None] * 10
            values.extend([None, factory_values[row_offset] if row_offset < len(factory_values) else None])
            sheet_rows.append(self._row_xml(
                row_index,
                [self._cell_xml(row_index, col_idx, value, 5) for col_idx, value in enumerate(values, 1)],
            ))
        end_row = max(row_count + 1, 1)
        return self._worksheet_xml(
            f"A1:L{end_row}",
            "".join(sheet_rows),
            '<cols><col min="1" max="4" width="20" customWidth="1"/>'
            '<col min="5" max="10" width="18" customWidth="1"/>'
            '<col min="11" max="11" width="3" customWidth="1"/>'
            '<col min="12" max="12" width="20" customWidth="1"/></cols>',
            freeze_panes=True,
            auto_filter_ref=f"A1:L{end_row}",
        )

    def _y2y_formula_sheet_xml(
        self,
        results: List[Dict[str, Any]],
        years: List[int],
        style_ids: Optional[Dict[str, int]] = None,
    ) -> Tuple[bytes, int]:
        """生成 Y2Y 公式工作表 XML，并返回辅助指标区域的起始行。

        此处保留原生 OpenXML 写入路径，以同时维持命名范围、数据验证、绘图关系
        与公式单元格；可见汇总表和图表辅助指标区不能退化为静态值表。
        """
        monthly_metrics: Dict[Tuple[int, int], Dict[str, float]] = defaultdict(self._empty_metrics)
        yearly_metrics: Dict[int, Dict[str, float]] = defaultdict(self._empty_metrics)
        grand_total = self._empty_metrics()
        for result in results:
            podd = self._to_datetime(result.get("PODD"))
            if podd is None:
                continue
            self._add_metrics(monthly_metrics[(podd.year, podd.month)], result)
            self._add_metrics(yearly_metrics[podd.year], result)
            self._add_metrics(grand_total, result)

        headers = ["Years", "PODD", "Quantity (Y)", "Y2Y - Qty", "TMS Amount (USD)", "Y2Y - Amount"]
        text_style = self._style_id(style_ids, "formula_text", self.COUNTRY_SUMMARY_TEXT_STYLE)
        quantity_style = self._style_id(style_ids, "formula_quantity", text_style)
        percent_style = self._style_id(style_ids, "formula_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE)
        currency_style = self._style_id(style_ids, "formula_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE)
        total_styles = self._formula_total_style_ids(
            6,
            {5},
            style_ids or {
                "ship_method_total_text": self.COUNTRY_SUMMARY_TEXT_STYLE,
                "ship_method_total_percent": self.COUNTRY_SUMMARY_PERCENT_STYLE,
                "ship_method_total_currency": self.COUNTRY_SUMMARY_CURRENCY_STYLE,
            },
            {4, 6},
            {3},
        )
        # A:F 是用户可见的按年、月汇总表，单元格公式继续引用 Result 中的筛选结果。
        sheet_rows = [
            self._row_xml(
                1,
                [self._cell_xml(1, col_idx, header, 4) for col_idx, header in enumerate(headers, 1)],
            )
        ]
        row_index = 2
        for year in years:
            months = sorted(month for group_year, month in monthly_metrics if group_year == year)
            for month_index, month in enumerate(months):
                metrics = monthly_metrics[(year, month)]
                quantity_formula = self._y2y_filtered_sum_formula("Quantity", year, month)
                amount_formula = self._y2y_filtered_sum_formula("TMS Amount(USD)", year, month)
                previous_quantity_formula = self._y2y_filtered_sum_formula("Quantity", year - 1, month)
                previous_amount_formula = self._y2y_filtered_sum_formula("TMS Amount(USD)", year - 1, month)
                previous_metrics = monthly_metrics.get((year - 1, month))
                quantity_y2y = (
                    (metrics["quantity"] - previous_metrics["quantity"]) / previous_metrics["quantity"]
                    if previous_metrics and previous_metrics["quantity"]
                    else None
                )
                amount_y2y = (
                    (metrics["tms_amount"] - previous_metrics["tms_amount"]) / previous_metrics["tms_amount"]
                    if previous_metrics and previous_metrics["tms_amount"]
                    else None
                )
                cells = [
                    self._cell_xml(row_index, 1, year, text_style),
                    self._cell_xml(row_index, 2, datetime(2000, month, 1).strftime("%b"), text_style),
                    self._cell_xml(row_index, 3, metrics["quantity"], quantity_style, formula=quantity_formula),
                    self._cell_xml(
                        row_index,
                        4,
                        quantity_y2y,
                        percent_style,
                        formula=f'IFERROR((C{row_index}-{previous_quantity_formula})/{previous_quantity_formula},"")',
                    ),
                    self._cell_xml(row_index, 5, metrics["tms_amount"], currency_style, formula=amount_formula),
                    self._cell_xml(
                        row_index,
                        6,
                        amount_y2y,
                        percent_style,
                        formula=f'IFERROR((E{row_index}-{previous_amount_formula})/{previous_amount_formula},"")',
                    ),
                ]
                if row_index == 2:
                    cells.extend([
                        self._cell_xml(row_index, 8, "Factory", 4),
                        self._cell_xml(row_index, 9, "All", text_style),
                    ])
                sheet_rows.append(self._row_xml(row_index, cells))
                row_index += 1

            metrics = yearly_metrics[year]
            quantity_formula = self._y2y_filtered_sum_formula("Quantity", year)
            amount_formula = self._y2y_filtered_sum_formula("TMS Amount(USD)", year)
            previous_quantity_formula = self._y2y_filtered_sum_formula("Quantity", year - 1)
            previous_amount_formula = self._y2y_filtered_sum_formula("TMS Amount(USD)", year - 1)
            previous_metrics = yearly_metrics.get(year - 1)
            quantity_y2y = (
                (metrics["quantity"] - previous_metrics["quantity"]) / previous_metrics["quantity"]
                if previous_metrics and previous_metrics["quantity"]
                else None
            )
            amount_y2y = (
                (metrics["tms_amount"] - previous_metrics["tms_amount"]) / previous_metrics["tms_amount"]
                if previous_metrics and previous_metrics["tms_amount"]
                else None
            )
            values = [f"{year} Total", "Total", metrics["quantity"], quantity_y2y, metrics["tms_amount"], amount_y2y]
            formulas = [
                None,
                None,
                quantity_formula,
                f'IFERROR((C{row_index}-{previous_quantity_formula})/{previous_quantity_formula},"")',
                amount_formula,
                f'IFERROR((E{row_index}-{previous_amount_formula})/{previous_amount_formula},"")',
            ]
            sheet_rows.append(self._row_xml(
                row_index,
                [
                    self._cell_xml(row_index, col_idx, value, total_styles[col_idx - 1], formula=formulas[col_idx - 1])
                    for col_idx, value in enumerate(values, 1)
                ],
            ))
            row_index += 1

        if years:
            values = ["Grand Total", "Total", grand_total["quantity"], None, grand_total["tms_amount"], None]
            formulas = [
                None,
                None,
                self._y2y_filtered_sum_formula("Quantity"),
                None,
                self._y2y_filtered_sum_formula("TMS Amount(USD)"),
                None,
            ]
            sheet_rows.append(self._row_xml(
                row_index,
                [
                    self._cell_xml(
                        row_index,
                        col_idx,
                        value,
                        total_styles[col_idx - 1],
                        formula=formulas[col_idx - 1],
                    )
                    for col_idx, value in enumerate(values, 1)
                ],
            ))
            row_index += 1

        if row_index == 2:
            sheet_rows.append(self._row_xml(
                2,
                [
                    self._cell_xml(2, 8, "Factory", 4),
                    self._cell_xml(2, 9, "All", text_style),
                ],
            ))

        visible_table_end_row = row_index - 1
        # I 列后的辅助区为原生图表和 Factory 下拉筛选提供按月份、年度排列的数据，
        # 起始行至少为 41，避免与可见表在年份较多时相互覆盖。
        helper_start_row = max(41, row_index + 2)
        helper_end_column = 9 + max(len(years) * 4, 1)
        helper_year_header_row = helper_start_row - 2
        helper_metric_header_row = helper_start_row - 1
        year_header_cells = [self._cell_xml(helper_year_header_row, 9, "Years", 4)]
        metric_header_cells = [self._cell_xml(helper_metric_header_row, 9, "PODD", 4)]
        for year_index, year in enumerate(years):
            base_column = 10 + year_index * 4
            year_header_cells.append(self._cell_xml(helper_year_header_row, base_column, year, 4))
            for header_offset in range(1, 4):
                year_header_cells.append(self._cell_xml(helper_year_header_row, base_column + header_offset, None, 4))
            for header_offset, header in enumerate(
                ["Quantity (Y)", "Y2Y - Qty", "TMS Amount (USD)", "Y2Y - Amount"]
            ):
                metric_header_cells.append(
                    self._cell_xml(helper_metric_header_row, base_column + header_offset, header, 4)
                )
        sheet_rows.append(self._row_xml(helper_year_header_row, year_header_cells))
        sheet_rows.append(self._row_xml(helper_metric_header_row, metric_header_cells))
        for month in range(1, 13):
            helper_row = helper_start_row + month - 1
            cells = [self._cell_xml(helper_row, 9, f"{month}\u6708", text_style)]
            for year_index, year in enumerate(years):
                base_column = 10 + year_index * 4
                metrics = monthly_metrics.get((year, month), self._empty_metrics())
                previous_metrics = monthly_metrics.get((year - 1, month))
                quantity_formula = self._y2y_filtered_sum_formula("Quantity", year, month)
                amount_formula = self._y2y_filtered_sum_formula("TMS Amount(USD)", year, month)
                quantity_y2y = (
                    (metrics["quantity"] - previous_metrics["quantity"]) / previous_metrics["quantity"]
                    if previous_metrics and previous_metrics["quantity"]
                    else None
                )
                amount_y2y = (
                    (metrics["tms_amount"] - previous_metrics["tms_amount"]) / previous_metrics["tms_amount"]
                    if previous_metrics and previous_metrics["tms_amount"]
                    else None
                )
                if year_index == 0:
                    # 首个年度没有可比较基期，使用 NA() 让图表跳过该点，不能用 0% 伪造同比。
                    quantity_y2y_formula = "NA()"
                    amount_y2y_formula = "NA()"
                else:
                    previous_quantity_column = openpyxl.utils.get_column_letter(base_column - 4)
                    previous_amount_column = openpyxl.utils.get_column_letter(base_column - 2)
                    quantity_column = openpyxl.utils.get_column_letter(base_column)
                    amount_column = openpyxl.utils.get_column_letter(base_column + 2)
                    quantity_y2y_formula = (
                        f"IFERROR(({quantity_column}{helper_row}-{previous_quantity_column}{helper_row})/"
                        f"{previous_quantity_column}{helper_row},NA())"
                    )
                    amount_y2y_formula = (
                        f"IFERROR(({amount_column}{helper_row}-{previous_amount_column}{helper_row})/"
                        f"{previous_amount_column}{helper_row},NA())"
                    )
                cells.extend([
                    self._cell_xml(helper_row, base_column, metrics["quantity"], quantity_style, formula=quantity_formula),
                    self._cell_xml(helper_row, base_column + 1, quantity_y2y, percent_style, formula=quantity_y2y_formula),
                    self._cell_xml(helper_row, base_column + 2, metrics["tms_amount"], currency_style, formula=amount_formula),
                    self._cell_xml(helper_row, base_column + 3, amount_y2y, percent_style, formula=amount_y2y_formula),
                ])
            sheet_rows.append(self._row_xml(helper_row, cells))

        # I2 的命名范围下拉框与原生 Factory 筛选器绑定，位置变更会使筛选关系失效。
        data_validations_xml = (
            '<dataValidations count="1"><dataValidation type="list" allowBlank="0" '
            'showErrorMessage="1" sqref="I2"><formula1>Y2YFactoryList</formula1>'
            '</dataValidation></dataValidations>'
        )
        dimension = (
            f"A1:{openpyxl.utils.get_column_letter(helper_end_column)}{helper_start_row + 11}"
        )
        helper_metric_columns = (
            f'<col min="10" max="{helper_end_column}" width="18" customWidth="1"/>'
            if helper_end_column >= 10
            else ""
        )
        conditional_formatting_xml = self._y2y_conditional_formatting_xml(visible_table_end_row, style_ids)
        return (
            self._worksheet_xml(
                dimension,
                "".join(sheet_rows),
                '<cols><col min="1" max="1" width="14" customWidth="1"/>'
                '<col min="2" max="2" width="14" customWidth="1"/>'
                '<col min="3" max="3" width="20" customWidth="1"/>'
                '<col min="4" max="4" width="20" customWidth="1"/>'
                '<col min="5" max="5" width="20" customWidth="1"/>'
                '<col min="6" max="6" width="20" customWidth="1"/>'
                '<col min="8" max="8" width="14" customWidth="1"/>'
                '<col min="9" max="9" width="14" customWidth="1"/>'
                f'{helper_metric_columns}</cols>',
                freeze_panes=True,
                auto_filter_ref=dimension,
                conditional_formatting_xml=conditional_formatting_xml,
                data_validations_xml=data_validations_xml,
                drawing_rel_id="rId4",
            ),
            helper_start_row,
        )

    def _y2y_filtered_sum_formula(
        self,
        metric_header: str,
        year: Optional[int] = None,
        month: Optional[int] = None,
    ) -> str:
        criteria = self._period_date_criteria(year, month) if year is not None else []
        all_factories = (
            self._table_sumifs_formula(metric_header, criteria)
            if criteria
            else self._table_sum_formula(metric_header)
        )
        selected_factory = self._table_sumifs_formula(
            metric_header,
            [*criteria, ("Factory", "$I$2")],
        )
        return f'IF($I$2="All",{all_factories},{selected_factory})'

    def _y2y_conditional_formatting_xml(
        self,
        visible_table_end_row: int,
        style_ids: Optional[Dict[str, int]],
    ) -> str:
        if visible_table_end_row < 2:
            return ""

        positive_dxf_id = self._style_id(style_ids, "y2y_positive_dxf", 0)
        negative_dxf_id = self._style_id(style_ids, "y2y_negative_dxf", 0)
        sqref = f"D2:D{visible_table_end_row} F2:F{visible_table_end_row}"
        return (
            f'<conditionalFormatting sqref="{sqref}">'
            f'<cfRule type="cellIs" priority="1" operator="greaterThan" dxfId="{positive_dxf_id}">'
            '<formula>0</formula></cfRule>'
            f'<cfRule type="cellIs" priority="2" operator="lessThan" dxfId="{negative_dxf_id}">'
            '<formula>0</formula></cfRule>'
            '</conditionalFormatting>'
        )

    def _country_analysis_source_rows(self, results: List[Dict[str, Any]]) -> List[List[Any]]:
        season_totals: Dict[Tuple[str, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        year_totals: Dict[Tuple[int, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        normalized_rows: List[Dict[str, Any]] = []

        for row in results:
            podd = self._to_datetime(row.get("PODD"))
            season = self._clean_text(row.get("Season"))
            factory = self._clean_text(row.get("Factory"))
            normalized = {
                "season": season,
                "year": podd.year if podd else "",
                "factory": factory,
                "country_group": self._country_bucket(row.get("Country/Region")),
                "quantity": self._optional_float(row.get("Quantity")) or 0.0,
                "tms_amount": self._optional_float(row.get("_tms_amount_value")) or 0.0,
            }
            normalized_rows.append(normalized)
            season_totals[(season, factory)]["quantity"] += normalized["quantity"]
            season_totals[(season, factory)]["tms_amount"] += normalized["tms_amount"]
            if podd:
                year_totals[(podd.year, factory)]["quantity"] += normalized["quantity"]
                year_totals[(podd.year, factory)]["tms_amount"] += normalized["tms_amount"]

        rows: List[List[Any]] = []
        for row in sorted(
            normalized_rows,
            key=lambda item: (
                *self._season_sort_key(item["season"]),
                self._year_sort_key(item["year"]),
                item["factory"],
                item["country_group"],
            ),
        ):
            season_total = season_totals[(row["season"], row["factory"])]
            year_total = (
                year_totals[(row["year"], row["factory"])]
                if row["year"] != ""
                else self._empty_metrics()
            )
            rows.append([
                row["season"],
                row["year"],
                row["factory"],
                row["country_group"],
                row["quantity"],
                row["quantity"] / season_total["quantity"] if season_total["quantity"] else 0,
                row["quantity"] / year_total["quantity"] if year_total["quantity"] else 0,
                row["tms_amount"],
                row["tms_amount"] / season_total["tms_amount"] if season_total["tms_amount"] else 0,
                row["tms_amount"] / year_total["tms_amount"] if year_total["tms_amount"] else 0,
            ])
        return rows

    def _ship_method_source_rows(self, results: List[Dict[str, Any]]) -> List[List[Any]]:
        metrics: Dict[Tuple[str, int, int, str, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        monthly_totals: Dict[Tuple[str, int, int], Dict[str, float]] = defaultdict(self._empty_metrics)

        for row in results:
            podd = self._to_datetime(row.get("PODD"))
            if podd is None:
                continue
            factory = self._clean_text(row.get("Factory"))
            shipment_method = self._clean_text(row.get("Shipment Method"))
            freight_pay_method = self._clean_text(row.get("Freight Pay Method"))
            key = (factory, podd.year, podd.month, shipment_method, freight_pay_method)
            total_key = (factory, podd.year, podd.month)
            self._add_metrics(metrics[key], row)
            self._add_metrics(monthly_totals[total_key], row)

        rows: List[List[Any]] = []
        for (factory, year, month, shipment_method, freight_pay_method), values in sorted(
            metrics.items(),
            key=lambda item: self._ship_method_sort_key(item[0]),
        ):
            total = monthly_totals[(factory, year, month)]
            quantity_total = total["quantity"]
            tms_amount_total = total["tms_amount"]
            rows.append([
                factory,
                year,
                datetime(2000, month, 1).strftime("%b"),
                shipment_method,
                freight_pay_method,
                values["quantity"],
                values["quantity"] / quantity_total if quantity_total else 0,
                values["tms_amount"],
                values["tms_amount"] / tms_amount_total if tms_amount_total else 0,
            ])
        return rows

    def _ship_method_analysis_sheet_xml(
        self,
        results: List[Dict[str, Any]],
        style_ids: Optional[Dict[str, int]] = None,
    ) -> bytes:
        headers = [
            "Factory",
            "Years",
            "PODD",
            "Shipment Method",
            "Freight Pay Method",
            "Quantity (Y)",
            "Quantity (%)",
            "TMS Amount (USD)",
            "TMS Amount (%)",
        ]
        summary_rows = self._ship_method_analysis_rows(results, style_ids)
        sheet_rows = [
            self._row_xml(
                1,
                [self._cell_xml(1, col_idx, header, 4) for col_idx, header in enumerate(headers, 1)],
            )
        ]
        for row_idx, row in enumerate(summary_rows, 2):
            values = row["values"]
            formulas = row["formulas"]
            style_ids = row["style_ids"]
            cells = [
                self._cell_xml(
                    row_idx,
                    col_idx,
                    value,
                    style_ids[col_idx - 1],
                    formula=formulas[col_idx - 1],
                )
                for col_idx, value in enumerate(values, 1)
            ]
            sheet_rows.append(self._row_xml(row_idx, cells))

        end_row = max(len(summary_rows) + 1, 1)
        dimension = f"A1:I{end_row}"
        return self._worksheet_xml(
            dimension,
            "".join(sheet_rows),
            '<cols><col min="1" max="1" width="18" customWidth="1"/>'
            '<col min="2" max="2" width="12" customWidth="1"/>'
            '<col min="3" max="5" width="18" customWidth="1"/>'
            '<col min="6" max="9" width="18" customWidth="1"/></cols>',
            freeze_panes=True,
            auto_filter_ref=dimension,
        )

    def _ship_method_analysis_rows(
        self,
        results: List[Dict[str, Any]],
        style_ids: Optional[Dict[str, int]] = None,
    ) -> List[Dict[str, Any]]:
        detail_metrics: Dict[Tuple[str, int, int, str, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        monthly_totals: Dict[Tuple[str, int, int], Dict[str, float]] = defaultdict(self._empty_metrics)
        yearly_totals: Dict[Tuple[str, int], Dict[str, float]] = defaultdict(self._empty_metrics)
        factory_totals: Dict[str, Dict[str, float]] = defaultdict(self._empty_metrics)

        for row in results:
            podd = self._to_datetime(row.get("PODD"))
            if podd is None:
                continue
            factory = self._clean_text(row.get("Factory"))
            shipment_method = self._clean_text(row.get("Shipment Method"))
            freight_pay_method = self._clean_text(row.get("Freight Pay Method"))
            detail_key = (factory, podd.year, podd.month, shipment_method, freight_pay_method)
            month_key = (factory, podd.year, podd.month)
            year_key = (factory, podd.year)
            self._add_metrics(detail_metrics[detail_key], row)
            self._add_metrics(monthly_totals[month_key], row)
            self._add_metrics(yearly_totals[year_key], row)
            self._add_metrics(factory_totals[factory], row)

        rows: List[Dict[str, Any]] = []
        previous_month_key: Optional[Tuple[str, int, int]] = None
        previous_year_key: Optional[Tuple[str, int]] = None
        previous_factory: Optional[str] = None
        for factory, year, month, shipment_method, freight_pay_method in sorted(
            detail_metrics,
            key=self._ship_method_analysis_sort_key,
        ):
            month_key = (factory, year, month)
            year_key = (factory, year)
            if previous_factory is not None and factory != previous_factory:
                if previous_month_key is not None:
                    rows.append(self._ship_method_total_row(
                        previous_month_key,
                        monthly_totals,
                        yearly_totals,
                        len(rows) + 2,
                        style_ids,
                    ))
                    previous_month_key = None
                if previous_year_key is not None:
                    rows.append(self._ship_method_year_total_row(
                        previous_year_key,
                        yearly_totals[previous_year_key],
                        len(rows) + 2,
                        style_ids,
                    ))
                    previous_year_key = None
                rows.append(self._ship_method_factory_total_row(
                    previous_factory,
                    factory_totals[previous_factory],
                    len(rows) + 2,
                    style_ids,
                ))
            elif previous_year_key is not None and year_key != previous_year_key:
                if previous_month_key is not None:
                    rows.append(self._ship_method_total_row(
                        previous_month_key,
                        monthly_totals,
                        yearly_totals,
                        len(rows) + 2,
                        style_ids,
                    ))
                    previous_month_key = None
                rows.append(self._ship_method_year_total_row(
                    previous_year_key,
                    yearly_totals[previous_year_key],
                    len(rows) + 2,
                    style_ids,
                ))

            if previous_month_key is not None and previous_month_key != month_key:
                rows.append(self._ship_method_total_row(
                    previous_month_key,
                    monthly_totals,
                    yearly_totals,
                    len(rows) + 2,
                    style_ids,
                ))
            detail_row_index = len(rows) + 2
            metrics = detail_metrics[(factory, year, month, shipment_method, freight_pay_method)]
            month_total = monthly_totals[month_key]
            rows.append(self._ship_method_detail_row(
                factory,
                year,
                month,
                shipment_method,
                freight_pay_method,
                metrics,
                month_total,
                detail_row_index,
                style_ids,
            ))
            previous_month_key = month_key
            previous_year_key = year_key
            previous_factory = factory

        if previous_month_key is not None:
            rows.append(self._ship_method_total_row(
                previous_month_key,
                monthly_totals,
                yearly_totals,
                len(rows) + 2,
                style_ids,
            ))
        if previous_year_key is not None:
            rows.append(self._ship_method_year_total_row(
                previous_year_key,
                yearly_totals[previous_year_key],
                len(rows) + 2,
                style_ids,
            ))
        if previous_factory is not None:
            rows.append(self._ship_method_factory_total_row(
                previous_factory,
                factory_totals[previous_factory],
                len(rows) + 2,
                style_ids,
            ))
        return rows

    def _ship_method_detail_row(
        self,
        factory: str,
        year: int,
        month: int,
        shipment_method: str,
        freight_pay_method: str,
        metrics: Dict[str, float],
        month_total: Dict[str, float],
        row_index: int,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> Dict[str, Any]:
        quantity = metrics["quantity"]
        tms_amount = metrics["tms_amount"]
        return {
            "values": [
                factory,
                year,
                datetime(2000, month, 1).strftime("%b"),
                shipment_method,
                freight_pay_method,
                quantity,
                quantity / month_total["quantity"] if month_total["quantity"] else 0,
                tms_amount,
                tms_amount / month_total["tms_amount"] if month_total["tms_amount"] else 0,
            ],
            "formulas": [
                None,
                None,
                None,
                None,
                None,
                self._ship_method_month_sumifs_formula("N", row_index, include_method=True),
                self._ship_method_month_percentage_formula("N", "F", row_index),
                self._ship_method_month_sumifs_formula("R", row_index, include_method=True),
                self._ship_method_month_percentage_formula("R", "H", row_index),
            ],
            "style_ids": self._ship_method_style_ids(style_ids),
        }

    def _ship_method_total_row(
        self,
        month_key: Tuple[str, int, int],
        monthly_totals: Dict[Tuple[str, int, int], Dict[str, float]],
        yearly_totals: Dict[Tuple[str, int], Dict[str, float]],
        row_index: int,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> Dict[str, Any]:
        factory, year, month = month_key
        month_total = monthly_totals[month_key]
        year_total = yearly_totals[(factory, year)]
        quantity = month_total["quantity"]
        tms_amount = month_total["tms_amount"]
        return {
            "values": [
                factory,
                year,
                f"{datetime(2000, month, 1).strftime('%b')} Total",
                None,
                None,
                quantity,
                quantity / year_total["quantity"] if year_total["quantity"] else 0,
                tms_amount,
                tms_amount / year_total["tms_amount"] if year_total["tms_amount"] else 0,
            ],
            "formulas": [
                None,
                None,
                None,
                None,
                None,
                self._ship_method_month_sumifs_formula("N", row_index, include_method=False),
                self._ship_method_year_percentage_formula("N", "F", row_index),
                self._ship_method_month_sumifs_formula("R", row_index, include_method=False),
                self._ship_method_year_percentage_formula("R", "H", row_index),
            ],
            "style_ids": self._ship_method_total_style_ids(style_ids),
        }

    def _ship_method_year_total_row(
        self,
        year_key: Tuple[str, int],
        year_total: Dict[str, float],
        row_index: int,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> Dict[str, Any]:
        factory, year = year_key
        quantity = year_total["quantity"]
        tms_amount = year_total["tms_amount"]
        return {
            "values": [
                factory,
                f"{year} Total",
                None,
                None,
                None,
                quantity,
                1 if quantity else 0,
                tms_amount,
                1 if tms_amount else 0,
            ],
            "formulas": [
                None,
                None,
                None,
                None,
                None,
                self._ship_method_year_sumifs_formula("N", row_index, year),
                self._ship_method_year_percentage_formula("N", "F", row_index, year),
                self._ship_method_year_sumifs_formula("R", row_index, year),
                self._ship_method_year_percentage_formula("R", "H", row_index, year),
            ],
            "style_ids": self._ship_method_year_total_style_ids(style_ids),
        }

    def _ship_method_factory_total_row(
        self,
        factory: str,
        factory_total: Dict[str, float],
        row_index: int,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> Dict[str, Any]:
        quantity = factory_total["quantity"]
        tms_amount = factory_total["tms_amount"]
        return {
            "values": [
                f"{factory} Total",
                None,
                None,
                None,
                None,
                quantity,
                1 if quantity else 0,
                tms_amount,
                1 if tms_amount else 0,
            ],
            "formulas": [
                None,
                None,
                None,
                None,
                None,
                self._ship_method_factory_sumifs_formula("N", row_index),
                self._ship_method_factory_percentage_formula("N", "F", row_index),
                self._ship_method_factory_sumifs_formula("R", row_index),
                self._ship_method_factory_percentage_formula("R", "H", row_index),
            ],
            "style_ids": self._ship_method_group_total_style_ids(style_ids),
        }

    def _ship_method_style_ids(self, style_ids: Optional[Dict[str, int]] = None) -> List[int]:
        text_style = self._style_id(style_ids, "formula_text", self.COUNTRY_SUMMARY_TEXT_STYLE)
        quantity_style = self._style_id(style_ids, "formula_quantity", text_style)
        percent_style = self._style_id(style_ids, "formula_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE)
        currency_style = self._style_id(style_ids, "formula_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE)
        return [
            text_style,
            text_style,
            text_style,
            text_style,
            text_style,
            quantity_style,
            percent_style,
            currency_style,
            percent_style,
        ]

    def _ship_method_total_style_ids(self, style_ids: Optional[Dict[str, int]]) -> List[int]:
        regular_styles = self._ship_method_style_ids(style_ids)
        if not style_ids:
            return regular_styles
        text_style = self._style_id(
            style_ids,
            "formula_total_text",
            self._style_id(style_ids, "ship_method_total_text", self.COUNTRY_SUMMARY_TEXT_STYLE),
        )
        quantity_style = self._style_id(style_ids, "formula_total_quantity", text_style)
        percent_style = self._style_id(
            style_ids,
            "formula_total_percent",
            self._style_id(style_ids, "ship_method_total_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE),
        )
        currency_style = self._style_id(
            style_ids,
            "formula_total_currency",
            self._style_id(style_ids, "ship_method_total_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE),
        )
        total_styles = [
            text_style,
            text_style,
            text_style,
            text_style,
            text_style,
            quantity_style,
            percent_style,
            currency_style,
            percent_style,
        ]
        return regular_styles[:2] + total_styles[2:]

    def _ship_method_year_total_style_ids(self, style_ids: Optional[Dict[str, int]]) -> List[int]:
        regular_styles = self._ship_method_style_ids(style_ids)
        if not style_ids:
            return regular_styles
        text_style = self._style_id(
            style_ids,
            "ship_method_group_total_text",
            self._style_id(style_ids, "formula_total_text", self.COUNTRY_SUMMARY_TEXT_STYLE),
        )
        quantity_style = self._style_id(style_ids, "ship_method_group_total_quantity", text_style)
        percent_style = self._style_id(
            style_ids,
            "ship_method_group_total_percent",
            self._style_id(style_ids, "formula_total_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE),
        )
        currency_style = self._style_id(
            style_ids,
            "ship_method_group_total_currency",
            self._style_id(style_ids, "formula_total_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE),
        )
        year_total_styles = [
            text_style,
            text_style,
            text_style,
            text_style,
            text_style,
            quantity_style,
            percent_style,
            currency_style,
            percent_style,
        ]
        return regular_styles[:1] + year_total_styles[1:]

    def _ship_method_group_total_style_ids(self, style_ids: Optional[Dict[str, int]]) -> List[int]:
        if not style_ids:
            return self._ship_method_style_ids()
        text_style = self._style_id(
            style_ids,
            "ship_method_factory_total_text",
            self._style_id(style_ids, "ship_method_group_total_text", self.COUNTRY_SUMMARY_TEXT_STYLE),
        )
        quantity_style = self._style_id(style_ids, "ship_method_factory_total_quantity", text_style)
        percent_style = self._style_id(
            style_ids,
            "ship_method_factory_total_percent",
            self._style_id(style_ids, "ship_method_group_total_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE),
        )
        currency_style = self._style_id(
            style_ids,
            "ship_method_factory_total_currency",
            self._style_id(style_ids, "ship_method_group_total_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE),
        )
        return [
            text_style,
            text_style,
            text_style,
            text_style,
            text_style,
            quantity_style,
            percent_style,
            currency_style,
            percent_style,
        ]

    @staticmethod
    def _ship_method_month_start_formula(row_index: int) -> str:
        return (
            f'DATE($B{row_index},'
            f'MATCH(LEFT($C{row_index},3),{{"Jan","Feb","Mar","Apr","May","Jun",'
            f'"Jul","Aug","Sep","Oct","Nov","Dec"}},0),1)'
        )

    def _ship_method_month_sumifs_formula(self, metric_column: str, row_index: int, include_method: bool) -> str:
        month_start = self._ship_method_month_start_formula(row_index)
        if self.preserve_native_pivots:
            legacy_criteria = [
                f"Result!$C:$C,$A{row_index}",
                f'Result!$H:$H,">="&{month_start}',
                f'Result!$H:$H,"<"&EDATE({month_start},1)',
            ]
            if include_method:
                legacy_criteria.append(f"Result!$K:$K,$D{row_index}")
                legacy_criteria.append(f"Result!$L:$L,$E{row_index}")
            return f"SUMIFS(Result!${metric_column}:${metric_column},{','.join(legacy_criteria)})"
        metric_header = self._ship_method_metric_header(metric_column)
        criteria: List[Tuple[str, str]] = [
            ("Factory", f"$A{row_index}"),
            ("PODD", f'">="&{month_start}'),
            ("PODD", f'"<"&EDATE({month_start},1)'),
        ]
        if include_method:
            criteria.append(("Shipment Method", f"$D{row_index}"))
            criteria.append(("Freight Pay Method", f"$E{row_index}"))
        return self._table_sumifs_formula(metric_header, criteria)

    def _ship_method_year_sumifs_formula(self, metric_column: str, row_index: int, year: Optional[int] = None) -> str:
        start_date = f"DATE({year},1,1)" if year is not None else f"DATE($B{row_index},1,1)"
        end_date = f"DATE({year + 1},1,1)" if year is not None else f"DATE($B{row_index}+1,1,1)"
        if self.preserve_native_pivots:
            return (
                f'SUMIFS(Result!${metric_column}:${metric_column},Result!$C:$C,$A{row_index},'
                f'Result!$H:$H,">="&{start_date},'
                f'Result!$H:$H,"<"&{end_date})'
            )
        metric_header = self._ship_method_metric_header(metric_column)
        return self._table_sumifs_formula(
            metric_header,
            [
                ("Factory", f"$A{row_index}"),
                ("PODD", f'">="&{start_date}'),
                ("PODD", f'"<"&{end_date}'),
            ],
        )

    def _ship_method_month_percentage_formula(self, metric_column: str, value_column: str, row_index: int) -> str:
        denominator = self._ship_method_month_sumifs_formula(metric_column, row_index, include_method=False)
        return f"IFERROR({value_column}{row_index}/{denominator},0)"

    def _ship_method_year_percentage_formula(
        self,
        metric_column: str,
        value_column: str,
        row_index: int,
        year: Optional[int] = None,
    ) -> str:
        denominator = self._ship_method_year_sumifs_formula(metric_column, row_index, year)
        return f"IFERROR({value_column}{row_index}/{denominator},0)"

    @staticmethod
    def _ship_method_factory_criteria_formula(row_index: int) -> str:
        return f"LEFT($A{row_index},LEN($A{row_index})-6)"

    def _ship_method_factory_sumifs_formula(self, metric_column: str, row_index: int) -> str:
        factory_criteria = self._ship_method_factory_criteria_formula(row_index)
        if self.preserve_native_pivots:
            return f"SUMIFS(Result!${metric_column}:${metric_column},Result!$C:$C,{factory_criteria})"
        metric_header = self._ship_method_metric_header(metric_column)
        return self._table_sumifs_formula(
            metric_header,
            [("Factory", factory_criteria)],
        )

    def _ship_method_factory_percentage_formula(
        self,
        metric_column: str,
        value_column: str,
        row_index: int,
    ) -> str:
        denominator = self._ship_method_factory_sumifs_formula(metric_column, row_index)
        return f"IFERROR({value_column}{row_index}/{denominator},0)"

    @staticmethod
    def _ship_method_metric_header(metric_column: str) -> str:
        return "Quantity" if metric_column in {"M", "N"} else "TMS Amount(USD)"


    def _s2s_development_source_rows(
        self,
        results: List[Dict[str, Any]],
        development_style_rows: List[Dict[str, Any]],
    ) -> List[List[Any]]:
        development_totals = self._development_style_totals(development_style_rows)
        bulk_styles: Dict[Tuple[str, str], Set[str]] = defaultdict(set)
        quantities: Dict[Tuple[str, str], float] = defaultdict(float)
        for row in results:
            key = (self._clean_text(row.get("Season")), self._clean_text(row.get("Factory")))
            working = self._clean_text(row.get("Working Number"))
            if working:
                bulk_styles[key].add(working)
            quantities[key] += self._optional_float(row.get("Quantity")) or 0.0

        rows: List[List[Any]] = []
        source_keys = set(development_totals) | set(bulk_styles) | set(quantities)
        for season, factory in sorted(source_keys, key=self._season_factory_sort_key):
            rows.append([
                season,
                factory,
                None,
                len(bulk_styles[(season, factory)]),
                quantities[(season, factory)],
            ])
        return rows

    def _development_style_qty_rows(self, development_style_rows: List[Dict[str, Any]]) -> List[List[Any]]:
        return [
            [season, factory, None]
            for (season, factory), count in sorted(
                self._development_style_totals(development_style_rows).items(),
                key=lambda item: self._season_factory_sort_key(item[0]),
            )
        ]

    def _development_style_totals(self, development_style_rows: List[Dict[str, Any]]) -> Dict[Tuple[str, str], int]:
        totals: Dict[Tuple[str, str], int] = defaultdict(int)
        for row in development_style_rows:
            season = self._clean_text(row.get("Season"))
            factory = self._clean_text(row.get("Factory"))
            if not factory:
                continue
            totals[(season, factory)] += int(self._optional_float(row.get("Development Style Count")) or 0)
        return totals

    def _s2s_development_analysis_sheet_xml(self, source_rows: List[List[Any]]) -> bytes:
        return self._formula_rows_sheet_xml(
            ["Season", "Factory", "Development Style Count", "Bulk Style Count", "Bulk Qty (pcs)"],
            self._s2s_development_formula_rows(source_rows),
            '<cols><col min="1" max="2" width="18" customWidth="1"/>'
            '<col min="3" max="5" width="24" customWidth="1"/></cols>',
        )

    def _s2s_development_analysis_display_rows(self, source_rows: List[List[Any]]) -> List[List[Any]]:
        grouped: Dict[str, List[List[Any]]] = defaultdict(list)
        for row in source_rows:
            if len(row) < 5:
                continue
            grouped[self._clean_text(row[0])].append(row)

        display_rows: List[List[Any]] = []
        grand_bulk_count = 0
        grand_bulk_quantity = 0.0
        for season in sorted(grouped, key=self._season_sort_key):
            season_label = season or "(blank)"
            season_bulk_count = 0
            season_bulk_quantity = 0.0
            for row in sorted(grouped[season], key=lambda item: self._clean_text(item[1])):
                factory = self._clean_text(row[1])
                bulk_count = int(self._optional_float(row[3]) or 0)
                bulk_quantity = self._optional_float(row[4]) or 0.0
                display_rows.append([
                    season_label,
                    factory,
                    None,
                    bulk_count,
                    bulk_quantity,
                ])
                season_bulk_count += bulk_count
                season_bulk_quantity += bulk_quantity

            display_rows.append([
                f"{season_label} Total",
                "",
                None,
                season_bulk_count,
                season_bulk_quantity,
            ])
            grand_bulk_count += season_bulk_count
            grand_bulk_quantity += season_bulk_quantity

        if display_rows:
            display_rows.append([
                "Grand Total",
                "",
                None,
                grand_bulk_count,
                grand_bulk_quantity,
            ])
        return display_rows

    def _updated_country_summary_sheet_xml(
        self,
        xml_bytes: bytes,
        results: List[Dict[str, Any]],
        start_row: int,
        period_kind: str,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        sheet_data = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetData")
        if sheet_data is None:
            return xml_bytes

        for row in list(sheet_data):
            sheet_data.remove(row)

        summary_rows = self._country_summary_block_rows(results, period_kind, start_row)
        for offset, (row_kind, values, formulas) in enumerate(summary_rows):
            row_index = start_row + offset
            row_style_ids = self._country_summary_style_ids(row_kind, style_ids)
            cells = [
                self._cell_xml(
                    row_index,
                    column_index,
                    value,
                    row_style_ids[column_index - 1],
                    formula=formulas[column_index - 1],
                )
                for column_index, value in enumerate(values, 1)
            ]
            sheet_data.append(
                self._row_element(
                    self._row_xml(
                        row_index,
                        cells,
                        height=self.FORMULA_DEFAULT_ROW_HEIGHT,
                        custom_height=True,
                    )
                )
            )

        dimension = root.find(f"{{{self.OOXML_MAIN_NS}}}dimension")
        dimension_ref = None
        if dimension is not None:
            max_row = max(
                [
                    self._worksheet_row_number(row) or 0
                    for row in sheet_data.findall(f"{{{self.OOXML_MAIN_NS}}}row")
                ]
                or [start_row + len(summary_rows) - 1]
            )
            dimension_ref = f"A1:F{max_row}"
            dimension.set("ref", dimension_ref)

        if dimension_ref is not None:
            self._apply_existing_worksheet_format(root, dimension_ref)
            self._set_country_summary_column_widths(root)

        return self._serialize_spreadsheet_xml(root)

    def _country_summary_block_rows(
        self,
        results: List[Dict[str, Any]],
        period_kind: str,
        start_row: int,
    ) -> List[Tuple[str, List[Any], List[Optional[str]]]]:
        grouped_metrics: Dict[Tuple[Any, str], Dict[str, Dict[str, float]]] = defaultdict(
            lambda: defaultdict(self._empty_metrics)
        )
        period_labels: Dict[Any, str] = {}

        for row in results:
            period_key, period_label = self._country_summary_period(row, period_kind)
            if period_key is None:
                continue
            factory = self._clean_text(row.get("Factory")) or "(blank)"
            bucket = self._country_bucket(row.get("Country/Region"))
            metrics = grouped_metrics[(period_key, factory)][bucket]
            metrics["quantity"] += self._optional_float(row.get("Quantity")) or 0.0
            metrics["tms_amount"] += self._country_summary_tms_amount(row)
            period_labels[period_key] = period_label

        empty_formulas: List[Optional[str]] = [None] * 6
        if not grouped_metrics:
            header_label = "Year" if period_kind == "Year" else "Season"
            return [(
                "header",
                [header_label, "Factory", *[label for _, label in self.COUNTRY_SUMMARY_BUCKETS], "Total Order"],
                empty_formulas,
            )]

        summary_rows: List[Tuple[str, List[Any], List[Optional[str]]]] = []
        previous_period_key: Any = None
        for period_key, factory in sorted(
            grouped_metrics,
            key=lambda key: self._country_summary_sort_key(key, period_kind),
        ):
            if period_key != previous_period_key:
                if previous_period_key is not None:
                    summary_rows.append(("spacer", [None] * 6, empty_formulas))
                summary_rows.append((
                    "header",
                    [
                        period_labels[period_key],
                        "Factory",
                        *[label for _, label in self.COUNTRY_SUMMARY_BUCKETS],
                        "Total Order",
                    ],
                    empty_formulas,
                ))
                previous_period_key = period_key

            bucket_metrics = grouped_metrics[(period_key, factory)]
            quantities = [bucket_metrics[bucket]["quantity"] for bucket, _ in self.COUNTRY_SUMMARY_BUCKETS]
            values = [bucket_metrics[bucket]["tms_amount"] for bucket, _ in self.COUNTRY_SUMMARY_BUCKETS]
            total_quantity = sum(quantities)
            total_value = sum(values)
            quantity_percentages = [
                quantity / total_quantity if total_quantity else 0
                for quantity in quantities
            ]
            value_percentages = [
                value / total_value if total_value else 0
                for value in values
            ]
            qty_row = start_row + len(summary_rows)
            value_row = qty_row + 2
            summary_rows.extend([
                (
                    "qty",
                    ["Qty(pcs)", factory, *quantities, total_quantity],
                    self._country_summary_metric_formulas("M", period_kind, period_key, qty_row),
                ),
                (
                    "qty_pct",
                    ["Qty percentage", factory, *quantity_percentages, None],
                    self._country_summary_percentage_formulas(qty_row),
                ),
                (
                    "value",
                    ["Value(usd)", factory, *values, total_value],
                    self._country_summary_metric_formulas("Q", period_kind, period_key, value_row),
                ),
                (
                    "value_pct",
                    ["Value percentage", factory, *value_percentages, None],
                    self._country_summary_percentage_formulas(value_row),
                ),
            ])
        return summary_rows

    def _country_summary_metric_formulas(
        self,
        metric_column: str,
        period_kind: str,
        period_key: Any,
        row_index: int,
    ) -> List[Optional[str]]:
        formulas: List[Optional[str]] = [None, None]
        formulas.extend([
            self._country_summary_sumifs_formula(metric_column, period_kind, period_key, row_index, "CHINA"),
            self._country_summary_sumifs_formula(metric_column, period_kind, period_key, row_index, "UNITED STATES"),
            self._country_summary_sumifs_formula(metric_column, period_kind, period_key, row_index, "OTHER COUNTRIES"),
            f"SUM(C{row_index}:E{row_index})",
        ])
        return formulas

    @staticmethod
    def _country_summary_percentage_formulas(source_row: int) -> List[Optional[str]]:
        return [
            None,
            None,
            f"IF($F{source_row}=0,0,C{source_row}/$F{source_row})",
            f"IF($F{source_row}=0,0,D{source_row}/$F{source_row})",
            f"IF($F{source_row}=0,0,E{source_row}/$F{source_row})",
            None,
        ]

    def _country_summary_sumifs_formula(
        self,
        metric_column: str,
        period_kind: str,
        period_key: Any,
        row_index: int,
        bucket: str,
    ) -> str:
        if self.preserve_native_pivots:
            legacy_criteria = [f"Result!$C:$C,$B{row_index}"]
            if bucket == "OTHER COUNTRIES":
                legacy_criteria.extend([
                    'Result!$J:$J,"<>CHINA"',
                    'Result!$J:$J,"<>UNITED STATES"',
                ])
            else:
                legacy_criteria.append(f"Result!$J:$J,{self._excel_formula_string(bucket)}")
            if period_kind == "Year":
                year = int(period_key)
                legacy_criteria.extend([
                    f'Result!$H:$H,">="&DATE({year},1,1)',
                    f'Result!$H:$H,"<"&DATE({year + 1},1,1)',
                ])
            else:
                legacy_criteria.append(
                    f"Result!$B:$B,{self._excel_formula_string(str(period_key))}"
                )
            return f"SUMIFS(Result!${metric_column}:${metric_column},{','.join(legacy_criteria)})"

        metric_header = "Quantity" if metric_column == "M" else "TMS Amount(USD)"
        factory_criteria = f'IF($B{row_index}="(blank)","",$B{row_index})'
        criteria: List[Tuple[str, str]] = [("Factory", factory_criteria)]
        if bucket == "OTHER COUNTRIES":
            criteria.extend([
                ("Country/Region", '"<>CHINA"'),
                ("Country/Region", '"<>UNITED STATES"'),
            ])
        else:
            criteria.append(("Country/Region", self._excel_formula_string(bucket)))

        if period_kind == "Year":
            year = int(period_key)
            criteria.extend([
                ("PODD", f'">="&DATE({year},1,1)'),
                ("PODD", f'"<"&DATE({year + 1},1,1)'),
            ])
        else:
            criteria.append(("Season", self._excel_formula_string(str(period_key))))

        return self._table_sumifs_formula(metric_header, criteria)

    @staticmethod
    def _excel_formula_string(value: str) -> str:
        return '"' + value.replace('"', '""') + '"'

    def _country_summary_period(
        self,
        row: Dict[str, Any],
        period_kind: str,
    ) -> Tuple[Optional[Any], str]:
        if period_kind == "Year":
            podd = self._to_datetime(row.get("PODD"))
            if podd is None:
                return None, ""
            return podd.year, f"Year {podd.year}"

        season = self._clean_text(row.get("Season"))
        if season:
            return season, f"Season {season}"
        return "", "Season (blank)"

    @classmethod
    def _country_summary_sort_key(cls, key: Tuple[Any, str], period_kind: str) -> Tuple[Any, ...]:
        period_key, factory = key
        if period_kind == "Year" and isinstance(period_key, int):
            return (0, period_key, cls._clean_text(factory))
        return (*cls._season_sort_key(period_key), cls._clean_text(factory))

    @classmethod
    def _season_factory_sort_key(cls, key: Tuple[str, str]) -> Tuple[Any, ...]:
        season, factory = key
        return (*cls._season_sort_key(season), cls._clean_text(factory))

    @classmethod
    def _result_sort_key(cls, row: Dict[str, Any]) -> Tuple[Any, ...]:
        podd = cls._to_datetime(row.get("PODD"))
        podd_missing = 1 if podd is None else 0
        podd_key = podd or datetime.max
        return (
            *cls._season_sort_key(row.get("Season")),
            podd_missing,
            podd_key,
            cls._clean_text(row.get("Factory")),
            cls._clean_text(row.get("Working Number")),
            cls._clean_text(row.get("Article Number")),
        )

    @classmethod
    def _sorted_result_rows(cls, results: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        return sorted(results, key=cls._result_sort_key)

    @classmethod
    def _result_factory_shared_items(cls, results: List[Dict[str, Any]]) -> List[Optional[str]]:
        factories: Set[str] = set()
        for row in results:
            factory = cls._clean_text(row.get("Factory"))
            if factory:
                factories.add(factory)
        if not factories:
            return [None]
        return sorted(factories)

    @classmethod
    def _y2y_years(cls, results: List[Dict[str, Any]]) -> List[int]:
        years: Set[int] = set()
        for row in results:
            podd = cls._to_datetime(row.get("PODD"))
            if podd is not None:
                years.add(podd.year)
        return sorted(years, key=cls._year_sort_key)

    def _y2y_qty_percent_chart_source_rows(
        self,
        results: List[Dict[str, Any]],
        years: List[int],
        include_first_year: bool = False,
    ) -> List[List[Any]]:
        if not years or (not include_first_year and len(years) < 2):
            return []

        monthly_quantities: Dict[Tuple[int, int], float] = defaultdict(float)
        for row in results:
            podd = self._to_datetime(row.get("PODD"))
            if podd is None:
                continue
            monthly_quantities[(podd.year, podd.month)] += self._optional_float(row.get("Quantity")) or 0.0

        series_years = years if include_first_year else years[1:]
        rows: List[List[Any]] = []
        for month in range(1, 13):
            row_values: List[Any] = [f"{month}月"]
            for year in series_years:
                current_quantity = monthly_quantities.get((year, month), 0)
                previous_quantity = monthly_quantities.get((year - 1, month), 0)
                if previous_quantity:
                    row_values.append((current_quantity - previous_quantity) / previous_quantity)
                else:
                    row_values.append(None)
            rows.append(row_values)
        return rows

    def _y2y_quantity_chart_values(
        self,
        results: List[Dict[str, Any]],
        years: List[int],
    ) -> List[List[Any]]:
        monthly_quantities: Dict[Tuple[int, int], float] = defaultdict(float)
        for row in results:
            podd = self._to_datetime(row.get("PODD"))
            if podd is None:
                continue
            monthly_quantities[(podd.year, podd.month)] += self._optional_float(row.get("Quantity")) or 0.0

        return [
            [monthly_quantities.get((year, month), 0.0) for month in range(1, 13)]
            for year in years
        ]

    @staticmethod
    def _y2y_qty_percent_chart_values(rows: List[List[Any]]) -> List[List[Any]]:
        if not rows:
            return []
        series_count = max((len(row) for row in rows), default=1) - 1
        return [
            [
                row[series_index + 1] if series_index + 1 < len(row) else None
                for row in rows
            ]
            for series_index in range(series_count)
        ]

    @staticmethod
    def _y2y_month_labels() -> List[str]:
        return [f"{month}\u6708" for month in range(1, 13)]

    @classmethod
    def _y2y_right_pivot_location_ref(cls, years: List[int]) -> str:
        year_count = max(len(years), 1)
        start_column_index = openpyxl.utils.column_index_from_string(cls.Y2Y_CHART_SOURCE_START_COLUMN)
        end_column = openpyxl.utils.get_column_letter(
            start_column_index + year_count * 4
        )
        return (
            f"{cls.Y2Y_CHART_SOURCE_START_COLUMN}{cls.Y2Y_CHART_PIVOT_START_ROW}:"
            f"{end_column}{cls.Y2Y_CHART_PIVOT_END_ROW}"
        )

    @classmethod
    def _season_sort_key(cls, value: Any) -> Tuple[int, int, int, str]:
        season = cls._clean_text(value).upper()
        if not season:
            return (2, 9999, 99, "")

        compact = "".join(char for char in season if char.isalnum())
        prefix = compact[:2]
        year_digits = "".join(char for char in compact[2:] if char.isdigit())
        if prefix in {"SS", "FW"} and year_digits:
            if len(year_digits) >= 4:
                year = int(year_digits[:4])
            else:
                year = 2000 + int(year_digits[:2])
            season_order = 0 if prefix == "SS" else 1
            return (0, year, season_order, season)

        return (1, 9999, 99, season)

    @staticmethod
    def _year_sort_key(value: Any) -> Tuple[int, Any]:
        if isinstance(value, int):
            return (0, value)
        return (1, str(value))

    @staticmethod
    def _year_month_sort_key(key: Tuple[int, int]) -> Tuple[int, int]:
        year, month = key
        return (year, month)

    @classmethod
    def _year_month_factory_sort_key(cls, key: Tuple[int, int, str]) -> Tuple[int, int, str]:
        year, month, factory = key
        return (year, month, cls._clean_text(factory))

    @classmethod
    def _ship_method_sort_key(cls, key: Tuple[Any, ...]) -> Tuple[int, int, str, str, str]:
        factory, year, month, shipment_method, freight_pay_method = cls._unpack_ship_method_key(key)
        return (
            year,
            month,
            cls._clean_text(factory),
            cls._clean_text(shipment_method),
            cls._clean_text(freight_pay_method),
        )

    @classmethod
    def _ship_method_analysis_sort_key(cls, key: Tuple[Any, ...]) -> Tuple[str, int, int, str, str]:
        factory, year, month, shipment_method, freight_pay_method = cls._unpack_ship_method_key(key)
        return (
            cls._clean_text(factory),
            year,
            month,
            cls._clean_text(shipment_method),
            cls._clean_text(freight_pay_method),
        )

    @staticmethod
    def _unpack_ship_method_key(key: Tuple[Any, ...]) -> Tuple[str, int, int, str, str]:
        if len(key) == 4:
            factory, year, month, shipment_method = key
            return factory, year, month, shipment_method, ""
        factory, year, month, shipment_method, freight_pay_method = key
        return factory, year, month, shipment_method, freight_pay_method

    def _country_summary_tms_amount(self, row: Dict[str, Any]) -> float:
        tms_amount = self._optional_float(row.get("_tms_amount_value"))
        if tms_amount is None:
            tms_amount = self._optional_float(row.get("TMS Amount(USD)"))
        return tms_amount or 0.0

    def _country_summary_style_ids(
        self,
        row_kind: str,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> List[Optional[int]]:
        if row_kind == "spacer":
            return [None] * 6
        if row_kind == "header":
            return [self._style_id(style_ids, "country_header", self.COUNTRY_SUMMARY_HEADER_STYLE)] * 6
        light_text = self._style_id(style_ids, "country_light_text", self.COUNTRY_SUMMARY_TEXT_STYLE)
        light_quantity = self._style_id(style_ids, "country_light_quantity", light_text)
        light_currency = self._style_id(style_ids, "country_light_currency", self.COUNTRY_SUMMARY_CURRENCY_STYLE)
        gray_text = self._style_id(style_ids, "country_gray_text", self.COUNTRY_SUMMARY_TEXT_STYLE)
        gray_percent = self._style_id(style_ids, "country_gray_percent", self.COUNTRY_SUMMARY_PERCENT_STYLE)
        if row_kind == "qty":
            return [
                light_text,
                light_text,
                light_quantity,
                light_quantity,
                light_quantity,
                light_quantity,
            ]
        if row_kind == "qty_pct":
            return [
                gray_text,
                gray_text,
                gray_percent,
                gray_percent,
                gray_percent,
                gray_percent,
            ]
        if row_kind == "value":
            return [
                light_text,
                light_text,
                light_currency,
                light_currency,
                light_currency,
                light_currency,
            ]
        if row_kind == "value_pct":
            return [
                gray_text,
                gray_text,
                gray_percent,
                gray_percent,
                gray_percent,
                gray_text,
            ]
        return [self.COUNTRY_SUMMARY_TEXT_STYLE] * 6

    def _row_element(self, row_xml: str) -> ElementTree.Element:
        wrapper = ElementTree.fromstring(
            f'<root xmlns="{self.OOXML_MAIN_NS}" xmlns:x14ac="{self.OOXML_X14AC_NS}">{row_xml}</root>'
        )
        return list(wrapper)[0]

    @staticmethod
    def _worksheet_row_number(row: ElementTree.Element) -> Optional[int]:
        value = row.attrib.get("r")
        if value is None:
            return None
        try:
            return int(value)
        except ValueError:
            return None

    def _worksheet_xml(
        self,
        dimension: str,
        sheet_data: str,
        columns_xml: str,
        freeze_panes: bool = False,
        table_rel_id: Optional[str] = None,
        auto_filter_ref: Optional[str] = None,
        conditional_formatting_xml: str = "",
        data_validations_xml: str = "",
        drawing_rel_id: Optional[str] = None,
    ) -> bytes:
        if freeze_panes:
            sheet_views = (
                '<sheetViews><sheetView workbookViewId="0">'
                '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
                '<selection pane="bottomLeft"/></sheetView></sheetViews>'
            )
        else:
            sheet_views = '<sheetViews><sheetView workbookViewId="0"/></sheetViews>'

        table_parts = (
            f'<tableParts count="1"><tablePart r:id="{table_rel_id}"/></tableParts>'
            if table_rel_id
            else ""
        )
        auto_filter = f'<autoFilter ref="{auto_filter_ref}"/>' if auto_filter_ref else ""
        drawing = f'<drawing r:id="{drawing_rel_id}"/>' if drawing_rel_id else ""
        xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<worksheet xmlns="{self.OOXML_MAIN_NS}" xmlns:r="{self.OOXML_REL_NS}" '
            f'xmlns:mc="{self.OOXML_MC_NS}" mc:Ignorable="x14ac" '
            f'xmlns:x14ac="{self.OOXML_X14AC_NS}">'
            f'<dimension ref="{dimension}"/>'
            f'{sheet_views}'
            f'<sheetFormatPr defaultRowHeight="{self.FORMULA_DEFAULT_ROW_HEIGHT}" x14ac:dyDescent="0.25"/>'
            f'{columns_xml}'
            f'<sheetData>{sheet_data}</sheetData>'
            f'{auto_filter}'
            f'{conditional_formatting_xml}'
            f'{data_validations_xml}'
            '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
            f'{drawing}'
            f'{table_parts}'
            '</worksheet>'
        )
        return xml.encode("utf-8")

    def _row_xml(
        self,
        row_idx: int,
        cells: List[str],
        height: Optional[str] = None,
        custom_height: bool = False,
    ) -> str:
        if row_idx == 1 and height is None:
            height = self.FORMULA_HEADER_ROW_HEIGHT
            custom_height = True
        attrs = [f'r="{row_idx}"', f'spans="1:{len(cells)}"', 'x14ac:dyDescent="0.25"']
        if height:
            attrs.insert(2, f'ht="{height}"')
        if custom_height:
            attrs.insert(3 if height else 2, 'customHeight="1"')
        return f"<row {' '.join(attrs)}>{''.join(cells)}</row>"

    def _apply_existing_worksheet_format(self, root: ElementTree.Element, auto_filter_ref: str) -> None:
        sheet_views = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetViews")
        if sheet_views is None:
            sheet_views = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}sheetViews")
            dimension = root.find(f"{{{self.OOXML_MAIN_NS}}}dimension")
            insert_at = list(root).index(dimension) + 1 if dimension is not None else 0
            root.insert(insert_at, sheet_views)

        sheet_view = sheet_views.find(f"{{{self.OOXML_MAIN_NS}}}sheetView")
        if sheet_view is None:
            sheet_view = ElementTree.SubElement(sheet_views, f"{{{self.OOXML_MAIN_NS}}}sheetView", {"workbookViewId": "0"})

        for child in list(sheet_view):
            if child.tag in {
                f"{{{self.OOXML_MAIN_NS}}}pane",
                f"{{{self.OOXML_MAIN_NS}}}selection",
            }:
                sheet_view.remove(child)
        sheet_view.insert(
            0,
            ElementTree.Element(
                f"{{{self.OOXML_MAIN_NS}}}pane",
                {
                    "ySplit": "1",
                    "topLeftCell": "A2",
                    "activePane": "bottomLeft",
                    "state": "frozen",
                },
            ),
        )
        sheet_view.insert(
            1,
            ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}selection", {"pane": "bottomLeft"}),
        )

        sheet_format = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetFormatPr")
        if sheet_format is None:
            sheet_format = ElementTree.Element(
                f"{{{self.OOXML_MAIN_NS}}}sheetFormatPr",
                {
                    "defaultRowHeight": self.FORMULA_DEFAULT_ROW_HEIGHT,
                    f"{{{self.OOXML_X14AC_NS}}}dyDescent": "0.25",
                },
            )
            insert_at = list(root).index(sheet_views) + 1 if sheet_views is not None else 0
            root.insert(insert_at, sheet_format)
        else:
            sheet_format.set("defaultRowHeight", self.FORMULA_DEFAULT_ROW_HEIGHT)

        auto_filter = root.find(f"{{{self.OOXML_MAIN_NS}}}autoFilter")
        if auto_filter is None:
            auto_filter = ElementTree.Element(
                f"{{{self.OOXML_MAIN_NS}}}autoFilter",
                {"ref": auto_filter_ref},
            )
            sheet_data = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetData")
            insert_at = list(root).index(sheet_data) + 1 if sheet_data is not None else len(list(root))
            root.insert(insert_at, auto_filter)
        else:
            auto_filter.set("ref", auto_filter_ref)

    def _set_country_summary_column_widths(self, root: ElementTree.Element) -> None:
        columns = root.find(f"{{{self.OOXML_MAIN_NS}}}cols")
        if columns is None:
            columns = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}cols")
            sheet_data = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetData")
            insert_at = list(root).index(sheet_data) if sheet_data is not None else len(list(root))
            root.insert(insert_at, columns)
        for column in list(columns):
            columns.remove(column)
        for column_index, width in [(1, "18"), (2, "18"), (3, "20"), (4, "20"), (5, "20"), (6, "20")]:
            columns.append(ElementTree.Element(
                f"{{{self.OOXML_MAIN_NS}}}col",
                {
                    "min": str(column_index),
                    "max": str(column_index),
                    "width": width,
                    "customWidth": "1",
                },
            ))

    def _date_cell_xml(self, row_idx: int, col_idx: int, value: Any, style_id: int) -> str:
        parsed = self._to_datetime(value)
        if parsed is None:
            return self._cell_xml(row_idx, col_idx, value, style_id)
        return self._cell_xml(row_idx, col_idx, to_excel(parsed), style_id)

    def _cell_xml(
        self,
        row_idx: int,
        col_idx: int,
        value: Any,
        style_id: Optional[int],
        formula: Optional[str] = None,
    ) -> str:
        ref = f"{openpyxl.utils.get_column_letter(col_idx)}{row_idx}"
        style_attr = f' s="{style_id}"' if style_id is not None else ""
        if formula:
            cached = "" if self._is_blank(value) else f"<v>{self._format_excel_number(value)}</v>"
            return f'<c r="{ref}"{style_attr}><f>{escape(formula)}</f>{cached}</c>'

        if self._is_blank(value):
            return f'<c r="{ref}"{style_attr}/>'

        if isinstance(value, bool):
            return f'<c r="{ref}"{style_attr} t="b"><v>{1 if value else 0}</v></c>'

        if self._is_number(value):
            return f'<c r="{ref}"{style_attr}><v>{self._format_excel_number(value)}</v></c>'

        text = escape(str(value))
        return (
            f'<c r="{ref}"{style_attr} t="inlineStr">'
            f'<is><t xml:space="preserve">{text}</t></is></c>'
        )

    @staticmethod
    def _is_number(value: Any) -> bool:
        if isinstance(value, bool):
            return False
        return isinstance(value, (int, float)) and not pd.isna(value)

    @staticmethod
    def _format_excel_number(value: Any) -> str:
        return format(float(value), ".15g")

    @staticmethod
    def _style_id(style_ids: Optional[Dict[str, int]], key: str, fallback: int) -> int:
        if not style_ids:
            return fallback
        return style_ids.get(key, fallback)

    @staticmethod
    def _result_header_style(col_idx: int) -> int:
        if col_idx == 1:
            return 32
        if col_idx == 18:
            return 34
        return 33

    @staticmethod
    def _result_data_style(col_idx: int) -> int:
        if col_idx == 1:
            return 35
        if col_idx in {7, 8}:
            return 37
        if col_idx in {15, 16, 17}:
            return 39
        if col_idx == 18:
            return 40
        return 36

    def _updated_styles_xml(self, xml_bytes: bytes) -> Tuple[bytes, Dict[str, int]]:
        root = ElementTree.fromstring(xml_bytes)
        fills = root.find(f"{{{self.OOXML_MAIN_NS}}}fills")
        cell_xfs = root.find(f"{{{self.OOXML_MAIN_NS}}}cellXfs")
        if fills is None or cell_xfs is None:
            return xml_bytes, {
                "factory_price_conflict": self._result_data_style(15),
                "y2y_positive_dxf": 0,
                "y2y_negative_dxf": 0,
            }

        conflict_fill_id = self._find_or_append_solid_fill(fills, "FFFFF2CC")
        normal_price_style = cell_xfs[self._result_data_style(15)]
        conflict_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            normal_price_style,
            conflict_fill_id,
        )
        formula_text_style_id = self._find_or_append_centered_style(
            cell_xfs,
            cell_xfs[self.COUNTRY_SUMMARY_TEXT_STYLE],
        )
        formula_quantity_style_id = self._find_or_append_centered_style(
            cell_xfs,
            cell_xfs[self.COUNTRY_SUMMARY_TEXT_STYLE],
            num_fmt_id="3",
        )
        formula_percent_style_id = self._find_or_append_centered_style(
            cell_xfs,
            cell_xfs[self.COUNTRY_SUMMARY_PERCENT_STYLE],
        )
        formula_currency_style_id = self._find_or_append_centered_style(
            cell_xfs,
            cell_xfs[self.COUNTRY_SUMMARY_CURRENCY_STYLE],
        )
        country_header_style_id = self._find_or_append_centered_style(
            cell_xfs,
            cell_xfs[self.COUNTRY_SUMMARY_HEADER_STYLE],
        )
        country_light_fill_id = self._find_or_append_solid_fill(fills, self.COUNTRY_SUMMARY_LIGHT_FILL_RGB)
        country_gray_fill_id = self._find_or_append_solid_fill(fills, self.COUNTRY_SUMMARY_GRAY_FILL_RGB)
        country_light_text_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_text_style_id],
            country_light_fill_id,
        )
        country_light_quantity_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_quantity_style_id],
            country_light_fill_id,
        )
        country_light_currency_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_currency_style_id],
            country_light_fill_id,
        )
        country_gray_text_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_text_style_id],
            country_gray_fill_id,
        )
        country_gray_percent_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_percent_style_id],
            country_gray_fill_id,
        )
        monthly_year_total_fill_id = self._find_or_append_solid_fill(fills, self.MONTHLY_YEAR_TOTAL_FILL_RGB)
        monthly_year_total_text_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_text_style_id],
            monthly_year_total_fill_id,
        )
        monthly_year_total_quantity_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_quantity_style_id],
            monthly_year_total_fill_id,
        )
        monthly_year_total_currency_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_currency_style_id],
            monthly_year_total_fill_id,
        )
        ship_total_fill_id = self._find_or_append_solid_fill(fills, self.SHIP_METHOD_TOTAL_FILL_RGB)
        ship_total_text_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_text_style_id],
            ship_total_fill_id,
        )
        ship_total_quantity_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_quantity_style_id],
            ship_total_fill_id,
        )
        ship_total_percent_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_percent_style_id],
            ship_total_fill_id,
        )
        ship_total_currency_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_currency_style_id],
            ship_total_fill_id,
        )
        ship_group_total_fill_id = self._find_or_append_solid_fill(fills, self.SHIP_METHOD_GROUP_TOTAL_FILL_RGB)
        ship_group_total_text_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_text_style_id],
            ship_group_total_fill_id,
        )
        ship_group_total_quantity_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_quantity_style_id],
            ship_group_total_fill_id,
        )
        ship_group_total_percent_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_percent_style_id],
            ship_group_total_fill_id,
        )
        ship_group_total_currency_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_currency_style_id],
            ship_group_total_fill_id,
        )
        ship_factory_total_fill_id = self._find_or_append_solid_fill(fills, self.SHIP_METHOD_FACTORY_TOTAL_FILL_RGB)
        ship_factory_total_text_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_text_style_id],
            ship_factory_total_fill_id,
        )
        ship_factory_total_quantity_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_quantity_style_id],
            ship_factory_total_fill_id,
        )
        ship_factory_total_percent_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_percent_style_id],
            ship_factory_total_fill_id,
        )
        ship_factory_total_currency_style_id = self._find_or_append_style_with_fill(
            cell_xfs,
            cell_xfs[formula_currency_style_id],
            ship_factory_total_fill_id,
        )
        y2y_positive_dxf_id = self._find_or_append_conditional_format_dxf(
            root,
            fill_rgb="FFC6EFCE",
            font_rgb="FF006100",
        )
        y2y_negative_dxf_id = self._find_or_append_conditional_format_dxf(
            root,
            fill_rgb="FFFFC7CE",
            font_rgb="FF9C0006",
        )
        centered_style_ids = {
            f"centered_{style_index}": self._find_or_append_centered_style(cell_xfs, style)
            for style_index, style in enumerate(list(cell_xfs))
        }
        fills.set("count", str(len(list(fills))))
        cell_xfs.set("count", str(len(list(cell_xfs))))
        style_map = {
            "factory_price_conflict": conflict_style_id,
            "formula_text": formula_text_style_id,
            "formula_quantity": formula_quantity_style_id,
            "formula_percent": formula_percent_style_id,
            "formula_currency": formula_currency_style_id,
            "country_header": country_header_style_id,
            "formula_total_text": ship_total_text_style_id,
            "formula_total_quantity": ship_total_quantity_style_id,
            "formula_total_percent": ship_total_percent_style_id,
            "formula_total_currency": ship_total_currency_style_id,
            "formula_group_total_text": ship_group_total_text_style_id,
            "formula_group_total_quantity": ship_group_total_quantity_style_id,
            "formula_group_total_percent": ship_group_total_percent_style_id,
            "formula_group_total_currency": ship_group_total_currency_style_id,
            "country_light_text": country_light_text_style_id,
            "country_light_quantity": country_light_quantity_style_id,
            "country_light_currency": country_light_currency_style_id,
            "country_gray_text": country_gray_text_style_id,
            "country_gray_percent": country_gray_percent_style_id,
            "monthly_year_total_text": monthly_year_total_text_style_id,
            "monthly_year_total_quantity": monthly_year_total_quantity_style_id,
            "monthly_year_total_currency": monthly_year_total_currency_style_id,
            "ship_method_total_text": ship_total_text_style_id,
            "ship_method_total_quantity": ship_total_quantity_style_id,
            "ship_method_total_percent": ship_total_percent_style_id,
            "ship_method_total_currency": ship_total_currency_style_id,
            "ship_method_group_total_text": ship_group_total_text_style_id,
            "ship_method_group_total_quantity": ship_group_total_quantity_style_id,
            "ship_method_group_total_percent": ship_group_total_percent_style_id,
            "ship_method_group_total_currency": ship_group_total_currency_style_id,
            "ship_method_factory_total_text": ship_factory_total_text_style_id,
            "ship_method_factory_total_quantity": ship_factory_total_quantity_style_id,
            "ship_method_factory_total_percent": ship_factory_total_percent_style_id,
            "ship_method_factory_total_currency": ship_factory_total_currency_style_id,
            "y2y_positive_dxf": y2y_positive_dxf_id,
            "y2y_negative_dxf": y2y_negative_dxf_id,
        }
        style_map.update(centered_style_ids)
        return self._serialize_spreadsheet_xml(root), style_map

    def _find_or_append_solid_fill(self, fills: ElementTree.Element, rgb: str) -> int:
        for index, fill in enumerate(list(fills)):
            fg_color = fill.find(f".//{{{self.OOXML_MAIN_NS}}}fgColor")
            if fg_color is not None and fg_color.attrib.get("rgb") == rgb:
                return index

        fill = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}fill")
        pattern = ElementTree.SubElement(fill, f"{{{self.OOXML_MAIN_NS}}}patternFill", {"patternType": "solid"})
        ElementTree.SubElement(pattern, f"{{{self.OOXML_MAIN_NS}}}fgColor", {"rgb": rgb})
        ElementTree.SubElement(pattern, f"{{{self.OOXML_MAIN_NS}}}bgColor", {"rgb": rgb})
        fills.append(fill)
        return len(list(fills)) - 1

    def _find_or_append_conditional_format_dxf(
        self,
        root: ElementTree.Element,
        fill_rgb: str,
        font_rgb: str,
    ) -> int:
        dxfs = root.find(f"{{{self.OOXML_MAIN_NS}}}dxfs")
        if dxfs is None:
            dxfs = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}dxfs", {"count": "0"})
            table_styles = root.find(f"{{{self.OOXML_MAIN_NS}}}tableStyles")
            if table_styles is not None:
                root.insert(list(root).index(table_styles), dxfs)
            else:
                root.append(dxfs)

        dxf = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}dxf")
        font = ElementTree.SubElement(dxf, f"{{{self.OOXML_MAIN_NS}}}font")
        ElementTree.SubElement(font, f"{{{self.OOXML_MAIN_NS}}}color", {"rgb": font_rgb})
        fill = ElementTree.SubElement(dxf, f"{{{self.OOXML_MAIN_NS}}}fill")
        pattern = ElementTree.SubElement(fill, f"{{{self.OOXML_MAIN_NS}}}patternFill", {"patternType": "solid"})
        ElementTree.SubElement(pattern, f"{{{self.OOXML_MAIN_NS}}}fgColor", {"rgb": fill_rgb})
        ElementTree.SubElement(pattern, f"{{{self.OOXML_MAIN_NS}}}bgColor", {"rgb": fill_rgb})

        target_key = self._style_identity(dxf)
        for index, existing_dxf in enumerate(list(dxfs)):
            if self._style_identity(existing_dxf) == target_key:
                return index

        dxfs.append(dxf)
        dxfs.set("count", str(len(list(dxfs))))
        return len(list(dxfs)) - 1

    def _find_or_append_style_with_fill(
        self,
        cell_xfs: ElementTree.Element,
        base_style: ElementTree.Element,
        fill_id: int,
    ) -> int:
        base_attrib = dict(base_style.attrib)
        base_attrib["fillId"] = str(fill_id)
        base_attrib["applyFill"] = "1"
        style = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}xf", base_attrib)
        for child in list(base_style):
            style.append(ElementTree.fromstring(ElementTree.tostring(child)))
        target_key = self._style_identity(style)
        for index, existing_style in enumerate(list(cell_xfs)):
            if self._style_identity(existing_style) == target_key:
                return index
        cell_xfs.append(style)
        return len(list(cell_xfs)) - 1

    def _find_or_append_centered_style(
        self,
        cell_xfs: ElementTree.Element,
        base_style: ElementTree.Element,
        num_fmt_id: Optional[str] = None,
    ) -> int:
        base_attrib = dict(base_style.attrib)
        if num_fmt_id is not None:
            base_attrib["numFmtId"] = num_fmt_id
            base_attrib["applyNumberFormat"] = "1"
        base_attrib["applyAlignment"] = "1"

        style = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}xf", base_attrib)
        has_alignment = False
        for child in list(base_style):
            cloned_child = ElementTree.fromstring(ElementTree.tostring(child))
            if cloned_child.tag == f"{{{self.OOXML_MAIN_NS}}}alignment":
                cloned_child.set("horizontal", "center")
                cloned_child.set("vertical", "center")
                has_alignment = True
            style.append(cloned_child)
        if not has_alignment:
            style.append(ElementTree.Element(
                f"{{{self.OOXML_MAIN_NS}}}alignment",
                {"horizontal": "center", "vertical": "center"},
            ))

        target_key = self._style_identity(style)
        for index, existing_style in enumerate(list(cell_xfs)):
            if self._style_identity(existing_style) == target_key:
                return index
        cell_xfs.append(style)
        return len(list(cell_xfs)) - 1

    @staticmethod
    def _style_identity(style: ElementTree.Element) -> Tuple[Dict[str, str], Tuple[bytes, ...]]:
        return (
            dict(style.attrib),
            tuple(ElementTree.tostring(child) for child in list(style)),
        )

    def _updated_table_xml(
        self,
        xml_bytes: bytes,
        table_ref: str,
        calculated_columns: Optional[Dict[str, str]] = None,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        root.set("ref", table_ref)
        auto_filter = root.find(f"{{{self.OOXML_MAIN_NS}}}autoFilter")
        if auto_filter is not None:
            auto_filter.set("ref", table_ref)
        table_columns = root.find(f"{{{self.OOXML_MAIN_NS}}}tableColumns")
        if table_columns is None:
            table_columns = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}tableColumns")
            table_style = root.find(f"{{{self.OOXML_MAIN_NS}}}tableStyleInfo")
            insert_at = list(root).index(table_style) if table_style is not None else len(list(root))
            root.insert(insert_at, table_columns)
        for table_column in list(table_columns):
            table_columns.remove(table_column)
        calculated_columns = calculated_columns or {}
        for column_index, header in enumerate(self.RESULT_HEADERS, 1):
            table_column = ElementTree.SubElement(
                table_columns,
                f"{{{self.OOXML_MAIN_NS}}}tableColumn",
                {"id": str(column_index), "name": header},
            )
            formula_text = calculated_columns.get(header)
            if formula_text is not None:
                formula = ElementTree.SubElement(
                    table_column,
                    f"{{{self.OOXML_MAIN_NS}}}calculatedColumnFormula",
                )
                formula.text = formula_text
        table_columns.set("count", str(len(self.RESULT_HEADERS)))
        return self._serialize_spreadsheet_xml(root)

    def _updated_pivot_cache_xml(
        self,
        xml_bytes: bytes,
        table_ref: str,
        factory_shared_items: Optional[List[Optional[str]]] = None,
        pivot_cache_extension_id: Optional[str] = None,
        clear_pivot_cache_extension_id: bool = False,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        root.set("refreshOnLoad", "1")
        root.set("enableRefresh", "1")
        root.set("recordCount", "0")
        source = root.find(f".//{{{self.OOXML_MAIN_NS}}}worksheetSource")
        if source is not None:
            source.set("sheet", "Result")
            source.set("ref", table_ref)
        self._sync_result_pivot_cache_fields(root)
        self._reset_pivot_cache_shared_items(root, factory_shared_items)
        if pivot_cache_extension_id is not None or clear_pivot_cache_extension_id:
            self._set_pivot_cache_extension_id(root, pivot_cache_extension_id)
        return self._serialize_spreadsheet_xml(root)

    def _sync_result_pivot_cache_fields(self, root: ElementTree.Element) -> None:
        cache_fields = root.find(f"{{{self.OOXML_MAIN_NS}}}cacheFields")
        if cache_fields is None:
            return
        field_nodes = cache_fields.findall(f"{{{self.OOXML_MAIN_NS}}}cacheField")
        field_names = [node.attrib.get("name", "") for node in field_nodes]
        if "Freight Pay Method" in field_names:
            return
        try:
            insert_at = field_names.index("Shipment Method") + 1
        except ValueError:
            return
        freight_field = ElementTree.Element(
            f"{{{self.OOXML_MAIN_NS}}}cacheField",
            {"name": "Freight Pay Method", "numFmtId": "0"},
        )
        ElementTree.SubElement(
            freight_field,
            f"{{{self.OOXML_MAIN_NS}}}sharedItems",
            {"count": "0"},
        )
        cache_fields.insert(insert_at, freight_field)
        cache_fields.set("count", str(len(list(cache_fields))))

    def _set_pivot_cache_extension_id(
        self,
        root: ElementTree.Element,
        pivot_cache_id: Optional[str],
    ) -> None:
        for cache_definition in root.findall(f".//{{{self.OOXML_X14_NS}}}pivotCacheDefinition"):
            if pivot_cache_id is None:
                cache_definition.attrib.pop("pivotCacheId", None)
            else:
                cache_definition.set("pivotCacheId", pivot_cache_id)
            return

    def _reset_pivot_cache_shared_items(
        self,
        root: ElementTree.Element,
        factory_shared_items: Optional[List[Optional[str]]] = None,
    ) -> None:
        cache_fields = root.find(f"{{{self.OOXML_MAIN_NS}}}cacheFields")
        if cache_fields is None:
            return

        for cache_field in cache_fields.findall(f"{{{self.OOXML_MAIN_NS}}}cacheField"):
            has_field_group = cache_field.find(f"{{{self.OOXML_MAIN_NS}}}fieldGroup") is not None
            is_calculated_field = "formula" in cache_field.attrib and cache_field.attrib.get("databaseField") == "0"
            # 分组字段的 fieldGroup 会引用 sharedItems 的分组索引；删除后 Excel 会判定 PivotCache 损坏。
            if has_field_group:
                continue
            for child in list(cache_field):
                if child.tag == f"{{{self.OOXML_MAIN_NS}}}sharedItems":
                    cache_field.remove(child)
            if not is_calculated_field:
                if cache_field.attrib.get("name") == "Factory" and factory_shared_items:
                    self._append_factory_shared_items(cache_field, factory_shared_items)
                else:
                    ElementTree.SubElement(
                        cache_field,
                        f"{{{self.OOXML_MAIN_NS}}}sharedItems",
                        {"count": "0"},
                    )

    def _append_factory_shared_items(
        self,
        cache_field: ElementTree.Element,
        values: List[Optional[str]],
    ) -> None:
        attrs = {"count": str(len(values))}
        if any(value is None for value in values):
            attrs["containsBlank"] = "1"
        if any(value is not None for value in values):
            attrs["containsString"] = "1"
        shared_items = ElementTree.SubElement(
            cache_field,
            f"{{{self.OOXML_MAIN_NS}}}sharedItems",
            attrs,
        )
        for value in values:
            if value is None:
                ElementTree.SubElement(shared_items, f"{{{self.OOXML_MAIN_NS}}}m")
            else:
                ElementTree.SubElement(shared_items, f"{{{self.OOXML_MAIN_NS}}}s", {"v": value})

    def _with_pivot_table_definition(self, xml_bytes: bytes, relationship_id: str) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        rel_attr = f"{{{self.OOXML_REL_NS}}}id"
        for child in root.findall(f"{{{self.OOXML_MAIN_NS}}}pivotTableDefinition"):
            if child.attrib.get(rel_attr) == relationship_id:
                return self._serialize_spreadsheet_xml(root)

        pivot_definition = ElementTree.Element(
            f"{{{self.OOXML_MAIN_NS}}}pivotTableDefinition",
            {rel_attr: relationship_id},
        )
        ext_list_tag = f"{{{self.OOXML_MAIN_NS}}}extLst"
        for index, child in enumerate(list(root)):
            if child.tag == ext_list_tag:
                root.insert(index, pivot_definition)
                break
        else:
            root.append(pivot_definition)
        return self._serialize_spreadsheet_xml(root)

    def _pivot_cache_definition_xml(
        self,
        sheet_name: str,
        source_ref: str,
        fields: List[Tuple[str, str]],
    ) -> bytes:
        cache_fields = []
        for name, num_fmt_id in fields:
            if num_fmt_id in {"3", "10", "166"}:
                shared_items = '<sharedItems containsBlank="1" containsNumber="1"/>'
            else:
                shared_items = '<sharedItems containsBlank="1"/>'
            cache_fields.append(
                f'<cacheField name="{escape(name)}" numFmtId="{num_fmt_id}">{shared_items}</cacheField>'
            )

        xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<pivotCacheDefinition xmlns="{self.OOXML_MAIN_NS}" xmlns:r="{self.OOXML_REL_NS}" '
            'r:id="rId1" refreshOnLoad="1" enableRefresh="1" recordCount="0" '
            'createdVersion="5" refreshedVersion="5" minRefreshableVersion="3">'
            '<cacheSource type="worksheet">'
            f'<worksheetSource ref="{source_ref}" sheet="{escape(sheet_name)}"/>'
            '</cacheSource>'
            f'<cacheFields count="{len(fields)}">{"".join(cache_fields)}</cacheFields>'
            '</pivotCacheDefinition>'
        )
        return xml.encode("utf-8")

    def _empty_pivot_cache_records_xml(self) -> bytes:
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<pivotCacheRecords xmlns="{self.OOXML_MAIN_NS}" xmlns:r="{self.OOXML_REL_NS}" count="0"/>'
        ).encode("utf-8")

    def _pivot_cache_relationship_xml(self, cache_index: int) -> bytes:
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<Relationships xmlns="{self.OPC_RELATIONSHIPS_NS}">'
            '<Relationship Id="rId1" '
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheRecords" '
            f'Target="pivotCacheRecords{cache_index}.xml"/>'
            '</Relationships>'
        ).encode("utf-8")

    def _updated_pivot_table_xml(
        self,
        xml_bytes: bytes,
        cache_id: str,
        row_fields: List[int],
        column_fields: List[int],
        data_fields: List[Tuple[str, int, Optional[str], str]],
        field_count: int,
        location_ref: Optional[str] = None,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        root.set("cacheId", cache_id)
        if location_ref:
            location = root.find(f"{{{self.OOXML_MAIN_NS}}}location")
            if location is not None:
                location.set("ref", location_ref)
        self._replace_pivot_child(root, "pivotFields", self._pivot_fields_element(
            field_count,
            row_fields,
            [field for field in column_fields if field >= 0],
            [field_index for _, field_index, _, _ in data_fields],
        ))
        self._replace_pivot_child(root, "rowFields", self._pivot_axis_fields_element("rowFields", row_fields))
        self._replace_pivot_child(root, "colFields", self._pivot_axis_fields_element("colFields", column_fields))
        self._replace_pivot_child(root, "dataFields", self._pivot_data_fields_element(data_fields))
        self._remove_pivot_runtime_children(root)
        return self._serialize_spreadsheet_xml(root)

    def _remove_pivot_runtime_children(self, root: ElementTree.Element) -> None:
        # Excel 会在刷新时重建这些 item/format 缓存；保留旧缓存容易让 Excel 2013 判定 PivotTable 损坏。
        runtime_child_names = {
            "rowItems",
            "colItems",
            "formats",
            "conditionalFormats",
            "chartFormats",
            "extLst",
        }
        runtime_tags = {f"{{{self.OOXML_MAIN_NS}}}{name}" for name in runtime_child_names}
        for child in list(root):
            if child.tag in runtime_tags:
                root.remove(child)

    def _replace_pivot_child(
        self,
        root: ElementTree.Element,
        child_name: str,
        replacement: ElementTree.Element,
    ) -> None:
        tag = f"{{{self.OOXML_MAIN_NS}}}{child_name}"
        for index, child in enumerate(list(root)):
            if child.tag == tag:
                root.remove(child)
                root.insert(index, replacement)
                return
        root.append(replacement)

    def _pivot_fields_element(
        self,
        field_count: int,
        row_fields: List[int],
        column_fields: List[int],
        data_field_indexes: List[int],
    ) -> ElementTree.Element:
        root = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}pivotFields", {"count": str(field_count)})
        for index in range(field_count):
            attrs = {"compact": "0", "outline": "0", "showAll": "0"}
            if index in row_fields:
                attrs["axis"] = "axisRow"
            elif index in column_fields:
                attrs["axis"] = "axisCol"
            if index in data_field_indexes:
                attrs["dataField"] = "1"
            ElementTree.SubElement(root, f"{{{self.OOXML_MAIN_NS}}}pivotField", attrs)
        return root

    def _pivot_axis_fields_element(self, name: str, fields: List[int]) -> ElementTree.Element:
        root = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}{name}", {"count": str(len(fields))})
        for field in fields:
            ElementTree.SubElement(root, f"{{{self.OOXML_MAIN_NS}}}field", {"x": str(field)})
        return root

    def _pivot_data_fields_element(
        self,
        data_fields: List[Tuple[str, int, Optional[str], str]],
    ) -> ElementTree.Element:
        root = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}dataFields", {"count": str(len(data_fields))})
        for name, field_index, subtotal, num_fmt_id in data_fields:
            attrs = {"name": name, "fld": str(field_index), "numFmtId": num_fmt_id}
            if subtotal:
                attrs["subtotal"] = subtotal
            ElementTree.SubElement(root, f"{{{self.OOXML_MAIN_NS}}}dataField", attrs)
        return root

    def _y2y_chart_data_pivot_table_xml(self, xml_bytes: bytes, location_ref: str) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        location = root.find(f"{{{self.OOXML_MAIN_NS}}}location")
        if location is not None:
            location.set("ref", location_ref)

        self._replace_pivot_child(root, "pivotFields", self._pivot_fields_element(
            19,
            [7],
            [18],
            [13, 17],
        ))
        self._replace_pivot_child(root, "rowFields", self._pivot_axis_fields_element("rowFields", [7]))
        self._replace_pivot_child(root, "colFields", self._pivot_axis_fields_element("colFields", [18, -2]))
        self._replace_pivot_child(root, "dataFields", self._y2y_chart_data_fields_element())
        self._remove_pivot_runtime_children(root)
        return self._serialize_spreadsheet_xml(root)

    def _y2y_summary_pivot_table_xml(self, xml_bytes: bytes) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        root.set("cacheId", "214")
        self._replace_pivot_child(root, "pivotFields", self._pivot_fields_element(
            19,
            [18, 7],
            [],
            [13, 17],
        ))
        self._replace_pivot_child(root, "rowFields", self._pivot_axis_fields_element("rowFields", [18, 7]))
        self._replace_pivot_child(root, "colFields", self._pivot_axis_fields_element("colFields", [-2]))
        self._replace_pivot_child(root, "dataFields", self._y2y_chart_data_fields_element())
        self._remove_pivot_runtime_children(root)
        return self._serialize_spreadsheet_xml(root)

    def _y2y_chart_data_fields_element(self) -> ElementTree.Element:
        root = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}dataFields", {"count": "4"})
        ElementTree.SubElement(
            root,
            f"{{{self.OOXML_MAIN_NS}}}dataField",
            {"name": "Quantity (Y)", "fld": "13", "numFmtId": "3"},
        )
        ElementTree.SubElement(
            root,
            f"{{{self.OOXML_MAIN_NS}}}dataField",
            {
                "name": "Y2Y - Qty",
                "fld": "13",
                "showDataAs": "percentDiff",
                "baseField": "18",
                "baseItem": "1048828",
                "numFmtId": "9",
            },
        )
        ElementTree.SubElement(
            root,
            f"{{{self.OOXML_MAIN_NS}}}dataField",
            {"name": "TMS Amount (USD)", "fld": "17", "numFmtId": "166"},
        )
        ElementTree.SubElement(
            root,
            f"{{{self.OOXML_MAIN_NS}}}dataField",
            {
                "name": "Y2Y - Amount",
                "fld": "17",
                "showDataAs": "percentDiff",
                "baseField": "18",
                "baseItem": "1048828",
                "numFmtId": "9",
            },
        )
        return root

    def _y2y_quantity_chart_xml(self, years: List[int], value_cache: List[List[Any]]) -> bytes:
        return self._y2y_bar_chart_xml(
            years=years,
            title="Y2Y Quantity",
            series_label="Quantity (Y)",
            value_offset=0,
            value_number_format="#,##0",
            value_cache=value_cache,
        )

    def _y2y_qty_percent_chart_xml(self, years: List[int], value_cache: List[List[Any]]) -> bytes:
        return self._y2y_line_chart_xml(
            years=years[1:],
            title="Y2Y Qty %",
            series_label="Y2Y - Qty",
            value_offset=1,
            value_number_format="0%",
            start_year_index=1,
            category_column=self.Y2Y_CHART_SOURCE_START_COLUMN,
            value_cache=value_cache,
        )

    def _y2y_bar_chart_xml(
        self,
        years: List[int],
        title: str,
        series_label: str,
        value_offset: int,
        value_number_format: str,
        value_cache: List[List[Any]],
        start_row: int = 41,
    ) -> bytes:
        end_row = start_row + 11
        category_ref = self._y2y_chart_range(self.Y2Y_CHART_SOURCE_START_COLUMN, start_row, end_row)
        category_cache = self._y2y_month_labels()
        series = [
            self._chart_series_xml(
                index=index,
                name=f"{year} - {series_label}",
                category_ref=category_ref,
                value_ref=self._y2y_chart_range(
                    self._y2y_chart_value_column(index, value_offset),
                    start_row,
                    end_row,
                ),
                category_cache=category_cache,
                value_cache=value_cache[index] if index < len(value_cache) else [],
            )
            for index, year in enumerate(years)
        ]
        escaped_value_number_format = escape(value_number_format, {'"': "&quot;"})
        xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<c:chartSpace xmlns:c="{self.OOXML_CHART_NS}" '
            f'xmlns:a="{self.OOXML_DRAWING_MAIN_NS}" '
            f'xmlns:r="{self.OOXML_REL_NS}">'
            '<c:date1904 val="0"/><c:lang val="en-US"/><c:roundedCorners val="0"/>'
            '<c:chart>'
            '<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r>'
            f'<a:rPr lang="en-US" sz="1400"/><a:t>{escape(title)}</a:t>'
            '</a:r></a:p></c:rich></c:tx><c:layout/></c:title>'
            '<c:autoTitleDeleted val="0"/>'
            '<c:plotArea><c:layout/>'
            '<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>'
            f'{"".join(series)}'
            '<c:gapWidth val="150"/>'
            '<c:axId val="100001"/><c:axId val="100002"/></c:barChart>'
            '<c:catAx><c:axId val="100001"/><c:scaling><c:orientation val="minMax"/></c:scaling>'
            '<c:delete val="0"/><c:axPos val="b"/><c:tickLblPos val="nextTo"/>'
            '<c:crossAx val="100002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/>'
            '<c:lblOffset val="100"/></c:catAx>'
            '<c:valAx><c:axId val="100002"/><c:scaling><c:orientation val="minMax"/></c:scaling>'
            f'<c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="{escaped_value_number_format}" sourceLinked="0"/>'
            '<c:tickLblPos val="nextTo"/><c:crossAx val="100001"/><c:crosses val="autoZero"/>'
            '<c:crossBetween val="between"/></c:valAx>'
            '</c:plotArea>'
            '<c:legend><c:legendPos val="b"/><c:layout/><c:overlay val="0"/></c:legend>'
            '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/><c:showDLblsOverMax val="0"/>'
            '</c:chart>'
            '<c:printSettings><c:headerFooter/><c:pageMargins b="0.75" l="0.7" r="0.7" t="0.75" '
            'header="0.3" footer="0.3"/><c:pageSetup/></c:printSettings>'
            '</c:chartSpace>'
        )
        return xml.encode("utf-8")

    def _y2y_line_chart_xml(
        self,
        years: List[int],
        title: str,
        series_label: str,
        value_offset: int,
        value_number_format: str,
        start_year_index: int = 0,
        category_column: str = Y2Y_CHART_SOURCE_START_COLUMN,
        value_start_column: Optional[str] = None,
        value_cache: Optional[List[List[Any]]] = None,
        start_row: int = 41,
    ) -> bytes:
        end_row = start_row + 11
        category_ref = self._y2y_chart_range(category_column, start_row, end_row)
        category_cache = self._y2y_month_labels()
        value_start_index = (
            openpyxl.utils.column_index_from_string(value_start_column)
            if value_start_column
            else None
        )
        series = [
            self._chart_series_xml(
                index=index,
                name=f"{year} - {series_label}",
                category_ref=category_ref,
                value_ref=self._y2y_chart_range(
                    (
                        openpyxl.utils.get_column_letter(value_start_index + index)
                        if value_start_index is not None
                        else self._y2y_chart_value_column(start_year_index + index, value_offset)
                    ),
                    start_row,
                    end_row,
                ),
                marker=True,
                category_cache=category_cache,
                value_cache=value_cache[index] if value_cache is not None and index < len(value_cache) else [],
            )
            for index, year in enumerate(years)
        ]
        escaped_value_number_format = escape(value_number_format, {'"': "&quot;"})
        xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<c:chartSpace xmlns:c="{self.OOXML_CHART_NS}" '
            f'xmlns:a="{self.OOXML_DRAWING_MAIN_NS}" '
            f'xmlns:r="{self.OOXML_REL_NS}">'
            '<c:date1904 val="0"/><c:lang val="en-US"/><c:roundedCorners val="0"/>'
            '<c:chart>'
            '<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r>'
            f'<a:rPr lang="en-US" sz="1400"/><a:t>{escape(title)}</a:t>'
            '</a:r></a:p></c:rich></c:tx><c:layout/></c:title>'
            '<c:autoTitleDeleted val="0"/>'
            '<c:plotArea><c:layout/>'
            '<c:lineChart><c:grouping val="standard"/>'
            f'{"".join(series)}'
            '<c:axId val="100001"/><c:axId val="100002"/></c:lineChart>'
            '<c:catAx><c:axId val="100001"/><c:scaling><c:orientation val="minMax"/></c:scaling>'
            '<c:delete val="0"/><c:axPos val="b"/><c:tickLblPos val="nextTo"/>'
            '<c:crossAx val="100002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/>'
            '<c:lblOffset val="100"/></c:catAx>'
            '<c:valAx><c:axId val="100002"/><c:scaling><c:orientation val="minMax"/></c:scaling>'
            f'<c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="{escaped_value_number_format}" sourceLinked="0"/>'
            '<c:tickLblPos val="nextTo"/><c:crossAx val="100001"/><c:crosses val="autoZero"/>'
            '<c:crossBetween val="between"/></c:valAx>'
            '</c:plotArea>'
            '<c:legend><c:legendPos val="b"/><c:layout/><c:overlay val="0"/></c:legend>'
            '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/><c:showDLblsOverMax val="0"/>'
            '</c:chart>'
            '<c:printSettings><c:headerFooter/><c:pageMargins b="0.75" l="0.7" r="0.7" t="0.75" '
            'header="0.3" footer="0.3"/><c:pageSetup/></c:printSettings>'
            '</c:chartSpace>'
        )
        return xml.encode("utf-8")

    @classmethod
    def _y2y_chart_value_column(cls, year_index: int, metric_offset: int) -> str:
        base_index = openpyxl.utils.column_index_from_string(cls.Y2Y_CHART_SOURCE_START_COLUMN) + 1
        return openpyxl.utils.get_column_letter(base_index + year_index * 4 + metric_offset)

    @staticmethod
    def _y2y_chart_range(column: str, start_row: int, end_row: int) -> str:
        return f"'Y2Y Comparison(Qtty & Value)'!${column}${start_row}:${column}${end_row}"

    def _chart_series_xml(
        self,
        index: int,
        name: str,
        category_ref: str,
        value_ref: str,
        marker: bool = False,
        category_cache: Optional[List[Any]] = None,
        value_cache: Optional[List[Any]] = None,
    ) -> str:
        marker_xml = '<c:marker><c:symbol val="circle"/></c:marker>' if marker else ""
        string_cache_xml = self._chart_string_cache_xml(category_cache or [])
        number_cache_xml = self._chart_number_cache_xml(value_cache or [])
        return (
            f'<c:ser><c:idx val="{index}"/><c:order val="{index}"/>'
            f'<c:tx><c:v>{escape(name)}</c:v></c:tx>{marker_xml}'
            f'<c:cat><c:strRef><c:f>{escape(category_ref)}</c:f>'
            f'{string_cache_xml}</c:strRef></c:cat>'
            f'<c:val><c:numRef><c:f>{escape(value_ref)}</c:f>'
            f'{number_cache_xml}</c:numRef></c:val>'
            '</c:ser>'
        )

    def _chart_string_cache_xml(self, values: List[Any]) -> str:
        points = "".join(
            f'<c:pt idx="{index}"><c:v>{escape(str(value))}</c:v></c:pt>'
            for index, value in enumerate(values)
        )
        return f'<c:strCache><c:ptCount val="{len(values)}"/>{points}</c:strCache>'

    def _chart_number_cache_xml(self, values: List[Any]) -> str:
        points: List[str] = []
        for index, value in enumerate(values):
            if self._is_blank(value):
                points.append(f'<c:pt idx="{index}"><c:v/></c:pt>')
            else:
                points.append(
                    f'<c:pt idx="{index}"><c:v>{self._format_excel_number(value)}</c:v></c:pt>'
                )
        return (
            '<c:numCache><c:formatCode>General</c:formatCode>'
            f'<c:ptCount val="{len(values)}"/>{"".join(points)}</c:numCache>'
        )

    def _updated_y2y_drawing_xml(
        self,
        xml_bytes: bytes,
        include_qty_percent_chart: bool,
        preserve_slicer: bool = False,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        if not preserve_slicer:
            self._remove_drawing_slicer_anchors(root)
        self._ensure_y2y_chart_anchor(root, "Chart 1", "rId1", 9, 1, 17, 16, shape_id="2")
        if include_qty_percent_chart:
            self._ensure_y2y_chart_anchor(root, "Chart 2", "rId2", 9, 18, 17, 33, shape_id="4")
        else:
            self._remove_drawing_anchor(root, "Chart 2")
        return self._serialize_drawing_xml(root)

    def _remove_drawing_slicer_anchors(self, root: ElementTree.Element) -> None:
        for anchor in list(root):
            slicer = anchor.find(f".//{{{self.OOXML_DRAWING_SLICER_2010_NS}}}slicer")
            if slicer is not None:
                root.remove(anchor)

    def _remove_drawing_anchor(self, root: ElementTree.Element, chart_name: str) -> None:
        anchor = self._find_drawing_anchor(root, chart_name)
        if anchor is not None:
            root.remove(anchor)

    def _updated_y2y_sheet_without_slicer_xml(
        self,
        xml_bytes: bytes,
        qty_percent_chart_rows: List[List[Any]],
        preserve_slicer: bool = False,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        self._apply_y2y_native_sheet_format(root, style_ids)
        self._move_y2y_helper_cells_to_chart_source(root)
        ext_list = root.find(f"{{{self.OOXML_MAIN_NS}}}extLst")
        if ext_list is not None and not preserve_slicer:
            for extension in list(ext_list):
                slicer_list = extension.find(f".//{{{self.OOXML_X14_NS}}}slicerList")
                if slicer_list is not None:
                    ext_list.remove(extension)
            if not list(ext_list):
                root.remove(ext_list)
        if qty_percent_chart_rows:
            self._write_y2y_qty_percent_chart_source(root, qty_percent_chart_rows)
        return self._serialize_spreadsheet_xml(root)

    def _move_y2y_helper_cells_to_chart_source(self, root: ElementTree.Element) -> None:
        sheet_data = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetData")
        if sheet_data is None:
            return
        source_start_col = openpyxl.utils.column_index_from_string("AA")
        source_end_col = openpyxl.utils.column_index_from_string("AT")
        target_start_col = openpyxl.utils.column_index_from_string(self.Y2Y_CHART_SOURCE_START_COLUMN)
        target_end_col = target_start_col + (source_end_col - source_start_col)
        for row in sheet_data.findall(f"{{{self.OOXML_MAIN_NS}}}row"):
            row_index = self._worksheet_row_number(row)
            if row_index is None:
                continue
            if 38 <= row_index <= 53:
                moved_cells: List[ElementTree.Element] = []
                for cell in list(row.findall(f"{{{self.OOXML_MAIN_NS}}}c")):
                    ref = cell.attrib.get("r", "")
                    source_col_letters = "".join(char for char in ref if char.isalpha())
                    if not source_col_letters:
                        continue
                    source_col = openpyxl.utils.column_index_from_string(source_col_letters)
                    if source_start_col <= source_col <= source_end_col:
                        target_col = target_start_col + source_col - source_start_col
                        moved_cell = ElementTree.fromstring(ElementTree.tostring(cell, encoding="utf-8"))
                        moved_cell.set("r", f"{openpyxl.utils.get_column_letter(target_col)}{row_index}")
                        moved_cells.append(moved_cell)
                self._remove_cells_in_range(row, target_start_col, target_end_col)
                self._remove_cells_in_range(row, source_start_col, source_end_col)
                for moved_cell in moved_cells:
                    row.append(moved_cell)
                self._sort_row_cells(row)
            if 20 <= row_index <= 34:
                self._remove_cells_in_range(
                    row,
                    openpyxl.utils.column_index_from_string("I"),
                    openpyxl.utils.column_index_from_string("U"),
                )
            if row_index == 68:
                self._remove_cells_in_range(
                    row,
                    openpyxl.utils.column_index_from_string("D"),
                    openpyxl.utils.column_index_from_string("D"),
                )

    def _apply_y2y_native_sheet_format(
        self,
        root: ElementTree.Element,
        style_ids: Optional[Dict[str, int]] = None,
    ) -> None:
        sheet_views = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetViews")
        if sheet_views is None:
            sheet_views = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}sheetViews")
            dimension = root.find(f"{{{self.OOXML_MAIN_NS}}}dimension")
            insert_at = list(root).index(dimension) + 1 if dimension is not None else 0
            root.insert(insert_at, sheet_views)
        sheet_view = sheet_views.find(f"{{{self.OOXML_MAIN_NS}}}sheetView")
        if sheet_view is None:
            sheet_view = ElementTree.SubElement(sheet_views, f"{{{self.OOXML_MAIN_NS}}}sheetView", {"workbookViewId": "0"})
        for child in list(sheet_view):
            if child.tag in {
                f"{{{self.OOXML_MAIN_NS}}}pane",
                f"{{{self.OOXML_MAIN_NS}}}selection",
            }:
                sheet_view.remove(child)
        sheet_view.insert(
            0,
            ElementTree.Element(
                f"{{{self.OOXML_MAIN_NS}}}pane",
                {
                    "ySplit": "1",
                    "topLeftCell": "A2",
                    "activePane": "bottomLeft",
                    "state": "frozen",
                },
            ),
        )
        sheet_view.insert(
            1,
            ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}selection", {"pane": "bottomLeft"}),
        )

        sheet_format = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetFormatPr")
        if sheet_format is None:
            sheet_format = ElementTree.Element(
                f"{{{self.OOXML_MAIN_NS}}}sheetFormatPr",
                {
                    "defaultRowHeight": self.FORMULA_DEFAULT_ROW_HEIGHT,
                    f"{{{self.OOXML_X14AC_NS}}}dyDescent": "0.25",
                },
            )
            insert_at = list(root).index(sheet_views) + 1
            root.insert(insert_at, sheet_format)
        else:
            sheet_format.set("defaultRowHeight", self.FORMULA_DEFAULT_ROW_HEIGHT)

        sheet_data = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetData")
        if sheet_data is None:
            return
        first_row = self._find_or_create_sheet_row(sheet_data, 1)
        first_row.set("ht", self.FORMULA_HEADER_ROW_HEIGHT)
        first_row.set("customHeight", "1")

        columns = root.find(f"{{{self.OOXML_MAIN_NS}}}cols")
        if columns is None:
            columns = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}cols")
            root.insert(list(root).index(sheet_data), columns)
        for column in list(columns):
            columns.remove(column)
        helper_start_column = openpyxl.utils.column_index_from_string(self.Y2Y_CHART_SOURCE_START_COLUMN)
        y2y_column_widths = {
            **{column_index: "20" for column_index in range(3, 7)},
            **{column_index: "18" for column_index in range(helper_start_column, helper_start_column + 20)},
            1: "14",
            2: "14",
            7: "3",
        }
        if helper_start_column > 8:
            y2y_column_widths[8] = "14"
        if helper_start_column > 9:
            y2y_column_widths[9] = "14"
        for column_index in sorted(y2y_column_widths):
            columns.append(ElementTree.Element(
                f"{{{self.OOXML_MAIN_NS}}}col",
                {
                    "min": str(column_index),
                    "max": str(column_index),
                    "width": y2y_column_widths[column_index],
                    "customWidth": "1",
                },
            ))

        if not style_ids:
            return
        for row in sheet_data.findall(f"{{{self.OOXML_MAIN_NS}}}row"):
            row_index = self._worksheet_row_number(row)
            if row_index == 1:
                continue
            for cell in row.findall(f"{{{self.OOXML_MAIN_NS}}}c"):
                ref = cell.attrib.get("r", "")
                column_letters = "".join(char for char in ref if char.isalpha())
                if not column_letters:
                    continue
                column_index = openpyxl.utils.column_index_from_string(column_letters)
                if column_index < 1 or column_index > 25:
                    continue
                current_style_id = cell.attrib.get("s", "0")
                if not current_style_id.isdigit():
                    continue
                centered_style_id = style_ids.get(f"centered_{int(current_style_id)}")
                if centered_style_id is not None:
                    cell.set("s", str(centered_style_id))

    def _write_y2y_qty_percent_chart_source(
        self,
        root: ElementTree.Element,
        rows: List[List[Any]],
    ) -> None:
        sheet_data = root.find(f"{{{self.OOXML_MAIN_NS}}}sheetData")
        if sheet_data is None:
            sheet_data = ElementTree.SubElement(root, f"{{{self.OOXML_MAIN_NS}}}sheetData")

        start_row = 41
        start_col = openpyxl.utils.column_index_from_string("T")
        end_col = start_col + max((len(row) for row in rows), default=1) - 1
        for offset, values in enumerate(rows):
            row_index = start_row + offset
            row = self._find_or_create_sheet_row(sheet_data, row_index)
            self._remove_cells_in_range(row, start_col, end_col)
            for value_offset, value in enumerate(values):
                cell_xml = self._cell_xml(row_index, start_col + value_offset, value, None)
                row.append(ElementTree.fromstring(cell_xml))
            self._sort_row_cells(row)

        self._extend_sheet_dimension(root, end_col, start_row + len(rows) - 1)

    def _find_or_create_sheet_row(self, sheet_data: ElementTree.Element, row_index: int) -> ElementTree.Element:
        for row in sheet_data.findall(f"{{{self.OOXML_MAIN_NS}}}row"):
            if row.attrib.get("r") == str(row_index):
                return row
        row = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}row", {"r": str(row_index)})
        sheet_data.append(row)
        rows = list(sheet_data.findall(f"{{{self.OOXML_MAIN_NS}}}row"))
        rows.sort(key=lambda item: int(item.attrib.get("r", "0")))
        for child in list(sheet_data):
            sheet_data.remove(child)
        for child in rows:
            sheet_data.append(child)
        return row

    def _remove_cells_in_range(self, row: ElementTree.Element, start_col: int, end_col: int) -> None:
        for cell in list(row.findall(f"{{{self.OOXML_MAIN_NS}}}c")):
            ref = cell.attrib.get("r", "")
            column_letters = "".join(char for char in ref if char.isalpha())
            if not column_letters:
                continue
            column_index = openpyxl.utils.column_index_from_string(column_letters)
            if start_col <= column_index <= end_col:
                row.remove(cell)

    def _sort_row_cells(self, row: ElementTree.Element) -> None:
        cells = list(row.findall(f"{{{self.OOXML_MAIN_NS}}}c"))
        cells.sort(
            key=lambda cell: openpyxl.utils.column_index_from_string(
                "".join(char for char in cell.attrib.get("r", "") if char.isalpha()) or "A"
            )
        )
        for cell in list(row):
            row.remove(cell)
        for cell in cells:
            row.append(cell)

    def _extend_sheet_dimension(self, root: ElementTree.Element, end_col: int, end_row: int) -> None:
        dimension = root.find(f"{{{self.OOXML_MAIN_NS}}}dimension")
        if dimension is None:
            return
        ref = dimension.attrib.get("ref", "A1")
        _, _, end_ref = ref.partition(":")
        current_end = end_ref or ref
        current_col_letters = "".join(char for char in current_end if char.isalpha()) or "A"
        current_row_digits = "".join(char for char in current_end if char.isdigit()) or "1"
        current_col = openpyxl.utils.column_index_from_string(current_col_letters)
        current_row = int(current_row_digits)
        new_end_col = max(current_col, end_col)
        new_end_row = max(current_row, end_row)
        dimension.set("ref", f"A1:{openpyxl.utils.get_column_letter(new_end_col)}{new_end_row}")

    def _updated_y2y_sheet_relationships_without_slicer_xml(
        self,
        xml_bytes: bytes,
        preserve_slicer: bool = False,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        for relationship in list(root):
            relationship_type = relationship.attrib.get("Type", "")
            target = relationship.attrib.get("Target", "")
            if (
                not preserve_slicer
                and (relationship_type.endswith("/slicer") or target.endswith("/slicers/slicer1.xml"))
            ):
                root.remove(relationship)
        return self._serialize_package_relationships_xml(root)

    def _updated_y2y_slicer_cache_xml(
        self,
        xml_bytes: bytes,
        factory_shared_items: List[Optional[str]],
    ) -> bytes:
        # WPS 对 slicer cache 的命名空间前缀比 Excel 更敏感；按模板的默认命名空间格式输出。
        item_count = len(factory_shared_items)
        items_xml = "".join(f'<i x="{index}" s="1"/>' for index in range(item_count))
        return (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            f'<slicerCacheDefinition xmlns="{self.OOXML_X14_NS}" '
            f'xmlns:mc="{self.OOXML_MC_NS}" mc:Ignorable="x" '
            f'xmlns:x="{self.OOXML_MAIN_NS}" '
            'name="Slicer_Factory" sourceName="Factory">'
            '<pivotTables>'
            '<pivotTable tabId="8" name="PivotTable15"/>'
            '<pivotTable tabId="8" name="PivotTable16"/>'
            '</pivotTables>'
            f'<data><tabular pivotCacheId="{self.Y2Y_PIVOT_CACHE_EXTENSION_ID}">'
            f'<items count="{item_count}">{items_xml}</items>'
            '</tabular></data>'
            '</slicerCacheDefinition>'
        ).encode("utf-8")

    def _ensure_y2y_chart_anchor(
        self,
        root: ElementTree.Element,
        chart_name: str,
        relationship_id: str,
        from_col: int,
        from_row: int,
        to_col: int,
        to_row: int,
        shape_id: str,
    ) -> None:
        anchor = self._find_drawing_anchor(root, chart_name)
        if anchor is None:
            anchor = ElementTree.Element(f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}twoCellAnchor")
            root.insert(0, anchor)
        else:
            for child in list(anchor):
                anchor.remove(child)

        anchor.extend([
            self._drawing_marker_element("from", from_col, from_row),
            self._drawing_marker_element("to", to_col, to_row),
            self._chart_graphic_frame_element(chart_name, relationship_id, shape_id),
            ElementTree.Element(f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}clientData"),
        ])

    def _find_drawing_anchor(self, root: ElementTree.Element, chart_name: str) -> Optional[ElementTree.Element]:
        for anchor in list(root):
            name_node = anchor.find(
                f".//{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}cNvPr"
            )
            if name_node is not None and name_node.attrib.get("name") == chart_name:
                return anchor
        return None

    def _drawing_marker_element(self, tag_name: str, column: int, row: int) -> ElementTree.Element:
        marker = ElementTree.Element(f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}{tag_name}")
        for child_name, value in (
            ("col", column),
            ("colOff", 0),
            ("row", row),
            ("rowOff", 0),
        ):
            child = ElementTree.SubElement(marker, f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}{child_name}")
            child.text = str(value)
        return marker

    def _chart_graphic_frame_element(
        self,
        chart_name: str,
        relationship_id: str,
        shape_id: str,
    ) -> ElementTree.Element:
        graphic_frame = ElementTree.Element(
            f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}graphicFrame",
            {"macro": ""},
        )
        nv_graphic_frame_pr = ElementTree.SubElement(
            graphic_frame,
            f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}nvGraphicFramePr",
        )
        ElementTree.SubElement(
            nv_graphic_frame_pr,
            f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}cNvPr",
            {"id": shape_id, "name": chart_name},
        )
        ElementTree.SubElement(
            nv_graphic_frame_pr,
            f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}cNvGraphicFramePr",
        )
        transform = ElementTree.SubElement(graphic_frame, f"{{{self.OOXML_SPREADSHEET_DRAWING_NS}}}xfrm")
        ElementTree.SubElement(transform, f"{{{self.OOXML_DRAWING_MAIN_NS}}}off", {"x": "0", "y": "0"})
        ElementTree.SubElement(transform, f"{{{self.OOXML_DRAWING_MAIN_NS}}}ext", {"cx": "0", "cy": "0"})
        graphic = ElementTree.SubElement(graphic_frame, f"{{{self.OOXML_DRAWING_MAIN_NS}}}graphic")
        graphic_data = ElementTree.SubElement(
            graphic,
            f"{{{self.OOXML_DRAWING_MAIN_NS}}}graphicData",
            {"uri": self.OOXML_CHART_NS},
        )
        ElementTree.SubElement(
            graphic_data,
            f"{{{self.OOXML_CHART_NS}}}chart",
            {f"{{{self.OOXML_REL_NS}}}id": relationship_id},
        )
        return graphic_frame

    def _updated_y2y_drawing_relationships_xml(
        self,
        xml_bytes: bytes,
        include_qty_percent_chart: bool,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        if include_qty_percent_chart:
            self._ensure_relationship(
                root,
                "rId2",
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart",
                "../charts/chart2.xml",
            )
        else:
            self._remove_relationship(root, "rId2", "../charts/chart2.xml")
        return self._serialize_package_relationships_xml(root)

    def _remove_relationship(
        self,
        root: ElementTree.Element,
        relationship_id: str,
        target: str,
    ) -> None:
        for relationship in list(root.findall(f"{{{self.OPC_RELATIONSHIPS_NS}}}Relationship")):
            if relationship.attrib.get("Id") == relationship_id or relationship.attrib.get("Target") == target:
                root.remove(relationship)

    def _ensure_relationship(
        self,
        root: ElementTree.Element,
        relationship_id: str,
        relationship_type: str,
        target: str,
    ) -> None:
        for relationship in root.findall(f"{{{self.OPC_RELATIONSHIPS_NS}}}Relationship"):
            if relationship.attrib.get("Id") == relationship_id:
                relationship.set("Type", relationship_type)
                relationship.set("Target", target)
                return
            if relationship.attrib.get("Target") == target:
                relationship.set("Id", relationship_id)
                relationship.set("Type", relationship_type)
                return
        ElementTree.SubElement(
            root,
            f"{{{self.OPC_RELATIONSHIPS_NS}}}Relationship",
            {"Id": relationship_id, "Type": relationship_type, "Target": target},
        )

    @staticmethod
    def _ensure_xmlns_prefix(xml_bytes: bytes, prefix: str, namespace: str) -> bytes:
        declaration = f'xmlns:{prefix}="{namespace}"'
        xml = xml_bytes.decode("utf-8")
        if declaration in xml:
            return xml_bytes

        first_tag_start = xml.find("<", xml.find("?>") + 2 if "?>" in xml[:80] else 0)
        if first_tag_start < 0:
            return xml_bytes
        first_tag_end = xml.find(">", first_tag_start)
        if first_tag_end < 0:
            return xml_bytes
        tag_close_offset = -1 if xml[first_tag_end - 1] == "/" else 0
        insert_at = first_tag_end + tag_close_offset
        xml = f"{xml[:insert_at]} {declaration}{xml[insert_at:]}"
        return xml.encode("utf-8")

    def _updated_workbook_xml(self, xml_bytes: bytes, preserve_y2y_slicer: bool = False) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        root.attrib.pop(f"{{{self.OOXML_MC_NS}}}Ignorable", None)
        for child in list(root):
            if child.tag == f"{{{self.OOXML_MC_NS}}}AlternateContent":
                root.remove(child)
        ext_list = root.find(f"{{{self.OOXML_MAIN_NS}}}extLst")
        if ext_list is not None:
            for extension in list(ext_list):
                slicer_caches = extension.find(f".//{{{self.OOXML_X14_NS}}}slicerCaches")
                if slicer_caches is not None and not preserve_y2y_slicer:
                    ext_list.remove(extension)
            if not list(ext_list):
                root.remove(ext_list)

        workbook_pr = root.find(f"{{{self.OOXML_MAIN_NS}}}workbookPr")
        if workbook_pr is not None:
            workbook_pr.attrib.pop("hidePivotFieldList", None)
            if not workbook_pr.attrib and not list(workbook_pr):
                root.remove(workbook_pr)

        sheets = root.find(f"{{{self.OOXML_MAIN_NS}}}sheets")
        if sheets is not None:
            existing_sheet_names = {
                sheet.attrib.get("name")
                for sheet in sheets.findall(f"{{{self.OOXML_MAIN_NS}}}sheet")
            }
            for _, sheet_name, relationship_id, sheet_id in self.HELPER_WORKSHEETS:
                if sheet_name not in existing_sheet_names:
                    ElementTree.SubElement(
                        sheets,
                        f"{{{self.OOXML_MAIN_NS}}}sheet",
                        {
                            "name": sheet_name,
                            "sheetId": sheet_id,
                            f"{{{self.OOXML_REL_NS}}}id": relationship_id,
                            "state": "hidden",
                        },
                    )

        pivot_caches = root.find(f"{{{self.OOXML_MAIN_NS}}}pivotCaches")
        if pivot_caches is None:
            pivot_caches = ElementTree.SubElement(root, f"{{{self.OOXML_MAIN_NS}}}pivotCaches")
        existing_cache_ids = {
            cache.attrib.get("cacheId")
            for cache in pivot_caches.findall(f"{{{self.OOXML_MAIN_NS}}}pivotCache")
        }
        for cache_id, relationship_id in (
            (self.COUNTRY_PIVOT_CACHE_ID, "rId25"),
            (self.S2S_PIVOT_CACHE_ID, "rId26"),
        ):
            if cache_id not in existing_cache_ids:
                ElementTree.SubElement(
                    pivot_caches,
                    f"{{{self.OOXML_MAIN_NS}}}pivotCache",
                    {"cacheId": cache_id, f"{{{self.OOXML_REL_NS}}}id": relationship_id},
                )

        calc_pr = root.find(f"{{{self.OOXML_MAIN_NS}}}calcPr")
        if calc_pr is None:
            calc_pr = ElementTree.SubElement(root, f"{{{self.OOXML_MAIN_NS}}}calcPr")
        calc_pr.set("calcMode", "auto")
        calc_pr.set("fullCalcOnLoad", "1")
        calc_pr.set("forceFullCalc", "1")
        if preserve_y2y_slicer:
            self._ensure_workbook_slicer_cache_extension(root)
        return self._serialize_workbook_xml(root)

    def _updated_formula_workbook_xml(
        self,
        xml_bytes: bytes,
        factory_list_end_row: int,
        native_y2y: bool = False,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        pivot_caches = root.find(f"{{{self.OOXML_MAIN_NS}}}pivotCaches")
        if native_y2y:
            if pivot_caches is not None:
                root.remove(pivot_caches)
            pivot_caches = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}pivotCaches")
            calc_pr = root.find(f"{{{self.OOXML_MAIN_NS}}}calcPr")
            insert_at = list(root).index(calc_pr) if calc_pr is not None else len(list(root))
            root.insert(insert_at, pivot_caches)
            ElementTree.SubElement(
                pivot_caches,
                f"{{{self.OOXML_MAIN_NS}}}pivotCache",
                {"cacheId": "214", f"{{{self.OOXML_REL_NS}}}id": "rId13"},
            )
        elif pivot_caches is not None:
            root.remove(pivot_caches)

        defined_names = root.find(f"{{{self.OOXML_MAIN_NS}}}definedNames")
        if defined_names is None:
            defined_names = ElementTree.Element(f"{{{self.OOXML_MAIN_NS}}}definedNames")
            calc_pr = root.find(f"{{{self.OOXML_MAIN_NS}}}calcPr")
            insert_at = list(root).index(calc_pr) if calc_pr is not None else len(list(root))
            root.insert(insert_at, defined_names)
        stale_defined_names = {
            "Y2YFactoryList",
            "_xlnm._FilterDatabase",
            "Tabel1",
            "Tabel2",
        }
        for defined_name in list(defined_names):
            defined_name_name = defined_name.attrib.get("name", "")
            if (
                defined_name_name in stale_defined_names
                or (not native_y2y and defined_name_name.startswith("Slicer_"))
            ):
                defined_names.remove(defined_name)
        if native_y2y:
            self._ensure_defined_name(defined_names, "Slicer_Factory", "#N/A")
            self._ensure_workbook_slicer_cache_extension(root)
        else:
            factory_name = ElementTree.SubElement(
                defined_names,
                f"{{{self.OOXML_MAIN_NS}}}definedName",
                {"name": "Y2YFactoryList"},
            )
            factory_name.text = (
                f"'{self.COUNTRY_SOURCE_SHEET}'!$L$2:$L${max(factory_list_end_row, 2)}"
            )
        return self._serialize_workbook_xml(root)

    def _ensure_defined_name(self, defined_names: ElementTree.Element, name: str, text: str) -> None:
        for defined_name in defined_names.findall(f"{{{self.OOXML_MAIN_NS}}}definedName"):
            if defined_name.attrib.get("name") == name:
                defined_name.text = text
                return
        defined_name = ElementTree.SubElement(
            defined_names,
            f"{{{self.OOXML_MAIN_NS}}}definedName",
            {"name": name},
        )
        defined_name.text = text

    def _ensure_workbook_slicer_cache_extension(self, root: ElementTree.Element) -> None:
        ext_list = root.find(f"{{{self.OOXML_MAIN_NS}}}extLst")
        if ext_list is None:
            ext_list = ElementTree.SubElement(root, f"{{{self.OOXML_MAIN_NS}}}extLst")

        for extension in ext_list.findall(f"{{{self.OOXML_MAIN_NS}}}ext"):
            slicer_caches = extension.find(f".//{{{self.OOXML_X14_NS}}}slicerCaches")
            if slicer_caches is None:
                continue
            existing = slicer_caches.find(f"{{{self.OOXML_X14_NS}}}slicerCache")
            if existing is None:
                ElementTree.SubElement(
                    slicer_caches,
                    f"{{{self.OOXML_X14_NS}}}slicerCache",
                    {f"{{{self.OOXML_REL_NS}}}id": "rId17"},
                )
            else:
                existing.set(f"{{{self.OOXML_REL_NS}}}id", "rId17")
            return

        extension = ElementTree.SubElement(
            ext_list,
            f"{{{self.OOXML_MAIN_NS}}}ext",
            {"uri": "{BBE1A952-AA13-448e-AADC-164F8A28A991}"},
        )
        slicer_caches = ElementTree.SubElement(
            extension,
            f"{{{self.OOXML_X14_NS}}}slicerCaches",
        )
        ElementTree.SubElement(
            slicer_caches,
            f"{{{self.OOXML_X14_NS}}}slicerCache",
            {f"{{{self.OOXML_REL_NS}}}id": "rId17"},
        )

    def _updated_workbook_relationships(self, xml_bytes: bytes, preserve_y2y_slicer: bool = False) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        for relationship in list(root):
            relationship_type = relationship.attrib.get("Type", "")
            target = relationship.attrib.get("Target", "")
            if (
                relationship_type.endswith("/calcChain")
                or (
                    not preserve_y2y_slicer
                    and (
                        relationship_type.endswith("/slicerCache")
                        or target.endswith("slicerCaches/slicerCache1.xml")
                    )
                )
            ):
                root.remove(relationship)

        existing_ids = {relationship.attrib.get("Id") for relationship in root}
        for sheet_path, _, relationship_id, _ in self.HELPER_WORKSHEETS:
            if relationship_id not in existing_ids:
                ElementTree.SubElement(
                    root,
                    f"{{{self.OPC_RELATIONSHIPS_NS}}}Relationship",
                    {
                        "Id": relationship_id,
                        "Type": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet",
                        "Target": sheet_path.replace("xl/", ""),
                    },
                )
        for cache_index, relationship_id in (("5", "rId25"), ("6", "rId26")):
            if relationship_id not in existing_ids:
                ElementTree.SubElement(
                    root,
                    f"{{{self.OPC_RELATIONSHIPS_NS}}}Relationship",
                    {
                        "Id": relationship_id,
                        "Type": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition",
                        "Target": f"pivotCache/pivotCacheDefinition{cache_index}.xml",
                    },
                )
        if preserve_y2y_slicer and "rId17" not in existing_ids:
            ElementTree.SubElement(
                root,
                f"{{{self.OPC_RELATIONSHIPS_NS}}}Relationship",
                {
                    "Id": "rId17",
                    "Type": "http://schemas.microsoft.com/office/2007/relationships/slicerCache",
                    "Target": "slicerCaches/slicerCache1.xml",
                },
            )
        return self._serialize_package_relationships_xml(root)

    def _formula_workbook_relationships_with_y2y_native(self, xml_bytes: bytes) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        for relationship in list(root):
            relationship_type = relationship.attrib.get("Type", "")
            target = relationship.attrib.get("Target", "")
            if relationship_type.endswith("/pivotCacheDefinition") and target != "pivotCache/pivotCacheDefinition1.xml":
                root.remove(relationship)
            elif relationship_type.endswith("/slicerCache") and target != "slicerCaches/slicerCache1.xml":
                root.remove(relationship)

        existing_ids = {relationship.attrib.get("Id") for relationship in root}
        if "rId13" not in existing_ids:
            ElementTree.SubElement(
                root,
                f"{{{self.OPC_RELATIONSHIPS_NS}}}Relationship",
                {
                    "Id": "rId13",
                    "Type": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition",
                    "Target": "pivotCache/pivotCacheDefinition1.xml",
                },
            )
        if "rId17" not in existing_ids:
            ElementTree.SubElement(
                root,
                f"{{{self.OPC_RELATIONSHIPS_NS}}}Relationship",
                {
                    "Id": "rId17",
                    "Type": "http://schemas.microsoft.com/office/2007/relationships/slicerCache",
                    "Target": "slicerCaches/slicerCache1.xml",
                },
            )
        return self._serialize_package_relationships_xml(root)

    def _updated_content_types(
        self,
        xml_bytes: bytes,
        include_y2y_qty_percent_chart: bool,
        preserve_y2y_slicer: bool = False,
    ) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        for child in list(root):
            removable_parts = {
                "/xl/calcChain.xml",
                *(() if include_y2y_qty_percent_chart else ("/xl/charts/chart2.xml",)),
            }
            if not preserve_y2y_slicer:
                removable_parts.update({
                    "/xl/slicers/slicer1.xml",
                    "/xl/slicerCaches/slicerCache1.xml",
                })
            if child.attrib.get("PartName") in removable_parts:
                root.remove(child)

        for sheet_path, _, _, _ in self.HELPER_WORKSHEETS:
            self._ensure_content_type_override(
                root,
                f"/{sheet_path}",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
            )
        for cache_index in ("5", "6"):
            self._ensure_content_type_override(
                root,
                f"/xl/pivotCache/pivotCacheDefinition{cache_index}.xml",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml",
            )
            self._ensure_content_type_override(
                root,
                f"/xl/pivotCache/pivotCacheRecords{cache_index}.xml",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml",
            )
        if include_y2y_qty_percent_chart:
            self._ensure_content_type_override(
                root,
                "/xl/charts/chart2.xml",
                "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
            )
        return self._serialize_content_types_xml(root)

    def _formula_content_types_with_y2y_native(self, xml_bytes: bytes) -> bytes:
        root = ElementTree.fromstring(self._without_native_pivot_content_types(xml_bytes))
        for part_name, content_type in (
            (
                "/xl/pivotCache/pivotCacheDefinition1.xml",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml",
            ),
            (
                "/xl/pivotCache/pivotCacheRecords1.xml",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml",
            ),
            (
                "/xl/pivotTables/pivotTable5.xml",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml",
            ),
            (
                "/xl/pivotTables/pivotTable6.xml",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml",
            ),
            ("/xl/slicers/slicer1.xml", "application/vnd.ms-excel.slicer+xml"),
            ("/xl/slicerCaches/slicerCache1.xml", "application/vnd.ms-excel.slicerCache+xml"),
        ):
            self._ensure_content_type_override(root, part_name, content_type)
        return self._serialize_content_types_xml(root)

    def _ensure_content_type_override(
        self,
        root: ElementTree.Element,
        part_name: str,
        content_type: str,
    ) -> None:
        for child in root:
            if child.attrib.get("PartName") == part_name:
                child.set("ContentType", content_type)
                return
        ElementTree.SubElement(
            root,
            f"{{{self.OPC_CONTENT_TYPES_NS}}}Override",
            {"PartName": part_name, "ContentType": content_type},
        )

    @classmethod
    def _without_calc_chain_relationship(cls, xml_bytes: bytes) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        for relationship in list(root):
            if relationship.attrib.get("Type", "").endswith("/calcChain"):
                root.remove(relationship)
        return cls._serialize_package_relationships_xml(root)

    @classmethod
    def _without_pivot_table_relationship(cls, xml_bytes: bytes) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        for relationship in list(root):
            if relationship.attrib.get("Type", "").endswith("/pivotTable"):
                root.remove(relationship)
        return cls._serialize_package_relationships_xml(root)

    @classmethod
    def _without_native_pivot_relationships(cls, xml_bytes: bytes) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        for relationship in list(root):
            relationship_type = relationship.attrib.get("Type", "")
            if relationship_type.endswith(("/pivotTable", "/pivotCacheDefinition")):
                root.remove(relationship)
        return cls._serialize_package_relationships_xml(root)

    @classmethod
    def _without_native_pivot_content_types(cls, xml_bytes: bytes) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        pivot_part_prefixes = (
            "/xl/pivotTables/",
            "/xl/pivotCache/",
            "/pivotCache/",
        )
        for child in list(root):
            if child.attrib.get("PartName", "").startswith(pivot_part_prefixes):
                root.remove(child)
        return cls._serialize_content_types_xml(root)

    @classmethod
    def _without_calc_chain_content_type(cls, xml_bytes: bytes) -> bytes:
        root = ElementTree.fromstring(xml_bytes)
        for child in list(root):
            if child.attrib.get("PartName") == "/xl/calcChain.xml":
                root.remove(child)
        return cls._serialize_content_types_xml(root)

    @classmethod
    def _register_spreadsheet_namespaces(cls) -> None:
        ElementTree.register_namespace("", cls.OOXML_MAIN_NS)
        ElementTree.register_namespace("r", cls.OOXML_REL_NS)
        ElementTree.register_namespace("mc", cls.OOXML_MC_NS)
        ElementTree.register_namespace("x14", cls.OOXML_X14_NS)
        ElementTree.register_namespace("x14ac", cls.OOXML_X14AC_NS)
        ElementTree.register_namespace("x15", cls.OOXML_X15_NS)
        ElementTree.register_namespace("x15ac", cls.OOXML_X15AC_NS)

    @classmethod
    def _serialize_spreadsheet_xml(cls, root: ElementTree.Element) -> bytes:
        cls._register_spreadsheet_namespaces()
        return cls._serialize_xml(root)

    @classmethod
    def _serialize_chart_xml(cls, root: ElementTree.Element) -> bytes:
        ElementTree.register_namespace("c", cls.OOXML_CHART_NS)
        ElementTree.register_namespace("a", cls.OOXML_DRAWING_MAIN_NS)
        ElementTree.register_namespace("r", cls.OOXML_REL_NS)
        ElementTree.register_namespace("mc", cls.OOXML_MC_NS)
        ElementTree.register_namespace("c14", cls.OOXML_CHART_2007_NS)
        return cls._serialize_xml(root)

    @classmethod
    def _serialize_drawing_xml(cls, root: ElementTree.Element) -> bytes:
        ElementTree.register_namespace("", cls.OOXML_SPREADSHEET_DRAWING_NS)
        ElementTree.register_namespace("a", cls.OOXML_DRAWING_MAIN_NS)
        ElementTree.register_namespace("c", cls.OOXML_CHART_NS)
        ElementTree.register_namespace("r", cls.OOXML_REL_NS)
        ElementTree.register_namespace("mc", cls.OOXML_MC_NS)
        ElementTree.register_namespace("a14", cls.OOXML_DRAWING_SLICER_2010_NS)
        return cls._serialize_xml(root)

    @classmethod
    def _serialize_workbook_xml(cls, root: ElementTree.Element) -> bytes:
        cls._register_spreadsheet_namespaces()
        cls._ensure_markup_compat_namespace_declarations(root)
        return cls._serialize_xml(root)

    @classmethod
    def _serialize_content_types_xml(cls, root: ElementTree.Element) -> bytes:
        # OPC 的 [Content_Types].xml 要使用默认命名空间。带 ct 前缀的写法虽是
        # 合法 XML，但会被 Windows Packaging/OpenXML SDK 拒绝，并可能触发 Excel 崩溃。
        ElementTree.register_namespace("", cls.OPC_CONTENT_TYPES_NS)
        return cls._serialize_xml(root)

    @classmethod
    def _serialize_package_relationships_xml(cls, root: ElementTree.Element) -> bytes:
        ElementTree.register_namespace("", cls.OPC_RELATIONSHIPS_NS)
        return cls._serialize_xml(root)

    @classmethod
    def _ensure_markup_compat_namespace_declarations(cls, root: ElementTree.Element) -> None:
        prefix_namespaces = {
            "x14": cls.OOXML_X14_NS,
            "x14ac": cls.OOXML_X14AC_NS,
            "x15": cls.OOXML_X15_NS,
            "x15ac": cls.OOXML_X15AC_NS,
        }
        compatibility_attrs = {"Ignorable", "Requires"}

        required_prefixes: Set[str] = set()
        for element in root.iter():
            for attr_name, attr_value in element.attrib.items():
                local_name = attr_name.rsplit("}", 1)[-1] if attr_name.startswith("{") else attr_name
                if local_name not in compatibility_attrs:
                    continue
                for token in attr_value.split():
                    required_prefixes.add(token.split(":", 1)[0])

        for prefix in sorted(required_prefixes):
            namespace_uri = prefix_namespaces.get(prefix)
            if namespace_uri:
                root.set(f"xmlns:{prefix}", namespace_uri)

    @staticmethod
    def _serialize_xml(root: ElementTree.Element) -> bytes:
        return (
            b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            + ElementTree.tostring(root, encoding="utf-8", short_empty_elements=True)
        )

    def _write_rules_sheet(self, wb: openpyxl.Workbook, thin_border: Border) -> None:
        """写入字段来源和取值规则，避免说明行污染 Result 数据区。"""
        ws = wb.create_sheet("Rules")
        rows = [
            ["Field", "Source / Rule"],
            ["Pack", "Factory Price 表 Pack 列：按 Working Number + Season 匹配；命中 Factory Price 记录时使用同一记录 Pack；唯一 Working Number 时允许兜底。"],
            ["Season", "TMS Price 表 Season (M)，按 Working Number (M) + Article Number (A) 匹配。"],
            ["Factory", "优先按 Allocation Factory 表 PO -> Allocation 覆盖；未上传或未匹配时使用 Released / Unreleased 表 Factory。"],
            ["Working Number", "Released / Unreleased 表 P 列 Working Number。"],
            ["Article Number", "Released / Unreleased 表 S 列 Article Number。"],
            ["Article Name", "Released / Unreleased 表 T 列 Article Description。"],
            ["CRD", "Released / Unreleased 表 U 列 Customer Request Date (CRD)。"],
            ["PODD", "Released / Unreleased 表 W 列 PODD。"],
            ["Gps Customer Number", "Released / Unreleased 表 AB 列 Gps Customer Number。"],
            ["Country/Region", "Released / Unreleased 表 AC 列 Country/Region。"],
            ["Shipment Method", "未上传 Shipment Method 文件时使用 Released / Unreleased 表 Shipment Method/Shipment Mode；上传后按 PO 覆盖。"],
            ["Freight Pay Method", "Released / Unreleased 表 Freight Pay Method。"],
            ["Marketing Forecast(M)", "TMS Price 表 Marketing Forecast (M)。"],
            ["Quantity", "默认按 Result 明细维度汇总 Released / Unreleased 表 Ordered Quantity；上传 Shipment Method 后，单一业务组合 PO 按 pord_order_qty 拆分。"],
            ["Factory Price(USD)", "Factory Price 表 G 列，优先按 Season + Working Number + Factory 匹配，失败后按 Working Number + Factory 兜底；多价格时保留首个匹配值并高亮。"],
            ["Factory Amount(USD)", "Excel 公式：Factory Price(USD) * Quantity。"],
            ["TMS Price(USD)", "TMS Price 表 Intl. FOB (C)，优先级 Final > P2 > P1 > PREC；缺失时使用 Factory Price 表 TMS Price 后备。"],
            ["TMS Amount(USD)", "Excel 公式：TMS Price(USD) * Quantity。"],
        ]
        for row in rows:
            ws.append(row)

        header_fill = PatternFill(start_color='FF4472C4', end_color='FF4472C4', fill_type='solid')
        for cell in ws[1]:
            cell.font = Font(bold=True, color='FFFFFFFF')
            cell.fill = header_fill
            cell.border = thin_border
            cell.alignment = Alignment(horizontal='center', vertical='center')
        for row in ws.iter_rows(min_row=2):
            for cell in row:
                cell.border = thin_border
                cell.alignment = Alignment(vertical='top', wrap_text=True)
        ws.freeze_panes = "A2"
        ws.column_dimensions['A'].width = 24
        ws.column_dimensions['B'].width = 96

    def _write_diagnostics_sheet(self, wb: openpyxl.Workbook,
                                 diagnostics: List[Dict[str, Any]],
                                 thin_border: Border) -> None:
        """写入可追踪的异常信息，方便业务核对缺失和高亮原因。"""
        ws = wb.create_sheet("Diagnostics")
        ws.append(["Level", "Type", "Key", "Message"])
        if diagnostics:
            for item in diagnostics:
                ws.append([
                    item.get("level", "WARN"),
                    item.get("type", ""),
                    item.get("key", ""),
                    item.get("message", ""),
                ])
        else:
            ws.append(["INFO", "OK", "", "No diagnostics."])

        header_fill = PatternFill(start_color='FF4472C4', end_color='FF4472C4', fill_type='solid')
        for cell in ws[1]:
            cell.font = Font(bold=True, color='FFFFFFFF')
            cell.fill = header_fill
            cell.border = thin_border
            cell.alignment = Alignment(horizontal='center', vertical='center')
        for row in ws.iter_rows(min_row=2):
            for cell in row:
                cell.border = thin_border
                cell.alignment = Alignment(vertical='top', wrap_text=True)
        ws.freeze_panes = "A2"
        ws.column_dimensions['A'].width = 12
        ws.column_dimensions['B'].width = 24
        ws.column_dimensions['C'].width = 42
        ws.column_dimensions['D'].width = 90

    @staticmethod
    def _estimate_text_width(value: Any) -> int:
        if value is None:
            return 0
        return sum(2 if ord(char) > 255 else 1 for char in str(value))

    def _adjust_column_widths(self, ws: openpyxl.worksheet.worksheet.Worksheet,
                             max_widths: Optional[Dict[int, int]] = None,
                             min_widths: Optional[Dict[int, int]] = None) -> None:
        """自动调整Excel列宽"""
        if max_widths is None:
            max_widths = {}
        if min_widths is None:
            min_widths = {}

        for col_idx in range(1, ws.max_column + 1):
            max_length = 0
            column_letter = openpyxl.utils.get_column_letter(col_idx)
            for row in range(1, ws.max_row + 1):
                cell = ws.cell(row=row, column=col_idx)
                try:
                    max_length = max(max_length, self._estimate_text_width(cell.value))
                except Exception:
                    pass
            min_width = min_widths.get(col_idx, 9)
            max_width = max_widths.get(col_idx, 34)
            adjusted_width = min(max(max_length + 2, min_width), max_width)
            ws.column_dimensions[column_letter].width = adjusted_width

    @classmethod
    def _normalize_header(cls, value: Any) -> str:
        text = cls._clean_text(value).lower()
        return ''.join(char for char in text if char.isalnum())

    @classmethod
    def _find_column(cls, df: pd.DataFrame, aliases: List[str]) -> Optional[str]:
        normalized_aliases = {cls._normalize_header(alias) for alias in aliases}
        for column in df.columns:
            if cls._normalize_header(column) in normalized_aliases:
                return column
        return None

    @classmethod
    def _require_column(cls, df: pd.DataFrame, aliases: List[str], source_name: str) -> str:
        column = cls._find_column(df, aliases)
        if column is None:
            raise PublicProcessingError(f"{source_name} 缺少: {' / '.join(aliases)}")
        return column

    def read_excel_files_with_detected_header(
        self,
        file_list: List[str],
        required_aliases: List[List[str]],
        scan_all_sheets: bool = False,
    ) -> Tuple[Optional[pd.DataFrame], List[str]]:
        """读取标题行位置不固定的 Excel 文件，按字段名而不是固定行列定位。"""
        dfs: List[pd.DataFrame] = []
        logs: List[str] = []

        for file_path in file_list:
            file_name = os.path.basename(file_path)
            try:
                if scan_all_sheets:
                    # Factory Price 文件可能把辅助 sheet 放在最前面，需按必需字段选择第一个有效 sheet。
                    raw_sheets = pd.read_excel(file_path, sheet_name=None, header=None)
                    selected_df: Optional[pd.DataFrame] = None
                    diagnostics: List[str] = []
                    for sheet_name, raw_df in raw_sheets.items():
                        header_row_index = self._detect_header_row(raw_df, required_aliases)
                        if header_row_index is None:
                            diagnostics.append(
                                self._detected_header_diagnostic(
                                    raw_df,
                                    required_aliases,
                                    file_name,
                                    sheet_name,
                                )
                            )
                            continue
                        selected_df = self._build_detected_header_dataframe(raw_df, header_row_index)
                        dfs.append(selected_df)
                        logs.append(
                            f"  - 读取成功：{file_name} / {sheet_name}，"
                            f"标题行 {header_row_index + 1}，共 {len(selected_df)} 行"
                        )
                        break
                    if selected_df is None:
                        logs.append(f"  ⚠️ 未找到标题行：{'；'.join(diagnostics)}")
                    continue

                raw_df = pd.read_excel(file_path, header=None)
                header_row_index = self._detect_header_row(raw_df, required_aliases)
                if header_row_index is None:
                    logs.append(
                        "  ⚠️ 未找到标题行："
                        + self._detected_header_diagnostic(raw_df, required_aliases, file_name, "Sheet1")
                    )
                    continue
                df = self._build_detected_header_dataframe(raw_df, header_row_index)
                dfs.append(df)
                logs.append(
                    f"  - 读取成功：{file_name}，标题行 {header_row_index + 1}，共 {len(df)} 行"
                )
            except Exception:
                logger.exception("Sophia/Tina workbook read failed: file=%s", file_name)
                logs.append(f"  ⚠️ 读取失败：{file_name}，请确认文件可被 Excel 正常打开")

        if not dfs:
            return None, logs
        if len(dfs) == 1:
            return dfs[0], logs

        result = pd.concat(dfs, axis=0, ignore_index=True)
        logs.append(f"  ✅ 合并成功，总计 {len(result)} 行")
        return result, logs

    @staticmethod
    def _build_detected_header_dataframe(raw_df: pd.DataFrame, header_row_index: int) -> pd.DataFrame:
        headers = raw_df.iloc[header_row_index].tolist()
        df = raw_df.iloc[header_row_index + 1:].copy()
        df.columns = headers
        return df.dropna(how='all')

    def _detect_header_row(self, raw_df: pd.DataFrame, required_aliases: List[List[str]]) -> Optional[int]:
        rows = raw_df.values.tolist()
        try:
            result = scan_rows_for_header(
                rows,
                required_aliases,
                sheet_name="Sheet1",
                max_scan_rows=80,
                normalizer=normalize_alnum_header,
            )
            return result.header_row - 1
        except HeaderDetectionError:
            return None

    def _detected_header_diagnostic(
        self,
        raw_df: pd.DataFrame,
        required_aliases: List[List[str]],
        file_name: str,
        sheet_name: str,
    ) -> str:
        try:
            scan_rows_for_header(
                raw_df.values.tolist(),
                required_aliases,
                sheet_name=sheet_name,
                file_label=file_name,
                role_label="标题行",
                max_scan_rows=80,
                normalizer=normalize_alnum_header,
            )
        except HeaderDetectionError as exc:
            return str(exc)
        return f"{file_name} / {sheet_name}: 表头完整但未读取到数据"

    @classmethod
    def _to_datetime(cls, value: Any) -> Optional[datetime]:
        if cls._is_blank(value):
            return None
        if isinstance(value, pd.Timestamp):
            return value.to_pydatetime().replace(tzinfo=None)
        if isinstance(value, datetime):
            return value.replace(tzinfo=None)
        try:
            parsed = pd.to_datetime(value)
        except (TypeError, ValueError):
            return None
        if pd.isna(parsed):
            return None
        return parsed.to_pydatetime().replace(tzinfo=None)

    @classmethod
    def _country_bucket(cls, value: Any) -> str:
        country = cls._clean_text(value).upper()
        if country == "CHINA":
            return "CHINA"
        if country in {"UNITED STATES", "USA", "US"}:
            return "UNITED STATES"
        return "OTHER COUNTRIES"

    @staticmethod
    def _empty_metrics() -> Dict[str, float]:
        return {"quantity": 0.0, "factory_amount": 0.0, "tms_amount": 0.0}

    @classmethod
    def _add_metrics(cls, target: Dict[str, float], row: Dict[str, Any]) -> None:
        quantity = cls._optional_float(row.get("Quantity")) or 0.0
        factory_amount = cls._optional_float(row.get("_factory_amount_value")) or 0.0
        tms_amount = cls._optional_float(row.get("_tms_amount_value")) or 0.0
        target["quantity"] += quantity
        target["factory_amount"] += factory_amount
        target["tms_amount"] += tms_amount

    def _append_summary_table(
        self,
        ws: openpyxl.worksheet.worksheet.Worksheet,
        headers: List[str],
        rows: List[List[Any]],
        thin_border: Border,
    ) -> None:
        header_fill = PatternFill(start_color='FF4472C4', end_color='FF4472C4', fill_type='solid')
        ws.append(headers)
        for row in rows:
            ws.append(row)

        for cell in ws[1]:
            cell.font = Font(bold=True, color='FFFFFFFF')
            cell.fill = header_fill
            cell.border = thin_border
            cell.alignment = Alignment(horizontal='center', vertical='center')

        for row in ws.iter_rows(min_row=2):
            for cell in row:
                cell.border = thin_border
                cell.alignment = Alignment(horizontal='center', vertical='center')
                if isinstance(cell.value, datetime):
                    cell.number_format = 'yyyy-mm-dd'
                elif isinstance(cell.value, float):
                    cell.number_format = '#,##0.00'

        ws.freeze_panes = "A2"
        self._adjust_column_widths(ws, min_widths={idx: 13 for idx in range(1, len(headers) + 1)})

    def _write_summary_sheets(
        self,
        wb: openpyxl.Workbook,
        results: List[Dict[str, Any]],
        development_style_rows: List[Dict[str, Any]],
        thin_border: Border,
    ) -> None:
        default_sheet = wb.active
        wb.remove(default_sheet)
        self._write_monthly_summary(wb, results, thin_border)
        self._write_seasonal_summary(wb, results, thin_border)
        self._write_country_analysis(wb, results, "Country Analysis (S)", "Season", thin_border)
        self._write_country_analysis(wb, results, "Country Analysis (Y)", "Year", thin_border)
        self._write_y2y_comparison(wb, results, thin_border)
        self._write_factory_order_analysis(wb, results, thin_border)
        self._write_ship_method_analysis(wb, results, thin_border)
        self._write_development_style_qty(wb, development_style_rows, thin_border)
        self._write_s2s_development_analysis(wb, results, development_style_rows, thin_border)

    def _write_monthly_summary(
        self,
        wb: openpyxl.Workbook,
        results: List[Dict[str, Any]],
        thin_border: Border,
    ) -> None:
        groups: Dict[Tuple[int, int, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        for row in results:
            podd = self._to_datetime(row.get("PODD"))
            if podd is None:
                continue
            key = (podd.year, podd.month, self._clean_text(row.get("Factory")))
            self._add_metrics(groups[key], row)

        rows = [
            [year, datetime(2000, month, 1).strftime("%b"), factory, metrics["quantity"], metrics["factory_amount"], metrics["tms_amount"]]
            for (year, month, factory), metrics in sorted(
                groups.items(),
                key=lambda item: self._year_month_factory_sort_key(item[0]),
            )
        ]
        ws = wb.create_sheet("Monthly Summary (By Fty)")
        self._append_summary_table(
            ws,
            ["Years", "PODD", "Factory", "Quantity (Y)", "Factory Amount (USD)", "TMS Amount (USD)"],
            rows,
            thin_border,
        )

    def _write_seasonal_summary(
        self,
        wb: openpyxl.Workbook,
        results: List[Dict[str, Any]],
        thin_border: Border,
    ) -> None:
        groups: Dict[Tuple[str, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        for row in results:
            key = (self._clean_text(row.get("Season")), self._clean_text(row.get("Factory")))
            self._add_metrics(groups[key], row)

        rows = [
            [season, factory, metrics["quantity"], metrics["factory_amount"], metrics["tms_amount"]]
            for (season, factory), metrics in sorted(
                groups.items(),
                key=lambda item: self._season_factory_sort_key(item[0]),
            )
        ]
        ws = wb.create_sheet("Seasonal Summary (By Fty)")
        self._append_summary_table(
            ws,
            ["Season", "Factory", "Quantity (Y)", "Factory Amount (USD)", "TMS Amount (USD)"],
            rows,
            thin_border,
        )

    def _write_country_analysis(
        self,
        wb: openpyxl.Workbook,
        results: List[Dict[str, Any]],
        title: str,
        period_kind: str,
        thin_border: Border,
    ) -> None:
        groups: Dict[Tuple[Any, str, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        totals: Dict[Tuple[Any, str], Dict[str, float]] = defaultdict(self._empty_metrics)
        for row in results:
            podd = self._to_datetime(row.get("PODD"))
            if period_kind == "Year":
                if podd is None:
                    continue
                period = podd.year
            else:
                period = self._clean_text(row.get("Season"))
            factory = self._clean_text(row.get("Factory"))
            bucket = self._country_bucket(row.get("Country/Region"))
            self._add_metrics(groups[(period, factory, bucket)], row)
            self._add_metrics(totals[(period, factory)], row)

        rows: List[List[Any]] = []
        for period, factory in sorted(
            totals,
            key=lambda key: self._country_summary_sort_key(key, period_kind),
        ):
            total = totals[(period, factory)]
            row_values: List[Any] = [period, factory]
            for bucket in ("CHINA", "UNITED STATES", "OTHER COUNTRIES"):
                metrics = groups[(period, factory, bucket)]
                quantity_pct = metrics["quantity"] / total["quantity"] if total["quantity"] else 0
                amount_pct = metrics["tms_amount"] / total["tms_amount"] if total["tms_amount"] else 0
                row_values.extend([metrics["quantity"], quantity_pct, metrics["tms_amount"], amount_pct])
            row_values.extend([total["quantity"], 1 if total["quantity"] else 0, total["tms_amount"], 1 if total["tms_amount"] else 0])
            rows.append(row_values)

        ws = wb.create_sheet(title)
        self._append_summary_table(
            ws,
            [
                period_kind,
                "Factory",
                "CHINA Quantity (Y)",
                "CHINA Quantity (%)",
                "CHINA TMS Amount (USD)",
                "CHINA TMS Amount (%)",
                "UNITED STATES Quantity (Y)",
                "UNITED STATES Quantity (%)",
                "UNITED STATES TMS Amount (USD)",
                "UNITED STATES TMS Amount (%)",
                "OTHER COUNTRIES Quantity (Y)",
                "OTHER COUNTRIES Quantity (%)",
                "OTHER COUNTRIES TMS Amount (USD)",
                "OTHER COUNTRIES TMS Amount (%)",
                "Total Quantity (Y)",
                "Total Quantity (%)",
                "Total TMS Amount (USD)",
                "Total TMS Amount (%)",
            ],
            rows,
            thin_border,
        )

    def _write_y2y_comparison(
        self,
        wb: openpyxl.Workbook,
        results: List[Dict[str, Any]],
        thin_border: Border,
    ) -> None:
        groups: Dict[Tuple[int, int], Dict[str, float]] = defaultdict(self._empty_metrics)
        for row in results:
            podd = self._to_datetime(row.get("PODD"))
            if podd is None:
                continue
            self._add_metrics(groups[(podd.year, podd.month)], row)

        rows: List[List[Any]] = []
        for year, month in sorted(groups, key=self._year_month_sort_key):
            metrics = groups[(year, month)]
            previous = groups.get((year - 1, month))
            qty_y2y = (
                (metrics["quantity"] - previous["quantity"]) / previous["quantity"]
                if previous and previous["quantity"]
                else ""
            )
            amount_y2y = (
                (metrics["tms_amount"] - previous["tms_amount"]) / previous["tms_amount"]
                if previous and previous["tms_amount"]
                else ""
            )
            rows.append([year, datetime(2000, month, 1).strftime("%b"), metrics["quantity"], qty_y2y, metrics["tms_amount"], amount_y2y])

        ws = wb.create_sheet("Y2Y Comparison(Qtty & Value)")
        self._append_summary_table(
            ws,
            ["Years", "PODD", "Quantity (Y)", "Y2Y - Qty", "TMS Amount (USD)", "Y2Y - Amount"],
            rows,
            thin_border,
        )

    def _write_factory_order_analysis(
        self,
        wb: openpyxl.Workbook,
        results: List[Dict[str, Any]],
        thin_border: Border,
    ) -> None:
        groups: Dict[str, Dict[str, float]] = defaultdict(self._empty_metrics)
        for row in results:
            self._add_metrics(groups[self._clean_text(row.get("Factory"))], row)

        rows = []
        for factory, metrics in sorted(groups.items()):
            quantity = metrics["quantity"]
            avg_factory = metrics["factory_amount"] / quantity if quantity else 0
            avg_tms = metrics["tms_amount"] / quantity if quantity else 0
            rows.append([factory, quantity, avg_factory, metrics["factory_amount"], avg_tms, metrics["tms_amount"]])

        ws = wb.create_sheet("Fty Order Analysis")
        self._append_summary_table(
            ws,
            ["Factory", "Quantity (Y)", "Average Fty px (USD)", "Factory Amount (USD)", "Average TMS px (USD)", "TMS Amount (USD)"],
            rows,
            thin_border,
        )

    def _write_ship_method_analysis(
        self,
        wb: openpyxl.Workbook,
        results: List[Dict[str, Any]],
        thin_border: Border,
    ) -> None:
        rows = [row["values"] for row in self._ship_method_analysis_rows(results)]

        ws = wb.create_sheet("Ship Method Analysis")
        self._append_summary_table(
            ws,
            [
                "Factory",
                "Years",
                "PODD",
                "Shipment Method",
                "Freight Pay Method",
                "Quantity (Y)",
                "Quantity (%)",
                "TMS Amount (USD)",
                "TMS Amount (%)",
            ],
            rows,
            thin_border,
        )

    def _write_development_style_qty(
        self,
        wb: openpyxl.Workbook,
        development_style_rows: List[Dict[str, Any]],
        thin_border: Border,
    ) -> None:
        ws = wb.create_sheet("Development Style Qty")
        self._append_summary_table(
            ws,
            ["Season", "Factory", "Development Style Count"],
            self._development_style_qty_rows(development_style_rows),
            thin_border,
        )

    def _write_s2s_development_analysis(
        self,
        wb: openpyxl.Workbook,
        results: List[Dict[str, Any]],
        development_style_rows: List[Dict[str, Any]],
        thin_border: Border,
    ) -> None:
        rows = self._s2s_development_source_rows(results, development_style_rows)
        ws = wb.create_sheet("S2S Development Analysis")
        self._append_summary_table(
            ws,
            ["Season", "Factory", "Development Style Count", "Bulk Style Count", "Bulk Qty (pcs)"],
            self._s2s_development_analysis_display_rows(rows),
            thin_border,
        )

    @staticmethod
    def _clean_key(value: Any) -> str:
        """Normalize Excel key values and avoid treating blank/NaN as real keys."""
        if pd.isna(value):
            return ""
        text = str(value).strip()
        if text.lower() in {"nan", "none"}:
            return ""
        return text

    @classmethod
    def _make_article_key(cls, working_num: Any, article_num: Any) -> Tuple[str, str]:
        return (cls._clean_key(working_num).upper(), cls._clean_key(article_num).upper())

    @staticmethod
    def _is_blank(value: Any) -> bool:
        if value is None:
            return True
        try:
            if pd.isna(value):
                return True
        except (TypeError, ValueError):
            pass
        return str(value).strip().lower() in {"", "nan", "none", "nat"}

    @classmethod
    def _clean_text(cls, value: Any) -> str:
        if cls._is_blank(value):
            return ""
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        if isinstance(value, int) and not isinstance(value, bool):
            return str(value)
        return str(value).strip()

    @classmethod
    def _clean_output_value(cls, value: Any) -> Any:
        if cls._is_blank(value):
            return ""
        if isinstance(value, pd.Timestamp):
            return value.to_pydatetime().replace(tzinfo=None)
        if isinstance(value, datetime):
            return value.replace(tzinfo=None)
        return value

    @classmethod
    def _group_key_value(cls, value: Any) -> str:
        if cls._is_blank(value):
            return ""
        if isinstance(value, pd.Timestamp):
            return value.strftime('%Y-%m-%d')
        if isinstance(value, datetime):
            return value.strftime('%Y-%m-%d')
        return str(value).strip().upper()

    @classmethod
    def _optional_float(cls, value: Any) -> Optional[float]:
        if cls._is_blank(value):
            return None
        try:
            if isinstance(value, str):
                return float(value.strip().replace(",", ""))
            return float(value)
        except (TypeError, ValueError):
            return None

    @classmethod
    def _article_priority_rank(cls, milestone: Any) -> int:
        key = cls._clean_key(milestone).upper().replace(" ", "")
        return cls.ARTICLE_PRIORITY.get(key, 99)

    @staticmethod
    def _select_article_candidate(candidates: List[Dict[str, Any]]) -> Dict[str, Any]:
        """严格按 Milestone 顺序取值：Final > P2 > P1 > PREC。"""
        for milestone in ("FINAL", "P2", "P1", "PREC"):
            for item in candidates:
                if item['milestone'].upper().replace(" ", "") == milestone:
                    return item

        return candidates[0]


    @classmethod
    def _make_factory_group_key(cls, season: Any, working_num: Any, factory: Any) -> Tuple[str, str, str]:
        return (
            cls._clean_key(season).upper(),
            cls._clean_key(working_num).upper(),
            cls._clean_key(factory).upper(),
        )

    @classmethod
    def _make_factory_article_key(cls, season: Any, working_num: Any,
                                  factory: Any, article_num: Any) -> Tuple[str, str, str, str]:
        return cls._make_factory_group_key(season, working_num, factory) + (
            cls._clean_key(article_num).upper(),
        )

    @staticmethod
    def _add_diagnostic(
        diagnostics: List[Dict[str, Any]],
        seen_diagnostics: Set[Tuple[str, str, str]],
        level: str,
        diag_type: str,
        key: str,
        message: str,
    ) -> None:
        # 同一个问题只写一次，避免 Diagnostics 被明细行重复撑大。
        dedupe_key = (diag_type, key, message)
        if dedupe_key in seen_diagnostics:
            return
        seen_diagnostics.add(dedupe_key)
        diagnostics.append({
            "level": level,
            "type": diag_type,
            "key": key,
            "message": message,
        })

    def _resolve_process_columns(
        self,
        tms_df: pd.DataFrame,
        tms_price_df: pd.DataFrame,
        price_df: pd.DataFrame,
    ) -> Tuple[Dict[str, Optional[str]], Dict[str, Optional[str]], Dict[str, Optional[str]]]:
        # 这里继续按业务别名而不是固定列序定位，兼容历史导出文件的列名大小写和说明文字差异。
        tms_columns = {
            "factory": self._require_column(tms_df, ["Factory"], "TMS"),
            "po": self._find_column(tms_df, ["PO Number"]),
            "working": self._require_column(tms_df, ["Working Number"], "TMS"),
            "article": self._require_column(tms_df, ["Article Number"], "TMS"),
            "article_name": self._require_column(tms_df, ["Article Description"], "TMS"),
            "crd": self._require_column(tms_df, ["Customer Request Date (CRD)"], "TMS"),
            "podd": self._require_column(tms_df, ["PODD"], "TMS"),
            "shipment": self._find_column(tms_df, ["Shipment Method", "Shipment Mode", "Shipment Method/Shipment Mode"]),
            "freight_pay_method": self._find_column(tms_df, ["Freight Pay Method"]),
            "gps": self._require_column(tms_df, ["Gps Customer Number"], "TMS"),
            "country": self._require_column(tms_df, ["Country/Region"], "TMS"),
            "quantity": self._require_column(tms_df, ["Ordered Quantity"], "TMS"),
        }
        tms_price_columns = {
            "working": self._require_column(tms_price_df, ["Working Number (M)"], "TMS Price"),
            "article": self._require_column(tms_price_df, ["Article Number (A)"], "TMS Price"),
            "season": self._require_column(tms_price_df, ["Season (M)"], "TMS Price"),
            "marketing_forecast": self._require_column(tms_price_df, ["Marketing Forecast (M)"], "TMS Price"),
            "milestone": self._require_column(tms_price_df, ["Milestone (C)"], "TMS Price"),
            "tms_price": self._require_column(tms_price_df, ["Intl. FOB (C)"], "TMS Price"),
            "factory_group": self._find_column(tms_price_df, ["Factory Group Code (MF)"]),
        }
        price_columns = {
            "pack": self._find_column(price_df, ["Pack"]),
            "season": self._require_column(price_df, ["Season"], "Factory Price"),
            "working": self._require_column(price_df, ["Working Number"], "Factory Price"),
            "article": self._require_column(price_df, ["Article Number"], "Factory Price"),
            "factory": self._require_column(price_df, ["Factory"], "Factory Price"),
            "factory_price": self._require_column(price_df, ["Factory Price"], "Factory Price"),
            "tms_price": self._find_column(price_df, ["TMS Price"]),
        }
        return tms_columns, tms_price_columns, price_columns

    def _build_tms_detail_groups(
        self,
        tms_df: pd.DataFrame,
        tms_columns: Dict[str, Optional[str]],
    ) -> Tuple[Set[str], Set[Tuple[str, str]], Dict[Tuple[str, ...], Dict[str, Any]], Dict[str, Set[Tuple[str, ...]]]]:
        working_numbers: Set[str] = set()
        used_article_keys: Set[Tuple[str, str]] = set()
        tms_groups: Dict[Tuple[str, ...], Dict[str, Any]] = {}
        po_combo_keys: Dict[str, Set[Tuple[str, ...]]] = defaultdict(set)

        for _, row in tms_df.iterrows():
            working_num = self._clean_text(row[tms_columns["working"]])
            article_num = self._clean_text(row[tms_columns["article"]])
            if not working_num or not article_num:
                continue

            po_number = self._clean_text(row[tms_columns["po"]]) if tms_columns["po"] else ""
            source_factory = self._clean_text(row[tms_columns["factory"]])
            shipment_method = self._clean_text(row[tms_columns["shipment"]]) if tms_columns["shipment"] else ""
            freight_pay_method = (
                self._clean_text(row[tms_columns["freight_pay_method"]])
                if tms_columns["freight_pay_method"]
                else ""
            )
            working_numbers.add(working_num.upper())
            used_article_keys.add((working_num.upper(), article_num.upper()))
            group_values = {
                '_po_number': po_number,
                '_source_factory': source_factory,
                'Factory': source_factory,
                'Working Number': working_num,
                'Article Number': article_num,
                'Article Name': self._clean_text(row[tms_columns["article_name"]]),
                'CRD': self._clean_output_value(row[tms_columns["crd"]]),
                'PODD': self._clean_output_value(row[tms_columns["podd"]]),
                'Shipment Method': shipment_method,
                'Freight Pay Method': freight_pay_method,
                'Gps Customer Number': self._clean_text(row[tms_columns["gps"]]),
                'Country/Region': self._clean_text(row[tms_columns["country"]]),
            }
            key = tuple([
                self._group_key_value(po_number),
                self._group_key_value(source_factory),
                self._group_key_value(working_num),
                self._group_key_value(article_num),
                self._group_key_value(row[tms_columns["article_name"]]),
                self._group_key_value(row[tms_columns["crd"]]),
                self._group_key_value(row[tms_columns["podd"]]),
                self._group_key_value(shipment_method),
                self._group_key_value(freight_pay_method),
                self._group_key_value(row[tms_columns["gps"]]),
                self._group_key_value(row[tms_columns["country"]]),
            ])
            if key not in tms_groups:
                tms_groups[key] = {
                    **group_values,
                    'Quantity': 0.0,
                }
            combo_key = (
                self._group_key_value(source_factory),
                self._group_key_value(working_num),
                self._group_key_value(article_num),
                self._group_key_value(row[tms_columns["gps"]]),
                self._group_key_value(row[tms_columns["country"]]),
            )
            if po_number:
                po_combo_keys[po_number.upper()].add(combo_key)
            qty = self._optional_float(row[tms_columns["quantity"]]) or 0.0
            tms_groups[key]['Quantity'] += qty

        return working_numbers, used_article_keys, tms_groups, po_combo_keys

    def _build_allocation_lookup(
        self,
        allocation_df: Optional[pd.DataFrame],
        diagnostics: List[Dict[str, Any]],
        seen_diagnostics: Set[Tuple[str, str, str]],
    ) -> Dict[str, str]:
        allocation_lookup: Dict[str, str] = {}
        if allocation_df is None:
            return allocation_lookup

        allocation_po_col = self._require_column(allocation_df, ["PO"], "Allocation Factory")
        allocation_col = self._require_column(allocation_df, ["Allocation"], "Allocation Factory")
        allocation_conflicts: Dict[str, Set[str]] = defaultdict(set)
        for _, row in allocation_df.iterrows():
            po_key = self._clean_key(row[allocation_po_col]).upper()
            allocation_value = self._clean_text(row[allocation_col])
            if not po_key or not allocation_value:
                continue
            allocation_conflicts[po_key].add(allocation_value)
            if po_key not in allocation_lookup:
                allocation_lookup[po_key] = allocation_value
        for po_key, values in allocation_conflicts.items():
            if len(values) > 1:
                self._add_diagnostic(
                    diagnostics,
                    seen_diagnostics,
                    "WARN",
                    "ALLOCATION_PO_CONFLICT",
                    po_key,
                    f"Allocation Factory 同一个 PO 存在多个 Allocation：{sorted(values)}；Result 使用首个值。",
                )

        return allocation_lookup

    def _build_shipment_lookup(self, shipment_df: Optional[pd.DataFrame]) -> Dict[str, List[Dict[str, Any]]]:
        shipment_lookup: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        if shipment_df is None:
            return shipment_lookup

        shipment_po_col = self._require_column(shipment_df, ["purchasingdocument"], "Shipment Method")
        shipment_method_col = self._require_column(shipment_df, ["shippinginstruction_desc"], "Shipment Method")
        shipment_podd_col = self._require_column(shipment_df, ["po_delivery_date"], "Shipment Method")
        shipment_qty_col = self._require_column(
            shipment_df,
            ["pord_order_qty", "Sum of pord_order_qty"],
            "Shipment Method",
        )
        for _, row in shipment_df.iterrows():
            po_key = self._clean_key(row[shipment_po_col]).upper()
            if not po_key:
                continue
            shipment_lookup[po_key].append({
                "Shipment Method": self._clean_text(row[shipment_method_col]),
                "PODD": self._clean_output_value(row[shipment_podd_col]),
                "Quantity": self._optional_float(row[shipment_qty_col]),
            })

        return shipment_lookup

    def _expand_tms_groups_with_shipment(
        self,
        tms_groups: Dict[Tuple[str, ...], Dict[str, Any]],
        shipment_lookup: Dict[str, List[Dict[str, Any]]],
        po_combo_keys: Dict[str, Set[Tuple[str, ...]]],
        diagnostics: List[Dict[str, Any]],
        seen_diagnostics: Set[Tuple[str, str, str]],
    ) -> List[Dict[str, Any]]:
        expanded_groups: List[Dict[str, Any]] = []
        for group in tms_groups.values():
            po_key = self._clean_key(group.get("_po_number")).upper()
            shipment_records = shipment_lookup.get(po_key, [])
            if shipment_records and len(po_combo_keys.get(po_key, set())) <= 1:
                for shipment_record in shipment_records:
                    next_group = dict(group)
                    next_group["Shipment Method"] = shipment_record["Shipment Method"]
                    next_group["PODD"] = shipment_record["PODD"]
                    if shipment_record["Quantity"] is not None:
                        next_group["Quantity"] = shipment_record["Quantity"]
                    expanded_groups.append(next_group)
            else:
                if shipment_records and len(po_combo_keys.get(po_key, set())) > 1:
                    self._add_diagnostic(
                        diagnostics,
                        seen_diagnostics,
                        "WARN",
                        "SHIPMENT_PO_MULTI_COMBO",
                        po_key,
                        "Shipment Method 表有该 PO，但 TMS 中同一 PO 对应多个 Article/客户组合；已保留 TMS 原数量，未按 Shipment 拆分。",
                    )
                expanded_groups.append(group)

        return expanded_groups

    def _build_article_lookup(
        self,
        tms_price_df: pd.DataFrame,
        tms_price_columns: Dict[str, Optional[str]],
        used_article_keys: Set[Tuple[str, str]],
        diagnostics: List[Dict[str, Any]],
        seen_diagnostics: Set[Tuple[str, str, str]],
    ) -> Tuple[Dict[Tuple[str, str], Dict[str, Any]], Dict[Tuple[str, str], Set[str]]]:
        article_candidates: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
        development_working_by_season_factory: Dict[Tuple[str, str], Set[str]] = defaultdict(set)
        for _, row in tms_price_df.iterrows():
            key = self._make_article_key(row[tms_price_columns["working"]], row[tms_price_columns["article"]])
            if not key[0] or not key[1]:
                continue
            article_candidates.setdefault(key, []).append({
                'season': self._clean_text(row[tms_price_columns["season"]]),
                'marketing_forecast': self._clean_output_value(row[tms_price_columns["marketing_forecast"]]),
                'tms_price': self._optional_float(row[tms_price_columns["tms_price"]]),
                'milestone': self._clean_text(row[tms_price_columns["milestone"]]),
                'rank': self._article_priority_rank(row[tms_price_columns["milestone"]]),
            })
            factory_group_col = tms_price_columns.get("factory_group")
            if factory_group_col:
                season = self._clean_text(row[tms_price_columns["season"]])
                factory_group = self._clean_text(row[factory_group_col])
                working = self._clean_text(row[tms_price_columns["working"]])
                if season and factory_group and working:
                    development_working_by_season_factory[(season, factory_group)].add(working)

        article_lookup: Dict[Tuple[str, str], Dict[str, Any]] = {}
        for key, candidates in article_candidates.items():
            # 同一个 Article 可能有多条 Milestone 成本，Result 必须按既定业务优先级稳定取值。
            selected = self._select_article_candidate(candidates)
            article_lookup[key] = selected
            if len(candidates) > 1 and key in used_article_keys:
                milestones = sorted({item['milestone'] for item in candidates if item['milestone']})
                self._add_diagnostic(
                    diagnostics,
                    seen_diagnostics,
                    "INFO",
                    "ARTICLE_PRIORITY",
                    " / ".join(key),
                    f"Article 存在 {len(candidates)} 条成本记录，已按 Final > P2 > P1 > PREC 选择 {selected['milestone']}；候选 Milestone：{milestones}。",
                )

        return article_lookup, development_working_by_season_factory

    def _build_price_lookup_context(
        self,
        price_df: pd.DataFrame,
        price_columns: Dict[str, Optional[str]],
        pack_df: Optional[pd.DataFrame],
        development_working_by_season_factory: Dict[Tuple[str, str], Set[str]],
    ) -> Tuple[
        Dict[Tuple[str, str], Any],
        Dict[str, Set[Any]],
        Dict[str, Set[str]],
        Dict[Tuple[str, str, str], Dict[str, Any]],
        Dict[Tuple[str, str], Dict[str, Any]],
        Dict[Tuple[str, str, str], Set[Any]],
        Dict[Tuple[str, str], Set[Any]],
        List[Dict[str, Any]],
    ]:
        pack_lookup: Dict[Tuple[str, str], Any] = {}
        pack_by_working: Dict[str, Set[Any]] = {}
        season_by_working: Dict[str, Set[str]] = {}
        price_group_records: Dict[Tuple[str, str, str], List[Dict[str, Any]]] = defaultdict(list)
        price_factory_records: Dict[Tuple[str, str], List[Dict[str, Any]]] = defaultdict(list)
        for _, row in price_df.iterrows():
            working_key = self._clean_key(row[price_columns["working"]]).upper()
            season_key = self._clean_key(row[price_columns["season"]]).upper()
            factory_key = self._clean_key(row[price_columns["factory"]]).upper()
            article_key = self._clean_key(row[price_columns["article"]]).upper()
            factory_price = self._optional_float(row[price_columns["factory_price"]])
            tms_price_fallback = (
                self._optional_float(row[price_columns["tms_price"]])
                if price_columns.get("tms_price")
                else None
            )
            pack_value = (
                self._clean_output_value(row[price_columns["pack"]])
                if price_columns.get("pack")
                else ""
            )
            if not working_key:
                continue
            if season_key:
                season_by_working.setdefault(working_key, set()).add(season_key)
            pack_by_working.setdefault(working_key, set()).add(pack_value)
            if season_key and (working_key, season_key) not in pack_lookup:
                pack_lookup[(working_key, season_key)] = pack_value
            if factory_price is None:
                continue
            price_record = {
                "pack": pack_value,
                "factory_price": factory_price,
                "tms_price": tms_price_fallback,
                "factory": factory_key,
                "article": article_key,
            }
            if factory_key:
                price_factory_records[(working_key, factory_key)].append(price_record)
            group_key = self._make_factory_group_key(season_key, working_key, factory_key)
            if not all(group_key):
                continue
            price_group_records[group_key].append(price_record)

        if pack_df is not None:
            pack_working_col = self._find_column(pack_df, ["Working Number"])
            pack_season_col = self._find_column(pack_df, ["Season"])
            pack_col = self._find_column(pack_df, ["Pack"])
            if pack_working_col and pack_season_col and pack_col:
                # 兼容旧流程里单独上传的 Pack 表：只补充缺失映射，不覆盖 Factory Price 已带出的 Pack。
                for _, row in pack_df.iterrows():
                    working_key = self._clean_key(row[pack_working_col]).upper()
                    season_key = self._clean_key(row[pack_season_col]).upper()
                    pack_value = self._clean_output_value(row[pack_col])
                    if not working_key:
                        continue
                    pack_by_working.setdefault(working_key, set()).add(pack_value)
                    if season_key and (working_key, season_key) not in pack_lookup:
                        pack_lookup[(working_key, season_key)] = pack_value

        price_group_lookup = {
            key: records[0]
            for key, records in price_group_records.items()
        }
        price_factory_lookup = {
            key: records[0]
            for key, records in price_factory_records.items()
        }
        factory_conflict_groups = {
            key: {record["factory_price"] for record in records}
            for key, records in price_group_records.items()
            if len({record["factory_price"] for record in records}) > 1
        }
        factory_fallback_conflict_groups = {
            key: {record["factory_price"] for record in records}
            for key, records in price_factory_records.items()
            if len({record["factory_price"] for record in records}) > 1
        }
        development_style_rows = [
            {
                "Season": season,
                "Factory": factory,
                "Development Style Count": len(workings),
            }
            for (season, factory), workings in sorted(
                development_working_by_season_factory.items(),
                key=lambda item: self._season_factory_sort_key(item[0]),
            )
        ]

        return (
            pack_lookup,
            pack_by_working,
            season_by_working,
            price_group_lookup,
            price_factory_lookup,
            factory_conflict_groups,
            factory_fallback_conflict_groups,
            development_style_rows,
        )

    def _build_result_rows(
        self,
        expanded_groups: List[Dict[str, Any]],
        allocation_lookup: Dict[str, str],
        article_lookup: Dict[Tuple[str, str], Dict[str, Any]],
        pack_lookup: Dict[Tuple[str, str], Any],
        pack_by_working: Dict[str, Set[Any]],
        season_by_working: Dict[str, Set[str]],
        price_group_lookup: Dict[Tuple[str, str, str], Dict[str, Any]],
        price_factory_lookup: Dict[Tuple[str, str], Dict[str, Any]],
        factory_conflict_groups: Dict[Tuple[str, str, str], Set[Any]],
        factory_fallback_conflict_groups: Dict[Tuple[str, str], Set[Any]],
        diagnostics: List[Dict[str, Any]],
        seen_diagnostics: Set[Tuple[str, str, str]],
    ) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
        results: List[Dict[str, Any]] = []
        missing_article_count = 0
        missing_pack_count = 0
        ambiguous_pack_count = 0
        missing_factory_prices = 0
        missing_tms_prices = 0
        highlighted_factory_conflicts = 0

        for group in expanded_groups:
            working_key = self._clean_key(group['Working Number']).upper()
            article_key = self._clean_key(group['Article Number']).upper()
            source_factory_key = self._clean_key(group['_source_factory']).upper()
            po_key = self._clean_key(group.get('_po_number')).upper()
            output_factory = allocation_lookup.get(po_key, group['Factory'])
            factory_key = self._clean_key(output_factory).upper()
            article_data = article_lookup.get((working_key, article_key))

            season_value = article_data.get('season') if article_data else ""
            marketing_forecast = article_data.get('marketing_forecast') if article_data else ""
            tms_price = article_data.get('tms_price') if article_data else None
            missing_article = article_data is None
            if missing_article:
                missing_article_count += 1
                self._add_diagnostic(
                    diagnostics,
                    seen_diagnostics,
                    "WARN",
                    "ARTICLE_MISSING",
                    f"{working_key} / {article_key}",
                    "TMS 明细未在 Article 表匹配到 Working Number (M) + Article Number (A)。",
                )

            if not season_value:
                fallback_seasons = {season for season in season_by_working.get(working_key, set()) if season}
                if len(fallback_seasons) == 1:
                    season_value = next(iter(fallback_seasons))
                    self._add_diagnostic(
                        diagnostics,
                        seen_diagnostics,
                        "INFO",
                        "SEASON_FACTORY_PRICE_FALLBACK",
                        working_key,
                        "TMS Price 未匹配到 Season，已使用 Factory Price 表中同一 Working Number 的唯一 Season 兜底。",
                    )
                elif len(fallback_seasons) > 1:
                    self._add_diagnostic(
                        diagnostics,
                        seen_diagnostics,
                        "WARN",
                        "SEASON_AMBIGUOUS",
                        working_key,
                        f"Factory Price 表中同一 Working Number 存在多个 Season，无法兜底：{sorted(fallback_seasons)}。",
                    )

            season_key = self._clean_key(season_value).upper()
            pack_value = pack_lookup.get((working_key, season_key))
            missing_pack = False
            ambiguous_pack = False

            factory_lookup_key = self._make_factory_group_key(season_value, working_key, factory_key)
            price_record = price_group_lookup.get(factory_lookup_key)
            matched_price_key: Tuple[str, ...] = factory_lookup_key
            matched_price_rule = "Season + Working Number + Factory"
            conflict_values = factory_conflict_groups.get(factory_lookup_key)
            if price_record is None and factory_key != source_factory_key:
                # Allocation Factory 覆盖目标工厂，但旧 Factory Price 可能仍只按 TMS 原工厂维护价格。
                # 先用 Allocation 匹配，失败再回源工厂，避免把历史价格表误判为缺价。
                source_factory_lookup_key = self._make_factory_group_key(
                    season_value,
                    working_key,
                    source_factory_key,
                )
                price_record = price_group_lookup.get(source_factory_lookup_key)
                if price_record is not None:
                    matched_price_key = source_factory_lookup_key
                    matched_price_rule = "Season + Working Number + Factory"
                    conflict_values = factory_conflict_groups.get(source_factory_lookup_key)
                    self._add_diagnostic(
                        diagnostics,
                        seen_diagnostics,
                        "INFO",
                        "FACTORY_PRICE_SOURCE_FACTORY_FALLBACK",
                        f"{po_key or 'NO_PO'} / {working_key} / {article_key}",
                        "Allocation 覆盖后的 Factory 未匹配到价格，已按 TMS 原 Factory 匹配 Factory Price。",
                    )
            if price_record is None:
                factory_fallback_key = (working_key, factory_key)
                price_record = price_factory_lookup.get(factory_fallback_key)
                if price_record is not None:
                    matched_price_key = factory_fallback_key
                    matched_price_rule = "Working Number + Factory"
                    conflict_values = factory_fallback_conflict_groups.get(factory_fallback_key)
            if price_record is None and factory_key != source_factory_key:
                source_factory_fallback_key = (working_key, source_factory_key)
                price_record = price_factory_lookup.get(source_factory_fallback_key)
                if price_record is not None:
                    matched_price_key = source_factory_fallback_key
                    matched_price_rule = "Working Number + Factory"
                    conflict_values = factory_fallback_conflict_groups.get(source_factory_fallback_key)
                    self._add_diagnostic(
                        diagnostics,
                        seen_diagnostics,
                        "INFO",
                        "FACTORY_PRICE_SOURCE_FACTORY_FALLBACK",
                        f"{po_key or 'NO_PO'} / {working_key} / {article_key}",
                        "Allocation 覆盖后的 Factory 未匹配到价格，已按 TMS 原 Factory + Working Number 匹配 Factory Price。",
                    )
            factory_price_conflict = bool(conflict_values)
            if factory_price_conflict:
                highlighted_factory_conflicts += 1
                self._add_diagnostic(
                    diagnostics,
                    seen_diagnostics,
                    "WARN",
                    "FACTORY_PRICE_CONFLICT",
                    " / ".join(matched_price_key),
                    f"Factory Price 表同一个 {matched_price_rule} 存在多个 Factory Price：{sorted(conflict_values)}；Result 已填写第一个匹配价格并高亮对应价格单元格。",
                )
            factory_price = price_record.get("factory_price") if price_record else None
            if price_record and price_record.get("pack"):
                pack_value = price_record["pack"]
            if not pack_value:
                fallback_packs = {pack for pack in pack_by_working.get(working_key, set()) if pack}
                if len(fallback_packs) == 1:
                    pack_value = next(iter(fallback_packs))
                elif len(fallback_packs) > 1:
                    ambiguous_pack = True
                    ambiguous_pack_count += 1
                    self._add_diagnostic(
                        diagnostics,
                        seen_diagnostics,
                        "WARN",
                        "PACK_AMBIGUOUS",
                        f"{working_key} / {season_key or 'NO_SEASON'}",
                        f"Pack 表同一个 Working Number 有多个 Pack，无法在缺少 Season 精确匹配时兜底：{sorted(fallback_packs)}。",
                    )
                else:
                    missing_pack = True
                    missing_pack_count += 1
                    self._add_diagnostic(
                        diagnostics,
                        seen_diagnostics,
                        "WARN",
                        "PACK_MISSING",
                        f"{working_key} / {season_key or 'NO_SEASON'}",
                        "Pack 表未匹配到 Working Number + Season、命中的 Factory Price 记录 Pack，或唯一 Working Number 兜底值。",
                    )
            missing_factory_price = factory_price is None
            if missing_factory_price:
                missing_factory_prices += 1
                self._add_diagnostic(
                    diagnostics,
                    seen_diagnostics,
                    "WARN",
                    "FACTORY_PRICE_MISSING",
                    " / ".join(factory_lookup_key),
                    "Factory Price 表未按 Season + Working Number + Factory 或 Working Number + Factory 匹配到价格。",
                )

            if tms_price is None:
                if price_record and price_record.get("tms_price") is not None:
                    tms_price = price_record["tms_price"]
                    self._add_diagnostic(
                        diagnostics,
                        seen_diagnostics,
                        "INFO",
                        "TMS_PRICE_FACTORY_PRICE_FALLBACK",
                        f"{working_key} / {article_key}",
                        "TMS Price 文件未匹配到 Intl. FOB (C)，已使用 Factory Price 表中的 TMS Price。",
                    )
            if tms_price is None:
                missing_tms_prices += 1
                self._add_diagnostic(
                    diagnostics,
                    seen_diagnostics,
                    "WARN",
                    "TMS_PRICE_MISSING",
                    f"{working_key} / {article_key}",
                    "TMS Price 文件未匹配到可用 Intl. FOB (C)，TMS Price 与 TMS Amount 留空。",
                )

            quantity = group['Quantity']
            factory_amount = factory_price * quantity if factory_price is not None else None
            tms_amount = tms_price * quantity if tms_price is not None else None

            results.append({
                'Pack': pack_value or "",
                'Season': season_value or "",
                'Factory': output_factory,
                'Working Number': group['Working Number'],
                'Article Number': group['Article Number'],
                'Article Name': group['Article Name'],
                'CRD': group['CRD'],
                'PODD': group['PODD'],
                'Gps Customer Number': group['Gps Customer Number'],
                'Country/Region': group['Country/Region'],
                'Shipment Method': group['Shipment Method'],
                'Freight Pay Method': group.get('Freight Pay Method', ""),
                'Marketing Forecast(M)': marketing_forecast,
                'Quantity': quantity,
                'Factory Price(USD)': factory_price,
                'Factory Amount(USD)': factory_amount,
                'TMS Price(USD)': tms_price,
                'TMS Amount(USD)': tms_amount,
                '_factory_amount_value': factory_amount,
                '_tms_amount_value': tms_amount,
                '_factory_price_conflict': factory_price_conflict,
                '_missing_factory_price': missing_factory_price,
                '_missing_tms_price': tms_price is None,
                '_missing_article': missing_article,
                '_missing_pack': missing_pack,
                '_ambiguous_pack': ambiguous_pack,
            })

        stats = {
            "missing_article_count": missing_article_count,
            "missing_pack_count": missing_pack_count,
            "ambiguous_pack_count": ambiguous_pack_count,
            "missing_factory_prices": missing_factory_prices,
            "missing_tms_prices": missing_tms_prices,
            "highlighted_factory_conflicts": highlighted_factory_conflicts,
        }
        return results, stats

    def process_reports(
        self,
        tms_paths: List[str],
        tms_price_paths: List[str],
        price_paths: List[str],
        pack_paths: Optional[List[str]] = None,
        output_dir: Optional[str] = None,
        allocation_paths: Optional[List[str]] = None,
        shipment_method_paths: Optional[List[str]] = None,
        request_id: str = "",
    ) -> Dict[str, Any]:
        """主处理流程"""

        result = {
            'success': False,
            'message': '',
            'logs': [],
            'output_path': None,
            'working_count': 0,
            'result_count': 0,
            'diagnostics_count': 0
        }

        def log(msg: str):
            result['logs'].append(msg)

        try:
            log("=" * 80)
            log("开始生成 Sophia & Tina 报表")
            log("=" * 80)

            # 读取各类文件
            log("\n📖 正在读取 TMS 文件...")
            tms_df, tms_logs = self.read_excel_files(tms_paths)
            result['logs'].extend(tms_logs)

            if tms_df is None:
                result['message'] = 'TMS 文件读取失败'
                result['public_error'] = result['message']
                return result

            log(f"✅ TMS 文件读取完成，共 {len(tms_df)} 行数据")

            log("\n📖 正在读取 TMS Price 文件...")
            tms_price_df, tms_price_logs = self.read_excel_files(tms_price_paths)
            result['logs'].extend(tms_price_logs)

            if tms_price_df is None:
                result['message'] = 'TMS Price 文件读取失败'
                result['public_error'] = result['message']
                return result

            log(f"✅ TMS Price 文件读取完成，共 {len(tms_price_df)} 行数据")

            log("\n📖 正在读取 Factory Price 文件...")
            # Factory Price 经常插入说明行或拆到非首个 sheet，按必需列扫描以兼容旧模板。
            price_df, price_logs = self.read_excel_files_with_detected_header(
                price_paths,
                [["Season"], ["Working Number"], ["Article Number"], ["Factory"], ["Factory Price"]],
                scan_all_sheets=True,
            )
            result['logs'].extend(price_logs)

            if price_df is None:
                result['message'] = 'Factory Price 文件读取失败'
                result['public_error'] = result['message']
                return result

            log(f"✅ Factory Price 文件读取完成，共 {len(price_df)} 行数据")

            pack_df: Optional[pd.DataFrame] = None
            if pack_paths:
                log("\n📖 正在读取兼容 Pack 文件...")
                pack_df, pack_logs = self.read_excel_files(pack_paths)
                result['logs'].extend(pack_logs)
                if pack_df is not None:
                    log(f"✅ Pack 文件读取完成，共 {len(pack_df)} 行数据")

            allocation_df: Optional[pd.DataFrame] = None
            if allocation_paths:
                log("\n📖 正在读取 Allocation Factory 文件...")
                allocation_df, allocation_logs = self.read_excel_files_with_detected_header(
                    allocation_paths,
                    [["Allocation"], ["PO"]],
                )
                result['logs'].extend(allocation_logs)
                if allocation_df is not None:
                    log(f"✅ Allocation Factory 文件读取完成，共 {len(allocation_df)} 行数据")

            shipment_df: Optional[pd.DataFrame] = None
            if shipment_method_paths:
                log("\n📖 正在读取 Shipment Method 文件...")
                # Shipment Method 文件的表头来自外部导出，列名存在大小写/汇总名前缀差异，按别名组识别。
                shipment_df, shipment_logs = self.read_excel_files_with_detected_header(
                    shipment_method_paths,
                    [["purchasingdocument"], ["shippinginstruction_desc"], ["po_delivery_date"], ["pord_order_qty", "Sum of pord_order_qty"]],
                )
                result['logs'].extend(shipment_logs)
                if shipment_df is not None:
                    log(f"✅ Shipment Method 文件读取完成，共 {len(shipment_df)} 行数据")

            # 检查必要列
            log(f"\n🔍 正在检查必要的列...")
            try:
                tms_columns, tms_price_columns, price_columns = self._resolve_process_columns(
                    tms_df,
                    tms_price_df,
                    price_df,
                )
            except PublicProcessingError as exc:
                msg = "缺少必要的列：\n" + str(exc)
                log(f"❌ {msg}")
                result['message'] = msg
                result['public_error'] = msg
                return result

            log("✅ 所有必要列检查通过")

            log(f"\n🔄 正在按 TMS 明细维度汇总 Ordered Quantity...")
            log(f"📊 TMS 文件共 {len(tms_df)} 行数据")

            diagnostics: List[Dict[str, Any]] = []
            seen_diagnostics: Set[Tuple[str, str, str]] = set()

            working_numbers, used_article_keys, tms_groups, po_combo_keys = self._build_tms_detail_groups(
                tms_df,
                tms_columns,
            )

            log(f"✅ TMS 明细汇总完成：{len(tms_groups)} 行，{len(working_numbers)} 个 Working Number")

            allocation_lookup = self._build_allocation_lookup(
                allocation_df,
                diagnostics,
                seen_diagnostics,
            )
            shipment_lookup = self._build_shipment_lookup(shipment_df)
            expanded_groups = self._expand_tms_groups_with_shipment(
                tms_groups,
                shipment_lookup,
                po_combo_keys,
                diagnostics,
                seen_diagnostics,
            )

            log("📊 正在构建 TMS Price / Factory Price / Pack 查找字典...")

            article_lookup, development_working_by_season_factory = self._build_article_lookup(
                tms_price_df,
                tms_price_columns,
                used_article_keys,
                diagnostics,
                seen_diagnostics,
            )

            (
                pack_lookup,
                pack_by_working,
                season_by_working,
                price_group_lookup,
                price_factory_lookup,
                factory_conflict_groups,
                factory_fallback_conflict_groups,
                development_style_rows,
            ) = self._build_price_lookup_context(
                price_df,
                price_columns,
                pack_df,
                development_working_by_season_factory,
            )

            log(f"✅ TMS Price 匹配键：{len(article_lookup)}；Factory Price 匹配键：{len(price_group_lookup)}；Pack 匹配键：{len(pack_lookup)}")

            log(f"\n📊 正在生成 {len(self.RESULT_HEADERS)} 列 Result 数据...")
            results, result_stats = self._build_result_rows(
                expanded_groups,
                allocation_lookup,
                article_lookup,
                pack_lookup,
                pack_by_working,
                season_by_working,
                price_group_lookup,
                price_factory_lookup,
                factory_conflict_groups,
                factory_fallback_conflict_groups,
                diagnostics,
                seen_diagnostics,
            )

            missing_article_count = result_stats["missing_article_count"]
            missing_pack_count = result_stats["missing_pack_count"]
            ambiguous_pack_count = result_stats["ambiguous_pack_count"]
            missing_factory_prices = result_stats["missing_factory_prices"]
            missing_tms_prices = result_stats["missing_tms_prices"]
            highlighted_factory_conflicts = result_stats["highlighted_factory_conflicts"]

            log(f"\n✅ 共生成 {len(results)} 条 Result 明细记录")
            if missing_article_count:
                log(f"  ⚠️ {missing_article_count} 条 Result 明细未匹配到 TMS Price 记录")
            if missing_pack_count:
                log(f"  ⚠️ {missing_pack_count} 条 Result 明细未匹配到 Pack")
            if ambiguous_pack_count:
                log(f"  ⚠️ {ambiguous_pack_count} 条 Result 明细 Pack 存在多值歧义")
            if missing_factory_prices:
                log(f"  ⚠️ {missing_factory_prices} 条 Result 明细未匹配到 Factory Price")
            if missing_tms_prices:
                log(f"  ⚠️ {missing_tms_prices} 条 Result 明细未匹配到 TMS Price Intl. FOB (C)")
            if highlighted_factory_conflicts:
                log(f"  ⚠️ {highlighted_factory_conflicts} 条 Result 明细因同 Season/Working/Factory 多 Factory Price 已高亮")

            result['working_count'] = len(working_numbers)
            result['result_count'] = len(results)
            result['diagnostics_count'] = len(diagnostics)

            log(f"\n💾 正在保存结果报表...")

            if output_dir is None:
                output_dir = os.path.dirname(tms_paths[0])

            ensure_dir(output_dir)

            default_name = build_generated_output_filename("sophia_tina_result", request_id)

            output_path = os.path.join(output_dir, default_name)

            write_generated_output_atomically(
                output_path,
                lambda temporary_path: self.save_st_result(
                    results,
                    temporary_path,
                    diagnostics,
                    development_style_rows,
                ),
            )

            result['output_path'] = output_path

            log(f"\n{'='*80}")
            log(f"✅ 报表生成完成！")
            log(f"{'='*80}")
            log(f"结果文件：{output_path}")
            if self.last_excel_normalize_warning:
                log(f"⚠️ {self.last_excel_normalize_warning}")

            result['success'] = True
            result['message'] = f"Sophia & Tina 报表生成完成，共生成 {len(results)} 条 Result 明细记录"

        except (PublicProcessingError, HeaderDetectionError) as exc:
            public_error = str(exc)
            log(f"\n❌ {public_error}")
            result['message'] = public_error
            result['public_error'] = public_error
        except Exception:
            logger.exception("Sophia/Tina report generation failed")
            result['message'] = PROCESSING_ERROR_MESSAGE
            result['logs'] = [PROCESSING_ERROR_MESSAGE]

        return result
