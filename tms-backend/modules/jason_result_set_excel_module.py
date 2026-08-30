from __future__ import annotations

import re
from copy import copy
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Iterable
import openpyxl
from openpyxl.styles import Font, PatternFill

from utils.excel_legacy_conversion import ensure_openpyxl_workbook_path
from utils.excel_header_detection import locate_openpyxl_header, normalize_whitespace_header
from utils.file_utils import (
    build_generated_output_filename,
    write_generated_output_atomically,
)


@dataclass(frozen=True)
class ResultSetRow:
    working_number: str
    article_number: str
    po_number: str
    market_po_number: str
    gps_customer_number: str
    assigned_factory: str
    podd: datetime | None
    price_per_unit: float
    total_adjustments: float
    ordered_quantity: float
    shipped_quantity: float
    shipped_status: str
    order_type: str
    pack: Any = None
    season: Any = None
    description: Any = None
    tms_merchandiser: Any = None
    factory_merchandiser: Any = None


@dataclass
class ResultSetGroup:
    working_number: str
    article_number: str
    po_number: str
    market_po_number: str
    gps_customer_number: str
    assigned_factory: str
    podd: datetime | None
    price_per_unit: float
    total_adjustments: float
    pack: Any = None
    season: Any = None
    description: Any = None
    tms_merchandiser: Any = None
    factory_merchandiser: Any = None
    order_type_name: str = ""
    ordered_quantity: float = 0
    shipped_quantity: float = 0
    statuses: set[str] | None = None

    def __post_init__(self) -> None:
        if self.statuses is None:
            self.statuses = set()


@dataclass(frozen=True)
class TemplateLookupRow:
    bulk_handover_date: Any


@dataclass(frozen=True)
class TargetRow:
    pack: Any
    season: Any
    working_number: str
    article_number: str
    description: Any
    po_number: str
    market_po_number: str
    gps_customer_number: str
    customer_warehouse: str
    bulk_handover_date: Any
    podd: datetime | None
    ordered_quantity: float
    tms_price: float
    total_adjustments: float
    factory_code: str
    factory_name: str
    tms_merchandiser: Any
    factory_merchandiser: Any
    order_type_name: str


@dataclass(frozen=True)
class DateFilter:
    mode: str
    start: date | None
    end: date | None
    target_month: str | None
    label: str


