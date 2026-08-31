# -*- coding: utf-8 -*-
"""
Jane BOM 汇总模块。

根据 BOM 文件里的 Working # 和 Season 匹配 Pack.xlsx，再把 MAIN COMPONENT
物料按 Article/Color 展开成汇总表。
"""

import logging
import os
from typing import Any, Dict, List, Sequence, Tuple

import openpyxl
from openpyxl.styles import Font, PatternFill
from openpyxl.workbook.workbook import Workbook
from openpyxl.worksheet.worksheet import Worksheet

from utils.excel_legacy_conversion import ensure_openpyxl_workbook_path
from utils.excel_header_detection import HeaderDetectionError, locate_openpyxl_header, normalize_whitespace_header
from utils.file_utils import build_generated_output_filename, ensure_dir, write_generated_output_atomically
from utils.public_error_utils import PROCESSING_ERROR_MESSAGE, PublicProcessingError


logger = logging.getLogger(__name__)


class JaneBomSummaryModule:
    """Jane-BOM 汇总业务逻辑。"""

    OUTPUT_HEADERS = [
        "Pack",
        "Working #",
        "Season",
        "Factory",
        "Articles",
        "Part Group #",
        "Material Reference #",
        "Material Name",
        "Group Code Supplier",
        "Supplier Name",
        "Material Description",
        "Color",
    ]
    SORT_HEADERS = ("Articles", "Factory", "Working #", "Pack", "Season")
    MATERIAL_DESCRIPTION_REQUIRED_WORDS = ("RECYCLED", "COTTON")
    MATERIAL_DESCRIPTION_HIGHLIGHT_FILL = PatternFill("solid", fgColor="FFF2CC")
    REQUIRED_PACK_COLUMNS = {
        "pack": "Pack",
        "season": "Season",
        "working number": "Working Number",
    }
    BOM_REQUIRED_COLUMNS = (
        "Part Group #",
        "Material Reference #",
        "Material Name",
        "Group Code Supplier",
        "Supplier Name",
        "Material Description",
        "Color",
    )
    BOM_HEADER_SCAN_ROWS = 80
    BOM_METADATA_FIELDS = (
        ("Working #", "B1"),
        ("Season", "B3"),
        ("Factory", "B5"),
    )
    MAIN_COMPONENT_SECTION = "MAIN COMPONENT"

    @staticmethod
    def _normalize_text(value: Any) -> str:
        if value is None:
            return ""
        text = str(value).strip()
        if text.lower() in {"none", "nan", "nat"}:
            return ""
        return text

    @classmethod
    def _normalize_key(cls, value: Any) -> str:
        return cls._normalize_text(value).upper()

    @classmethod
    def _parse_article_from_group(cls, value: Any) -> str:
        parts = [part.strip() for part in cls._normalize_text(value).split("|")]
        if len(parts) >= 2:
            return parts[1]
        return ""

    @classmethod
    def _sort_output_rows(cls, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        return sorted(
            rows,
            key=lambda row: tuple(cls._normalize_key(row.get(header, "")) for header in cls.SORT_HEADERS),
        )

    @classmethod
    def _material_description_needs_highlight(cls, value: Any) -> bool:
        description = cls._normalize_key(value)
        return not any(word in description for word in cls.MATERIAL_DESCRIPTION_REQUIRED_WORDS)

    def _read_pack_lookup(self, pack_path: str, logs: List[str]) -> Dict[Tuple[str, str], str]:
        prepared_pack_path = os.fspath(
            ensure_openpyxl_workbook_path(
                pack_path,
                os.path.dirname(os.path.abspath(pack_path)),
                role_label="Pack",
                warnings=logs,
            ),
        )
        wb = openpyxl.load_workbook(prepared_pack_path, data_only=True)
        try:
            # Pack 文件的 sheet 名不稳定，按关键列扫描表头，比固定读取第一个 sheet 更安全。
            header_result = locate_openpyxl_header(
                wb,
                self.REQUIRED_PACK_COLUMNS.values(),
                file_label=os.path.basename(pack_path),
                role_label="Pack",
                max_scan_rows=10,
            )
            ws = wb[header_result.sheet_name]
            header_row = header_result.header_row
            header_columns = header_result.columns

            pack_col = header_columns["pack"]
            season_col = header_columns["season"]
            working_col = header_columns["working number"]
            lookup: Dict[Tuple[str, str], str] = {}

            for row_index in range(header_row + 1, ws.max_row + 1):
                pack = self._normalize_text(ws.cell(row=row_index, column=pack_col).value)
                season = self._normalize_key(ws.cell(row=row_index, column=season_col).value)
                working = self._normalize_key(ws.cell(row=row_index, column=working_col).value)
                if not working or not season:
                    continue

                key = (working, season)
                existing = lookup.get(key)
                if existing and existing != pack:
                    raise PublicProcessingError(f"Pack 表存在重复映射：{working} + {season} -> {existing} / {pack}")
                lookup[key] = pack
        finally:
            wb.close()

        logs.append(f"Pack 映射读取完成：{len(lookup)} 个 Working Number + Season")
        return lookup

    @classmethod
    def _read_bom_metadata(cls, ws: Worksheet) -> Tuple[str, str, str]:
        return (
            cls._normalize_text(ws["B1"].value),
            cls._normalize_text(ws["B3"].value),
            cls._normalize_text(ws["B5"].value),
        )

    @classmethod
    def _missing_bom_metadata_fields(cls, ws: Worksheet) -> List[str]:
        return [
            field_name
            for field_name, cell_coordinate in cls.BOM_METADATA_FIELDS
            if not cls._normalize_text(ws[cell_coordinate].value)
        ]

    def _locate_bom_sheet(self, wb: Workbook, bom_filename: str) -> Tuple[Worksheet, int, Dict[str, int]]:
        # BOM 表头位置随供应商模板浮动，同时 B1/B3/B5 是业务必需元数据；
        # 一起参与诊断，方便用户定位是表头问题还是固定单元格缺失。
        header_result = locate_openpyxl_header(
            wb,
            self.BOM_REQUIRED_COLUMNS,
            file_label=bom_filename,
            role_label="BOM",
            max_scan_rows=self.BOM_HEADER_SCAN_ROWS,
            metadata_missing_reader=self._missing_bom_metadata_fields,
        )
        return wb[header_result.sheet_name], header_result.header_row, header_result.columns

    def _parse_bom_rows(
        self,
        bom_path: str,
        pack_lookup: Dict[Tuple[str, str], str],
        logs: List[str],
    ) -> List[Dict[str, Any]]:
        bom_filename = os.path.basename(bom_path)
        prepared_bom_path = os.fspath(
            ensure_openpyxl_workbook_path(
                bom_path,
                os.path.dirname(os.path.abspath(bom_path)),
                role_label="BOM",
                warnings=logs,
            ),
        )
        wb = openpyxl.load_workbook(prepared_bom_path, data_only=False)
        try:
            ws, header_row, header_columns = self._locate_bom_sheet(wb, bom_filename)

            working, season, factory = self._read_bom_metadata(ws)
            if not working or not season or not factory:
                raise PublicProcessingError(f"{bom_filename} / {ws.title} 缺少 Working #、Season 或 Factory")

            article_columns: List[Tuple[int, str]] = []
            for column_index in range(1, ws.max_column + 1):
                header = normalize_whitespace_header(ws.cell(row=header_row, column=column_index).value)
                if header != "color":
                    continue
                # 每个 Color 列上一行写的是对应 Article，BOM 汇总需要按 Article + Color 展开多行。
                article = self._parse_article_from_group(ws.cell(row=header_row - 1, column=column_index).value)
                if article:
                    article_columns.append((column_index, article))

            if not article_columns:
                raise PublicProcessingError(f"{bom_filename} / {ws.title} 未识别到 Article/Color 列")

            pack = pack_lookup.get((self._normalize_key(working), self._normalize_key(season)), "")
            if not pack:
                # Pack 缺失只影响辅助字段，不影响 MAIN COMPONENT 明细核对，因此降级为 warning。
                logs.append(f"WARN: {bom_filename} 未匹配到 Pack：{working} + {season}")

            rows: List[Dict[str, Any]] = []
            current_section = ""
            for row_index in range(header_row + 1, ws.max_row + 1):
                part_name = self._normalize_text(ws.cell(row=row_index, column=2).value)
                part_group = self._normalize_text(ws.cell(row=row_index, column=header_columns["part group #"]).value)
                material_ref = self._normalize_text(
                    ws.cell(row=row_index, column=header_columns["material reference #"]).value
                )

                # BOM 的 section 行只有 Part Name，没有 Part Group / Material Reference。
                if part_name and not part_group and not material_ref:
                    current_section = part_name.upper()
                    continue

                if current_section != self.MAIN_COMPONENT_SECTION or not material_ref:
                    continue

                base_row = {
                    "Pack": pack,
                    "Working #": working,
                    "Season": season,
                    "Factory": factory,
                    "Part Group #": part_group,
                    "Material Reference #": material_ref,
                    "Material Name": self._normalize_text(
                        ws.cell(row=row_index, column=header_columns["material name"]).value
                    ),
                    "Group Code Supplier": self._normalize_text(
                        ws.cell(row=row_index, column=header_columns["group code supplier"]).value
                    ),
                    "Supplier Name": self._normalize_text(
                        ws.cell(row=row_index, column=header_columns["supplier name"]).value
                    ),
                    "Material Description": self._normalize_text(
                        ws.cell(row=row_index, column=header_columns["material description"]).value
                    ),
                }

                for color_column, article in article_columns:
                    color = self._normalize_text(ws.cell(row=row_index, column=color_column).value)
                    if not color:
                        continue
                    rows.append({
                        **base_row,
                        "Articles": article,
                        "Color": color,
                    })

            logs.append(f"{bom_filename} ({ws.title}) 解析完成：{len(rows)} 行")
            return rows
        finally:
            wb.close()

    def _create_output_workbook(self, rows: List[Dict[str, Any]]) -> openpyxl.Workbook:
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Sheet1"
        ws.append(self.OUTPUT_HEADERS)

        for row in self._sort_output_rows(rows):
            ws.append([row.get(header, "") for header in self.OUTPUT_HEADERS])

        # 表头样式保持克制，便于用户继续筛选和编辑。
        header_fill = PatternFill("solid", fgColor="D9EAF7")
        for cell in ws[1]:
            cell.font = Font(bold=True)
            cell.fill = header_fill
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = ws.dimensions

        description_column = self.OUTPUT_HEADERS.index("Material Description") + 1
        for row_index in range(2, ws.max_row + 1):
            cell = ws.cell(row=row_index, column=description_column)
            if self._material_description_needs_highlight(cell.value):
                cell.fill = self.MATERIAL_DESCRIPTION_HIGHLIGHT_FILL

        for column_cells in ws.columns:
            max_length = max(len(self._normalize_text(cell.value)) for cell in column_cells)
            ws.column_dimensions[column_cells[0].column_letter].width = min(max(max_length + 2, 10), 48)

        return wb

    def process_reports(
        self,
        bom_paths: Sequence[str],
        pack_path: str,
        output_dir: str,
        request_id: str = "",
    ) -> Dict[str, Any]:
        logs: List[str] = []
        try:
            if not bom_paths:
                raise PublicProcessingError("请至少上传 1 个 BOM 文件")

            ensure_dir(output_dir)
            logs.append("开始生成 Jane-BOM 汇总")
            pack_lookup = self._read_pack_lookup(pack_path, logs)

            rows: List[Dict[str, Any]] = []
            for bom_path in bom_paths:
                rows.extend(self._parse_bom_rows(bom_path, pack_lookup, logs))

            wb = self._create_output_workbook(rows)
            output_path = os.path.join(
                output_dir,
                build_generated_output_filename("jane_bom_summary", request_id),
            )
            write_generated_output_atomically(output_path, wb.save)

            return {
                "success": True,
                "message": f"Jane-BOM 汇总生成完成，结果文件：{output_path}",
                "logs": logs,
                "row_count": len(rows),
                "bom_count": len(bom_paths),
                "output_path": output_path,
            }
        except (PublicProcessingError, HeaderDetectionError) as exc:
            public_error = str(exc)
            return {
                "success": False,
                "message": public_error,
                "logs": [public_error],
                "public_error": public_error,
            }
        except Exception:
            logger.exception("Jane BOM summary failed")
            return {
                "success": False,
                "message": PROCESSING_ERROR_MESSAGE,
                "logs": [PROCESSING_ERROR_MESSAGE],
            }
