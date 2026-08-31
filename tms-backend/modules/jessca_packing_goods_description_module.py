from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill

from modules.draft_packing_compare_module import (
    DraftPackingCompareModule,
    ExtractedRecord,
    PackingExtractedPage,
)
from utils.file_utils import (
    build_generated_output_filename,
    create_thin_border,
    ensure_dir,
    write_generated_output_atomically,
)


STATUS_OK = "正常"
STATUS_MISSING = "缺失"
STATUS_UNRECOGNIZED = "未识别"


@dataclass(frozen=True)
class PackingGoodsDescriptionCheckRow:
    status: str
    issue_detail: str
    source_pdf: str
    invoice_number: str = ""
    page_number: int | None = None
    po_number: str = ""
    working_number: str = ""
    article_number: str = ""
    market_po: str = ""
    quantity: int | None = None
    cartons: int | None = None
    hs_code: str = ""
    goods_description: str = ""


class JesscaPackingGoodsDescriptionModule:
    """检测 Packing List PDF 中每条 PO Details 的 Goods Description 是否为空。"""

    ISSUE_SHEET = "缺失货描PO"
    DETAIL_SHEET = "全部PO明细"
    HEADERS = [
        "状态",
        "源 PDF",
        "Invoice No",
        "页码",
        "PO No",
        "Working No",
        "Article No",
        "Market PO",
        "Quantity",
        "Cartons",
        "HTS",
        "Goods Description",
        "问题说明",
    ]

    def __init__(self, packing_parser: DraftPackingCompareModule | None = None) -> None:
        self.packing_parser = packing_parser or DraftPackingCompareModule()

    def process_pdfs(
        self,
        packing_paths: list[str],
        output_dir: str | os.PathLike[str],
        request_id: str = "",
    ) -> dict[str, Any]:
        output_root = Path(output_dir)
        ensure_dir(str(output_root))

        rows: list[PackingGoodsDescriptionCheckRow] = []
        logs: list[str] = []
        for packing_path in packing_paths:
            source_pdf = os.path.basename(packing_path)
            logs.append(f"开始检测 Packing List PDF：{source_pdf}")
            file_rows = self.inspect_packing_file(packing_path)
            rows.extend(file_rows)
            logs.append(f"完成检测：{source_pdf}，记录 {len(file_rows)} 条")

        output_path = output_root / build_generated_output_filename(
            "packing_goods_description_check",
            request_id,
        )
        write_generated_output_atomically(
            str(output_path),
            lambda temporary_path: self._write_result_workbook(rows, Path(temporary_path)),
        )

        ok_count = sum(1 for row in rows if row.status == STATUS_OK)
        missing_count = sum(1 for row in rows if row.status == STATUS_MISSING)
        unrecognized_count = sum(1 for row in rows if row.status == STATUS_UNRECOGNIZED)

        return {
            "success": True,
            "message": "Packing List Goods Description 检测完成",
            "output_path": str(output_path),
            "file_count": len(packing_paths),
            "record_count": len(rows),
            "ok_count": ok_count,
            "missing_count": missing_count,
            "unrecognized_count": unrecognized_count,
            "issue_count": missing_count + unrecognized_count,
            "logs": logs,
        }

    def inspect_packing_file(self, packing_path: str | os.PathLike[str]) -> list[PackingGoodsDescriptionCheckRow]:
        source_pdf = os.path.basename(str(packing_path))
        try:
            pages = self.packing_parser._extract_packing_pages(str(packing_path))
            records = self.packing_parser.parse_packing_pages(pages)
        except Exception:
            return [
                PackingGoodsDescriptionCheckRow(
                    status=STATUS_UNRECOGNIZED,
                    issue_detail="PDF 解析失败，需人工复核",
                    source_pdf=source_pdf,
                )
            ]

        if not records:
            return [
                PackingGoodsDescriptionCheckRow(
                    status=STATUS_UNRECOGNIZED,
                    issue_detail="未识别到 PO Details 明细",
                    source_pdf=source_pdf,
                    page_number=1 if pages else None,
                )
            ]

        return [
            self._row_from_record(source_pdf, pages, record)
            for record in records
        ]

    def _row_from_record(
        self,
        source_pdf: str,
        pages: list[PackingExtractedPage],
        record: ExtractedRecord,
    ) -> PackingGoodsDescriptionCheckRow:
        goods_description = str(record.goods_description or "").strip()
        is_missing = not goods_description
        return PackingGoodsDescriptionCheckRow(
            status=STATUS_MISSING if is_missing else STATUS_OK,
            issue_detail="Goods Description 为空" if is_missing else "",
            source_pdf=source_pdf,
            invoice_number=record.invoice_number,
            page_number=self._find_page_number(pages, record),
            po_number=record.po_number,
            working_number=record.working_number,
            article_number=record.article_number,
            market_po=record.customer_number,
            quantity=record.quantity,
            cartons=record.cartons,
            hs_code=record.hs_code,
            goods_description=goods_description,
        )

    @staticmethod
    def _find_page_number(pages: list[PackingExtractedPage], record: ExtractedRecord) -> int | None:
        tokens = [
            token.upper()
            for token in [record.po_number, record.working_number, record.article_number]
            if token
        ]
        for index, page in enumerate(pages, start=1):
            page_text = str(page.text or "").upper()
            if tokens and all(token in page_text for token in tokens):
                return index
        for index, page in enumerate(pages, start=1):
            if record.po_number and record.po_number in str(page.text or ""):
                return index
        return None

    def _write_result_workbook(
        self,
        rows: list[PackingGoodsDescriptionCheckRow],
        output_path: Path,
    ) -> None:
        workbook = openpyxl.Workbook()
        try:
            issue_worksheet = workbook.active
            issue_worksheet.title = self.ISSUE_SHEET
            detail_worksheet = workbook.create_sheet(self.DETAIL_SHEET)

            sorted_rows = sorted(rows, key=self._row_sort_key)
            issue_rows = [row for row in sorted_rows if row.status != STATUS_OK]
            thin_border = create_thin_border()
            fills = {
                "header": PatternFill(start_color="FF4472C4", end_color="FF4472C4", fill_type="solid"),
                STATUS_OK: PatternFill(start_color="FFDDFFDD", end_color="FFDDFFDD", fill_type="solid"),
                STATUS_MISSING: PatternFill(start_color="FFFFDDDD", end_color="FFFFDDDD", fill_type="solid"),
                STATUS_UNRECOGNIZED: PatternFill(start_color="FFFFFFCC", end_color="FFFFFFCC", fill_type="solid"),
            }

            self._write_rows_sheet(
                issue_worksheet,
                issue_rows,
                "Packing List Goods Description 缺失货描 PO",
                thin_border,
                fills,
                empty_message="未发现 Goods Description 缺失",
            )
            self._write_rows_sheet(
                detail_worksheet,
                sorted_rows,
                "Packing List Goods Description 全部 PO 明细",
                thin_border,
                fills,
            )
            workbook.save(output_path)
        finally:
            workbook.close()

    def _write_rows_sheet(
        self,
        worksheet: openpyxl.worksheet.worksheet.Worksheet,
        rows: list[PackingGoodsDescriptionCheckRow],
        title: str,
        thin_border: Any,
        fills: dict[str, PatternFill],
        empty_message: str = "",
    ) -> None:

        worksheet.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(self.HEADERS))
        title_cell = worksheet.cell(
            row=1,
            column=1,
            value=f"{title} - {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
        )
        title_cell.font = Font(size=14, bold=True, color="FF1F2937")
        title_cell.alignment = Alignment(horizontal="left", vertical="center")
        worksheet.row_dimensions[1].height = 28

        for column_index, header in enumerate(self.HEADERS, start=1):
            cell = worksheet.cell(row=2, column=column_index, value=header)
            cell.font = Font(bold=True, color="FFFFFFFF", size=11)
            cell.fill = fills["header"]
            cell.border = thin_border
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

        if not rows and empty_message:
            worksheet.merge_cells(start_row=3, start_column=1, end_row=3, end_column=len(self.HEADERS))
            empty_cell = worksheet.cell(row=3, column=1, value=empty_message)
            empty_cell.font = Font(bold=True, color="FF166534")
            empty_cell.alignment = Alignment(horizontal="center", vertical="center")
            worksheet.row_dimensions[3].height = 24

        for row_index, row in enumerate(rows, start=3):
            values = [
                row.status,
                row.source_pdf,
                row.invoice_number,
                row.page_number,
                row.po_number,
                row.working_number,
                row.article_number,
                row.market_po,
                row.quantity,
                row.cartons,
                row.hs_code,
                row.goods_description,
                row.issue_detail,
            ]
            row_fill = fills.get(row.status)
            for column_index, value in enumerate(values, start=1):
                cell = worksheet.cell(row=row_index, column=column_index, value=value)
                cell.border = thin_border
                cell.alignment = Alignment(
                    horizontal="left" if column_index in {2, 12, 13} else "center",
                    vertical="center",
                    wrap_text=column_index in {2, 12, 13},
                )
                if row.status != STATUS_OK and row_fill:
                    cell.fill = row_fill
                elif column_index == 1 and row_fill:
                    cell.fill = row_fill
                if column_index == 1:
                    cell.font = Font(bold=True)

        self._adjust_column_widths(worksheet)
        worksheet.auto_filter.ref = f"A2:{openpyxl.utils.get_column_letter(len(self.HEADERS))}{max(2, worksheet.max_row)}"
        worksheet.freeze_panes = "A3"

    @staticmethod
    def _row_sort_key(row: PackingGoodsDescriptionCheckRow) -> tuple[str, int, str]:
        page_number = row.page_number if row.page_number is not None else 10**9
        return (row.source_pdf.lower(), page_number, row.po_number)

    def _adjust_column_widths(self, worksheet: openpyxl.worksheet.worksheet.Worksheet) -> None:
        widths = {
            1: 12,
            2: 34,
            3: 18,
            4: 10,
            5: 10,
            6: 16,
            7: 18,
            8: 16,
            9: 16,
            10: 12,
            11: 12,
            12: 72,
            13: 28,
        }
        for column_index, width in widths.items():
            worksheet.column_dimensions[openpyxl.utils.get_column_letter(column_index)].width = width