class JasonResultSetExcelModule:
    """Generate Jason target Excel rows from an adidas Result Set export."""

    REQUIRED_COLUMNS = [
        "Working Number",
        "Article Number",
        "PO Number",
        "Market PO Number",
        "Gps Customer Number",
        "Assigned Factory",
        "PODD",
        "Price Per Unit",
        "Total Adjustments",
        "Ordered Quantity",
        "Shipped Qty",
        "Shipped Status",
        "Order Type",
    ]
    HEADER_SCAN_ROWS = 80
    BULK_ORDER_TYPES = frozenset({"ZGPS", "ZREG"})
    SAMPLE_ORDER_TYPES = frozenset({"ZSAM", "ZSAN", "ZSAP", "ZSAS"})
    BULK_GPS_CUSTOMER_NUMBERS = frozenset({"825066", "825057", "825254", "825054", "825056", "825065"})
    SAMPLE_GPS_CUSTOMER_NUMBERS = frozenset({"825059"})
    GPS_CUSTOMER_NUMBERS_BY_ORDER_TYPE = {
        "ZGPS": BULK_GPS_CUSTOMER_NUMBERS,
        "ZREG": BULK_GPS_CUSTOMER_NUMBERS,
        "ZSAM": SAMPLE_GPS_CUSTOMER_NUMBERS,
        "ZSAN": SAMPLE_GPS_CUSTOMER_NUMBERS,
        "ZSAP": SAMPLE_GPS_CUSTOMER_NUMBERS,
        "ZSAS": SAMPLE_GPS_CUSTOMER_NUMBERS,
    }
    ORDER_TYPE_CODES_BY_FILTER = {
        "bulk": BULK_ORDER_TYPES,
        "sample": SAMPLE_ORDER_TYPES,
        "bulk_sample": BULK_ORDER_TYPES | SAMPLE_ORDER_TYPES,
    }
    ORDER_TYPE_LABEL_BY_FILTER = {
        "bulk": "BULK",
        "sample": "SAMPLE",
        "bulk_sample": "BULK, SAMPLE",
    }
    ORDER_TYPE_NAME_BY_CODE = {
        **{order_type: "BULK" for order_type in BULK_ORDER_TYPES},
        **{order_type: "SAMPLE" for order_type in SAMPLE_ORDER_TYPES},
    }
    OUTPUT_FONT_COLOR = "FF000000"
    FACTORY_DISPLAY_NAME_BY_CODE = {
        "1L8006": "SLT",
        "1L8012": "VENT",
    }
    ALLOWED_ORDER_TYPES = BULK_ORDER_TYPES
    TARGET_HEADER_MERGES = (
        "A1:A2",
        "B1:B2",
        "C1:C2",
        "D1:D2",
        "E1:E2",
        "F1:F2",
        "G1:G2",
        "H1:H2",
        "I1:I2",
        "J1:J2",
        "K1:K2",
        "L1:N1",
        "O1:R1",
        "S1:T1",
        "U1:U2",
        "V1:V2",
        "W1:W2",
    )
    TARGET_PRICE_FILL_COLUMNS = frozenset(range(12, 19))
    TARGET_SHEET_ORDER = ("目标表", "Sheet1", "Sheet2", "Sheet3")
    SHEET1_HEADERS = (
        "Working Number",
        "Article Number",
        "PO Number",
        "Market PO Number",
        "Gps Customer Number",
        "Assigned Factory",
        "PODD",
        "Price Per Unit",
        "Total Adjustments",
        "Sum of Ordered Quantity",
        "Desc.",
    )
    SHEET1_COLUMN_WIDTHS = {
        "A": 14,
        "B": 14,
        "C": 14,
        "D": 16,
        "E": 14,
        "F": 12,
        "G": 12,
        "H": 12,
        "I": 14,
        "J": 16,
        "K": 10,
    }

    def __init__(self, template_path: str | Path | None = None) -> None:
        self.template_path = Path(template_path) if template_path is not None else self._default_template_path()

    def process_result_set(
        self,
        *,
        result_set_path: str | Path,
        output_dir: str | Path,
        target_month: str | None = None,
        date_from: str | date | None = None,
        date_to: str | date | None = None,
        order_type_filter: str = "bulk",
        request_id: str = "",
    ) -> dict[str, Any]:
        resolved_date_filter = self._resolve_date_filter(
            target_month=target_month,
            date_from=date_from,
            date_to=date_to,
        )
        normalized_order_type_filter = self._normalize_order_type_filter(order_type_filter)
        allowed_order_types = self.ORDER_TYPE_CODES_BY_FILTER[normalized_order_type_filter]
        order_type_label = self.ORDER_TYPE_LABEL_BY_FILTER[normalized_order_type_filter]
        template_context = self._load_template_context()
        conversion_warnings: list[str] = []
        rows = self._read_result_set_rows(result_set_path, warnings=conversion_warnings)
        target_rows, warnings, counts = self._build_target_rows(
            rows,
            date_filter=resolved_date_filter,
            allowed_order_types=allowed_order_types,
            template_context=template_context,
        )
        warnings = [*conversion_warnings, *warnings]

        output_path = Path(output_dir) / build_generated_output_filename(
            "jason_result_set_excel",
            request_id,
        )
        write_generated_output_atomically(
            str(output_path),
            lambda temporary_path: self._write_output_workbook(
                template_context["workbook"],
                target_rows,
                Path(temporary_path),
                order_type_label=order_type_label,
            ),
        )

        return {
            "success": True,
            "message": f"Jason Result Set Excel 生成完成，共写入 {len(target_rows)} 行",
            "output_path": str(output_path),
            "target_month": resolved_date_filter.target_month,
            "date_filter_mode": resolved_date_filter.mode,
            "date_from": resolved_date_filter.start.isoformat() if resolved_date_filter.start else None,
            "date_to": resolved_date_filter.end.isoformat() if resolved_date_filter.end else None,
            "date_filter_label": resolved_date_filter.label,
            "order_type_filter": normalized_order_type_filter,
            "order_type_label": order_type_label,
            "written_row_count": len(target_rows),
            "not_shipped_row_count": counts["not_shipped"],
            "partial_row_count": counts["partial"],
            "unknown_lookup_count": counts["unknown_lookup"],
            "warnings": warnings,
        }

    @classmethod
    def _default_template_path(cls) -> Path:
        return Path(__file__).resolve().parent.parent / "templates" / "jason_result_set_excel_template.xlsx"

    def _load_template_context(self) -> dict[str, Any]:
        if not self.template_path.exists():
            raise ValueError("Jason Result Set Excel 模板不存在")

        # 模板里的目标表、lookup sheet 和公式样式都是业务交付格式的一部分，
        # 这里只读取并复用模板结构，避免生成结果时破坏旧下载文件的列位和公式。
        workbook = openpyxl.load_workbook(self.template_path, data_only=False, keep_links=False)
        if "目标表" not in workbook.sheetnames:
            workbook.close()
            raise ValueError("Jason Result Set Excel 模板缺少目标表")

        target_sheet = workbook["目标表"]
        warehouse_lookup = self._read_two_column_lookup(workbook, "Sheet2")
        self._sync_factory_display_names(workbook)
        factory_lookup = self._read_two_column_lookup(workbook, "Sheet3")
        row_lookup, article_lookup = self._read_target_lookup(target_sheet)
        style_templates = [
            self._capture_cell_style(target_sheet.cell(row=3, column=column_index))
            for column_index in range(1, 24)
        ]

        return {
            "workbook": workbook,
            "target_sheet": target_sheet,
            "warehouse_lookup": warehouse_lookup,
            "factory_lookup": factory_lookup,
            "row_lookup": row_lookup,
            "article_lookup": article_lookup,
            "style_templates": style_templates,
        }

    def _read_two_column_lookup(
        self,
        workbook: openpyxl.Workbook,
        sheet_name: str,
    ) -> dict[str, str]:
        if sheet_name not in workbook.sheetnames:
            return {}

        sheet = workbook[sheet_name]
        lookup: dict[str, str] = {}
        for row in sheet.iter_rows(min_row=2, values_only=True):
            key = self._normalize_identifier(row[0] if len(row) > 0 else None)
            value = self._normalize_text(row[1] if len(row) > 1 else None)
            if key:
                lookup[key] = value
        return lookup

    def _sync_factory_display_names(self, workbook: openpyxl.Workbook) -> None:
        if "Sheet3" not in workbook.sheetnames:
            return

        sheet = workbook["Sheet3"]
        known_codes: set[str] = set()
        for row_index in range(2, sheet.max_row + 1):
            factory_code = self._normalize_identifier(sheet.cell(row=row_index, column=1).value)
            if not factory_code:
                continue
            known_codes.add(factory_code)
            display_name = self.FACTORY_DISPLAY_NAME_BY_CODE.get(factory_code)
            if display_name:
                sheet.cell(row=row_index, column=2).value = display_name

        for factory_code, display_name in self.FACTORY_DISPLAY_NAME_BY_CODE.items():
            if factory_code not in known_codes:
                sheet.append([factory_code, display_name])

    def _read_target_lookup(
        self,
        target_sheet: openpyxl.worksheet.worksheet.Worksheet,
    ) -> tuple[dict[tuple[str, str], TemplateLookupRow], dict[str, TemplateLookupRow]]:
        row_lookup: dict[tuple[str, str], TemplateLookupRow] = {}
        article_lookup: dict[str, TemplateLookupRow] = {}

        for row_index in range(3, target_sheet.max_row + 1):
            working_number = self._normalize_identifier(target_sheet.cell(row=row_index, column=3).value)
            article_number = self._normalize_identifier(target_sheet.cell(row=row_index, column=4).value)
            po_number = self._normalize_identifier(target_sheet.cell(row=row_index, column=6).value)
            if not working_number and not article_number and not po_number:
                continue
            if not working_number or not article_number:
                continue
            # 目标模板尾行可能是公式汇总行；它不是历史订单 lookup，不能参与 Bulk 日期回填。
            if str(po_number).startswith("="):
                continue

            lookup_row = TemplateLookupRow(
                bulk_handover_date=target_sheet.cell(row=row_index, column=10).value,
            )
            row_lookup[(working_number, article_number)] = lookup_row
            article_lookup.setdefault(article_number, lookup_row)

        return row_lookup, article_lookup

    def _read_result_set_rows(
        self,
        result_set_path: str | Path,
        *,
        warnings: list[str] | None = None,
    ) -> list[ResultSetRow]:
        prepared_result_set_path = ensure_openpyxl_workbook_path(
            result_set_path,
            Path(result_set_path).parent,
            role_label="Result Set",
            warnings=warnings,
        )
        workbook = openpyxl.load_workbook(
            prepared_result_set_path,
            data_only=True,
            read_only=True,
            keep_links=False,
        )
        try:
            # Result Set 导出可能包含说明行或隐藏 sheet，先扫描真实表头再读取，
            # 这样新旧导出模板只要列名不变就能继续兼容。
            header_result = locate_openpyxl_header(
                workbook,
                self.REQUIRED_COLUMNS,
                file_label=Path(result_set_path).name,
                role_label="Result Set",
                preferred_sheet_names=["Result Set"],
                max_scan_rows=self.HEADER_SCAN_ROWS,
            )
            sheet = workbook[header_result.sheet_name]
            # 部分 adidas 导出文件会把 worksheet dimension 写成 A1，需重置后才能流式读到真实列和行。
            if hasattr(sheet, "reset_dimensions"):
                sheet.reset_dimensions()
            header_values = next(
                sheet.iter_rows(
                    min_row=header_result.header_row,
                    max_row=header_result.header_row,
                    values_only=True,
                ),
                None,
            )
            if not header_values:
                raise ValueError(f"{Path(result_set_path).name} / {sheet.title} Result Set 表头为空")
            headers = {
                self._normalize_header(value): index
                for index, value in enumerate(header_values)
                if self._normalize_header(value)
            }
            missing_columns = [
                column_name
                for column_name in self.REQUIRED_COLUMNS
                if self._normalize_header(column_name) not in headers
            ]
            if missing_columns:
                raise ValueError(
                    f"{Path(result_set_path).name} / {sheet.title} Result Set 缺少必需列："
                    + ", ".join(missing_columns)
                )

            rows: list[ResultSetRow] = []
            for values in sheet.iter_rows(min_row=header_result.header_row + 1, values_only=True):
                if not any(value not in (None, "") for value in values):
                    continue
                rows.append(self._parse_result_set_row(values, headers))
            return rows
        finally:
            workbook.close()

    def _parse_result_set_row(
        self,
        values: tuple[Any, ...],
        headers: dict[str, int],
    ) -> ResultSetRow:
        def read(column_name: str) -> Any:
            index = headers[self._normalize_header(column_name)]
            return values[index] if index < len(values) else None

        def read_optional(column_name: str) -> Any:
            index = headers.get(self._normalize_header(column_name))
            return values[index] if index is not None and index < len(values) else None

        return ResultSetRow(
            working_number=self._normalize_identifier(read("Working Number")),
            article_number=self._normalize_identifier(read("Article Number")),
            po_number=self._normalize_identifier(read("PO Number")),
            market_po_number=self._normalize_identifier(read("Market PO Number")),
            gps_customer_number=self._normalize_identifier(read("Gps Customer Number")),
            assigned_factory=self._normalize_identifier(read("Assigned Factory")),
            podd=self._coerce_datetime(read("PODD")),
            price_per_unit=self._coerce_float(read("Price Per Unit")),
            total_adjustments=self._coerce_float(read("Total Adjustments")),
            ordered_quantity=self._coerce_float(read("Ordered Quantity")),
            shipped_quantity=self._coerce_float(read("Shipped Qty")),
            shipped_status=self._normalize_text(read("Shipped Status")),
            order_type=self._normalize_identifier(read("Order Type")),
            pack=self._normalize_optional_output_value(read_optional("Pack")),
            season=self._normalize_optional_output_value(read_optional("Season")),
            description=self._normalize_optional_output_value(read_optional("Description")),
            tms_merchandiser=self._normalize_optional_output_value(read_optional("TMS Merchandiser")),
            factory_merchandiser=self._normalize_optional_output_value(read_optional("Factory Merchandiser")),
        )

    def _build_target_rows(
        self,
        rows: Iterable[ResultSetRow],
        *,
        date_filter: DateFilter,
        allowed_order_types: frozenset[str],
        template_context: dict[str, Any],
    ) -> tuple[list[TargetRow], list[str], dict[str, int]]:
        warehouse_lookup: dict[str, str] = template_context["warehouse_lookup"]
        factory_lookup: dict[str, str] = template_context["factory_lookup"]
        row_lookup: dict[tuple[str, str], TemplateLookupRow] = template_context["row_lookup"]
        article_lookup: dict[str, TemplateLookupRow] = template_context["article_lookup"]
        groups: dict[tuple[Any, ...], ResultSetGroup] = {}

        for row in rows:
            if row.order_type not in allowed_order_types:
                continue
            allowed_gps_customer_numbers = self.GPS_CUSTOMER_NUMBERS_BY_ORDER_TYPE.get(row.order_type)
            # Bulk 继续沿用历史 GPS 白名单；Sample 规则独立，避免 bulk_sample 混合模式误筛有效样品单。
            if (
                allowed_gps_customer_numbers is not None
                and row.gps_customer_number not in allowed_gps_customer_numbers
            ):
                continue
            if row.shipped_status == "Fully Shipped":
                continue

            order_type_name = self.ORDER_TYPE_NAME_BY_CODE.get(row.order_type, "")
            group_key = (
                row.working_number,
                row.article_number,
                row.po_number,
                row.market_po_number,
                row.gps_customer_number,
                row.assigned_factory,
                row.podd,
                row.price_per_unit,
                order_type_name,
            )
            group = groups.get(group_key)
            if group is None:
                group = ResultSetGroup(
                    working_number=row.working_number,
                    article_number=row.article_number,
                    po_number=row.po_number,
                    market_po_number=row.market_po_number,
                    gps_customer_number=row.gps_customer_number,
                    assigned_factory=row.assigned_factory,
                    podd=row.podd,
                    price_per_unit=row.price_per_unit,
                    total_adjustments=0.0,
                    pack=row.pack,
                    season=row.season,
                    description=row.description,
                    tms_merchandiser=row.tms_merchandiser,
                    factory_merchandiser=row.factory_merchandiser,
                    order_type_name=order_type_name,
                )
                groups[group_key] = group

            group.ordered_quantity += row.ordered_quantity
            group.shipped_quantity += row.shipped_quantity
            group.total_adjustments += self._output_adjustment_for_row(row)
            group.statuses.add(row.shipped_status)
            self._fill_group_optional_fields(group, row)

        warnings: list[str] = []
        target_rows: list[TargetRow] = []
        counts = {"not_shipped": 0, "partial": 0, "unknown_lookup": 0}

        for group in sorted(groups.values(), key=self._group_sort_key):
            is_partial = "Partially Shipped" in group.statuses
            quantity = group.ordered_quantity - group.shipped_quantity if is_partial else group.ordered_quantity
            if quantity <= 0:
                continue

            lookup = row_lookup.get((group.working_number, group.article_number)) or article_lookup.get(group.article_number)
            output_podd_date = self._resolve_output_podd_date(group)
            if not self._is_in_date_filter(output_podd_date, date_filter):
                continue
            if lookup is None:
                counts["unknown_lookup"] += 1
                warnings.append(
                    f"未找到模板 lookup：Working Number={group.working_number}, Article={group.article_number}"
                )

            adjustment = round(group.total_adjustments, 2)
            target_rows.append(
                TargetRow(
                    pack=group.pack,
                    season=group.season,
                    working_number=group.working_number,
                    article_number=group.article_number,
                    description=group.description,
                    po_number=group.po_number,
                    market_po_number=group.market_po_number,
                    gps_customer_number=group.gps_customer_number,
                    customer_warehouse=warehouse_lookup.get(group.gps_customer_number, ""),
                    bulk_handover_date=output_podd_date,
                    podd=group.podd,
                    ordered_quantity=self._format_quantity(quantity),
                    tms_price=group.price_per_unit,
                    total_adjustments=adjustment,
                    factory_code=group.assigned_factory,
                    factory_name=self._resolve_factory_display_name(group.assigned_factory, factory_lookup),
                    tms_merchandiser=group.tms_merchandiser,
                    factory_merchandiser=group.factory_merchandiser,
                    order_type_name=group.order_type_name,
                )
            )
            counts["partial" if is_partial else "not_shipped"] += 1

        return target_rows, warnings, counts

    @staticmethod
    def _resolve_output_podd_date(group: ResultSetGroup) -> Any:
        # 业务手动透视表按本次 Result Set 的 PODD 选单，Bulk/Sample 输出也保持同一日期口径。
        return group.podd

    def _resolve_factory_display_name(self, factory_code: str, factory_lookup: dict[str, str]) -> str:
        return self.FACTORY_DISPLAY_NAME_BY_CODE.get(factory_code) or factory_lookup.get(factory_code, "")

    def _write_output_workbook(
        self,
        workbook: openpyxl.Workbook,
        target_rows: list[TargetRow],
        output_path: Path,
        *,
        order_type_label: str,
    ) -> None:
        self._write_sheet1_summary(workbook, target_rows, order_type_label=order_type_label)
        target_sheet = workbook["目标表"]
        style_templates = [
            self._capture_cell_style(target_sheet.cell(row=3, column=column_index))
            for column_index in range(1, 24)
        ]

        if target_sheet.max_row >= 3:
            target_sheet.delete_rows(3, target_sheet.max_row - 2)
        self._ensure_target_header_merges(target_sheet)
        target_sheet.cell(row=1, column=10).value = "PODD"
        self._sync_factory_subheader_fill(target_sheet)

        for row_offset, target_row in enumerate(target_rows, start=3):
            self._apply_row_style(target_sheet, row_offset, style_templates)
            self._clear_non_price_data_row_fill(target_sheet, row_offset)
            self._apply_row_font_color(target_sheet, row_offset, 1, 23)
            values = [
                target_row.pack,
                target_row.season,
                target_row.working_number,
                target_row.article_number,
                target_row.description,
                target_row.po_number,
                target_row.market_po_number,
                target_row.gps_customer_number,
                target_row.customer_warehouse,
                target_row.bulk_handover_date,
                target_row.ordered_quantity,
                None,
                f"=ROUND(0.13*L{row_offset}*K{row_offset},2)",
                f"=ROUND(L{row_offset}*K{row_offset}+M{row_offset},2)",
                target_row.tms_price,
                f"=ROUND(0.13*(K{row_offset}*O{row_offset}+Q{row_offset}),2)",
                target_row.total_adjustments,
                f"=ROUND(O{row_offset}*K{row_offset}+P{row_offset}+Q{row_offset},2)",
                target_row.factory_code,
                target_row.factory_name,
                None,
                target_row.tms_merchandiser,
                target_row.factory_merchandiser,
            ]
            for column_index, value in enumerate(values, start=1):
                target_sheet.cell(row=row_offset, column=column_index).value = value

        total_row = 3 + len(target_rows)
        self._apply_row_style(target_sheet, total_row, style_templates)
        self._clear_row_fill(target_sheet, total_row)
        self._apply_row_font_color(target_sheet, total_row, 1, 23)
        last_data_row = total_row - 1
        if target_rows:
            target_sheet.cell(row=total_row, column=6).value = f"=COUNTA(F3:F{last_data_row})"
            target_sheet.cell(row=total_row, column=11).value = f"=SUM(K3:K{last_data_row})"
            target_sheet.cell(row=total_row, column=13).value = f"=SUM(M3:M{last_data_row})"
            target_sheet.cell(row=total_row, column=14).value = f"=SUM(N3:N{last_data_row})"
            target_sheet.cell(row=total_row, column=16).value = f"=SUM(P3:P{last_data_row})"
            target_sheet.cell(row=total_row, column=17).value = f"=SUM(Q3:Q{last_data_row})"
            target_sheet.cell(row=total_row, column=18).value = f"=SUM(R3:R{last_data_row})"

        output_path.parent.mkdir(parents=True, exist_ok=True)
        self._ensure_workbook_sheet_order(workbook)
        try:
            workbook.save(output_path)
        finally:
            workbook.close()

    def _write_sheet1_summary(
        self,
        workbook: openpyxl.Workbook,
        target_rows: list[TargetRow],
        *,
        order_type_label: str,
    ) -> None:
        if "Sheet1" in workbook.sheetnames:
            del workbook["Sheet1"]
        sheet = workbook.create_sheet("Sheet1", 0)
        self._apply_sheet1_column_widths(sheet)

        sheet.cell(row=1, column=1).value = "Order Type"
        sheet.cell(row=1, column=2).value = order_type_label
        self._apply_row_font_color(sheet, 1, 1, 2)
        for column_index, header in enumerate(self.SHEET1_HEADERS, start=1):
            cell = sheet.cell(row=3, column=column_index)
            cell.value = header
            cell.font = Font(bold=True, color=self.OUTPUT_FONT_COLOR)

        for row_index, target_row in enumerate(target_rows, start=4):
            values = [
                target_row.working_number,
                target_row.article_number,
                target_row.po_number,
                target_row.market_po_number,
                target_row.gps_customer_number,
                target_row.factory_code,
                target_row.bulk_handover_date,
                target_row.tms_price,
                target_row.total_adjustments,
                target_row.ordered_quantity,
                target_row.order_type_name,
            ]
            for column_index, value in enumerate(values, start=1):
                cell = sheet.cell(row=row_index, column=column_index)
                cell.value = value
                self._apply_cell_font_color(cell)

        last_detail_row = 3 + len(target_rows)
        total_row = last_detail_row + 1
        sheet.cell(row=total_row, column=1).value = "Grand Total"
        sheet.cell(row=total_row, column=1).font = Font(bold=True, color=self.OUTPUT_FONT_COLOR)
        sheet.cell(row=total_row, column=10).value = sum(row.ordered_quantity or 0 for row in target_rows)
        sheet.cell(row=total_row, column=10).font = Font(bold=True, color=self.OUTPUT_FONT_COLOR)

        sheet.auto_filter.ref = f"A3:K{last_detail_row}"
        for row_index in range(4, total_row):
            sheet.cell(row=row_index, column=7).number_format = "yyyy-mm-dd"
            sheet.cell(row=row_index, column=8).number_format = "#,##0.00"
            sheet.cell(row=row_index, column=9).number_format = "#,##0.00"
            sheet.cell(row=row_index, column=10).number_format = "#,##0"
        sheet.cell(row=total_row, column=10).number_format = "#,##0"

    def _apply_sheet1_column_widths(self, sheet: openpyxl.worksheet.worksheet.Worksheet) -> None:
        for column_letter, width in self.SHEET1_COLUMN_WIDTHS.items():
            sheet.column_dimensions[column_letter].width = width

    def _apply_row_font_color(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        row_index: int,
        start_column: int,
        end_column: int,
    ) -> None:
        for column_index in range(start_column, end_column + 1):
            self._apply_cell_font_color(sheet.cell(row=row_index, column=column_index))

    def _apply_cell_font_color(self, cell: openpyxl.cell.cell.Cell) -> None:
        font = copy(cell.font)
        font.color = self.OUTPUT_FONT_COLOR
        cell.font = font

    def _ensure_target_header_merges(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
    ) -> None:
        for merged_range in list(sheet.merged_cells.ranges):
            if (
                merged_range.min_row <= 2
                and merged_range.max_row >= 1
                and merged_range.min_col <= 23
                and merged_range.max_col >= 1
            ):
                sheet.unmerge_cells(str(merged_range))

        for range_ref in self.TARGET_HEADER_MERGES:
            sheet.merge_cells(range_ref)

        sheet.auto_filter.ref = None

    @staticmethod
    def _sync_factory_subheader_fill(
        sheet: openpyxl.worksheet.worksheet.Worksheet,
    ) -> None:
        factory_header_fill = copy(sheet["S1"].fill)
        sheet["S2"].fill = copy(factory_header_fill)
        sheet["T2"].fill = copy(factory_header_fill)

    def _ensure_workbook_sheet_order(self, workbook: openpyxl.Workbook) -> None:
        ordered_sheet_index = 0
        for sheet_name in self.TARGET_SHEET_ORDER:
            if sheet_name not in workbook.sheetnames:
                continue
            current_index = workbook.sheetnames.index(sheet_name)
            workbook.move_sheet(workbook[sheet_name], offset=ordered_sheet_index - current_index)
            ordered_sheet_index += 1

    def _capture_cell_style(self, cell: openpyxl.cell.cell.Cell) -> dict[str, Any]:
        return {
            "style": copy(cell._style),
            "number_format": cell.number_format,
            "font": copy(cell.font),
            "fill": copy(cell.fill),
            "border": copy(cell.border),
            "alignment": copy(cell.alignment),
            "protection": copy(cell.protection),
        }

    def _apply_row_style(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        row_index: int,
        style_templates: list[dict[str, Any]],
    ) -> None:
        for column_index, style in enumerate(style_templates, start=1):
            cell = sheet.cell(row=row_index, column=column_index)
            cell._style = copy(style["style"])
            cell.number_format = style["number_format"]
            cell.font = copy(style["font"])
            cell.fill = copy(style["fill"])
            cell.border = copy(style["border"])
            cell.alignment = copy(style["alignment"])
            cell.protection = copy(style["protection"])

    @staticmethod
    def _clear_row_fill(sheet: openpyxl.worksheet.worksheet.Worksheet, row_index: int) -> None:
        for column_index in range(1, 24):
            sheet.cell(row=row_index, column=column_index).fill = PatternFill()

    def _clear_non_price_data_row_fill(
        self,
        sheet: openpyxl.worksheet.worksheet.Worksheet,
        row_index: int,
    ) -> None:
        for column_index in range(1, 24):
            if column_index not in self.TARGET_PRICE_FILL_COLUMNS:
                sheet.cell(row=row_index, column=column_index).fill = PatternFill()

    @staticmethod
    def _fill_group_optional_fields(group: ResultSetGroup, row: ResultSetRow) -> None:
        if group.pack is None and row.pack is not None:
            group.pack = row.pack
        if group.season is None and row.season is not None:
            group.season = row.season
        if group.description is None and row.description is not None:
            group.description = row.description
        if group.tms_merchandiser is None and row.tms_merchandiser is not None:
            group.tms_merchandiser = row.tms_merchandiser
        if group.factory_merchandiser is None and row.factory_merchandiser is not None:
            group.factory_merchandiser = row.factory_merchandiser

    @staticmethod
    def _output_adjustment_for_row(row: ResultSetRow) -> float:
        if row.shipped_status == "Partially Shipped" and row.ordered_quantity:
            return round(row.total_adjustments * row.shipped_quantity / row.ordered_quantity, 2)
        return row.total_adjustments

    def _group_sort_key(self, group: ResultSetGroup) -> tuple[str, str, str, str, str]:
        return (
            group.working_number,
            group.po_number,
            group.article_number,
            group.market_po_number,
            group.gps_customer_number,
        )

    @staticmethod
    def _parse_target_month(target_month: str) -> tuple[int, int]:
        if not re.fullmatch(r"\d{4}-\d{2}", str(target_month or "")):
            raise ValueError("target_month 必须是 YYYY-MM")
        year_text, month_text = target_month.split("-", 1)
        year = int(year_text)
        month = int(month_text)
        if month < 1 or month > 12:
            raise ValueError("target_month 月份无效")
        return year, month

    @classmethod
    def _resolve_date_filter(
        cls,
        *,
        target_month: str | None,
        date_from: str | date | None,
        date_to: str | date | None,
    ) -> DateFilter:
        if date_from is None and date_to is None:
            if target_month is None:
                return DateFilter(
                    mode="none",
                    start=None,
                    end=None,
                    target_month=None,
                    label="全部日期",
                )

            year, month = cls._parse_target_month(target_month)
            start, end = cls._month_bounds(year, month)
            normalized_month = f"{year:04d}-{month:02d}"
            return DateFilter(
                mode="range",
                start=start,
                end=end,
                target_month=normalized_month,
                label=f"{start.isoformat()} TO {end.isoformat()}",
            )

        if date_from is None or date_to is None:
            raise ValueError("date_from 和 date_to 必须同时填写")

        start = cls._parse_date_value(date_from, "date_from")
        end = cls._parse_date_value(date_to, "date_to")
        if start > end:
            raise ValueError("date_from 不能晚于 date_to")
        return DateFilter(
            mode="range",
            start=start,
            end=end,
            target_month=None,
            label=f"{start.isoformat()} TO {end.isoformat()}",
        )

    @staticmethod
    def _month_bounds(year: int, month: int) -> tuple[date, date]:
        start = date(year, month, 1)
        next_month = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
        return start, next_month - timedelta(days=1)

    @staticmethod
    def _parse_date_value(value: str | date, field_name: str) -> date:
        if isinstance(value, datetime):
            return value.date()
        if isinstance(value, date):
            return value

        normalized = str(value or "").strip()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", normalized):
            raise ValueError(f"{field_name} 必须是 YYYY-MM-DD")
        try:
            return date.fromisoformat(normalized)
        except ValueError as exc:
            raise ValueError(f"{field_name} 日期无效") from exc

    @classmethod
    def _is_in_date_filter(cls, value: Any, date_filter: DateFilter) -> bool:
        if date_filter.start is None and date_filter.end is None:
            return True
        if value is None or date_filter.start is None or date_filter.end is None:
            return False
        value_date = cls._coerce_date(value)
        if value_date is None:
            return False
        return date_filter.start <= value_date <= date_filter.end

    @staticmethod
    def _coerce_date(value: Any) -> date | None:
        if isinstance(value, datetime):
            return value.date()
        if isinstance(value, date):
            return value
        normalized = str(value or "").strip()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", normalized):
            return None
        try:
            return date.fromisoformat(normalized)
        except ValueError:
            return None

    @classmethod
    def _normalize_order_type_filter(cls, value: str | None) -> str:
        normalized = str(value or "bulk").strip().lower().replace("-", "_")
        if normalized in {"all", "sample_bulk"}:
            normalized = "bulk_sample"
        if normalized not in cls.ORDER_TYPE_CODES_BY_FILTER:
            raise ValueError("order_type_filter 必须是 bulk、sample 或 bulk_sample")
        return normalized

    @staticmethod
    def _coerce_datetime(value: Any) -> datetime | None:
        if isinstance(value, datetime):
            return value
        return None

    @staticmethod
    def _coerce_float(value: Any) -> float:
        # Excel 数字列可能被导出为带逗号的文本；金额和数量统一在这里兜底转换，
        # 避免单个异常单元格阻断整份 Result Set。
        if value in (None, ""):
            return 0.0
        try:
            return float(str(value).replace(",", ""))
        except (TypeError, ValueError):
            return 0.0

    @staticmethod
    def _format_quantity(value: float) -> int | float:
        return int(value) if float(value).is_integer() else value

    @staticmethod
    def _normalize_header(value: Any) -> str:
        return normalize_whitespace_header(value)

    @staticmethod
    def _normalize_text(value: Any) -> str:
        if value is None:
            return ""
        text = str(value).strip()
        return "" if text.lower() in {"none", "nan"} else text

    @classmethod
    def _normalize_optional_output_value(cls, value: Any) -> Any:
        if value is None:
            return None
        if isinstance(value, str):
            text = cls._normalize_text(value)
            return text or None
        return value

    @classmethod
    def _normalize_identifier(cls, value: Any) -> str:
        text = cls._normalize_text(value)
        if text.endswith(".0") and text[:-2].isdigit():
            return text[:-2]
        return text
