# -*- coding: utf-8 -*-
"""
TMS 财务 - 内销对账表数据提取模块。
"""

from __future__ import annotations

import os
import re
from copy import copy
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Dict, Iterable, List, Optional, Tuple
import openpyxl
from openpyxl.utils.cell import column_index_from_string
from openpyxl.worksheet.worksheet import Worksheet

from utils.excel_legacy_conversion import ensure_openpyxl_workbook_path
from utils.file_utils import (
    build_generated_output_filename,
    write_generated_output_atomically,
)


BusinessKey = Tuple[str, str, str, str]
RowFingerprint = Tuple[str, ...]


@dataclass(frozen=True)
class SourceColumns:
    style: int
    article: int
    description: int
    order: int
    customer_order: int
    customer_no: int
    warehouse: int
    delivery_date: int
    quantity: int
    purchase_amount: int
    tms_unit_price: int
    promo_fee: int
    sales_amount: int
    vendor_code: int
    vendor_name: int
    mr: int
    commercial_invoice: Optional[int]


@dataclass
class ExtractedRow:
    source_file: str
    source_sheet: str
    source_row: int
    key: BusinessKey
    values: Dict[str, Any]
    commercial_invoice: str


@dataclass(frozen=True)
class ExclusionConfig:
    rows: set[int]
    columns: set[int]
    diagnostics: List[Dict[str, Any]]


class TmsFinanceInternalReconciliationModule:
    """按来源行顺序向内销对账单 `未清账` 追加缺失行。"""

    TARGET_SHEET_NAME = "未清账"
    EXCLUSION_SHEET_NAME = "_Exclude_Rows_Cols"
    TARGET_HEADERS = [
        "Date1",
        "Sales invoice",
        "Date2",
        "Purchase invoice",
        "REMARK",
        "VENDOR",
        "CUSTOMER",
        "QTY",
        "Purchase amount",
        "Sales amount  with Tax 13%",
        "货描",
        "WORKING  NO.(款号)",
        "PO ORDER NO.",
        "ARTICLE NO.(货号)",
        "CUSTOMER NO.(客户编码)",
        "CUSTOMER ORDER NO.(客户订单号)",
        "交期",
        "MR",
        "Commercial Invoice",
        "工厂Promo附加费",
        "采购",
        "销售",
    ]
    TARGET_FIELD_HEADERS = {
        "date1": "Date1",
        "sales_invoice": "Sales invoice",
        "date2": "Date2",
        "purchase_invoice": "Purchase invoice",
        "remark": "REMARK",
        "vendor": "VENDOR",
        "customer": "CUSTOMER",
        "quantity": "QTY",
        "purchase_amount": "Purchase amount",
        "sales_amount": "Sales amount  with Tax 13%",
        "description": "货描",
        "style": "WORKING  NO.(款号)",
        "order": "PO ORDER NO.",
        "article": "ARTICLE NO.(货号)",
        "customer_no": "CUSTOMER NO.(客户编码)",
        "customer_order": "CUSTOMER ORDER NO.(客户订单号)",
        "delivery_date": "交期",
        "mr": "MR",
        "commercial_invoice": "Commercial Invoice",
        "promo_fee": "工厂Promo附加费",
        "purchase_display": "采购",
        "sales_display": "销售",
    }
    TARGET_FIELD_HEADER_ALIASES = {
        "date1": ["Date1"],
        "sales_invoice": ["Sales invoice", "Sales Invoice"],
        "date2": ["Date2"],
        "purchase_invoice": ["Purchase invoice", "Purchase Invoice"],
        "remark": ["REMARK", "Remark"],
        "vendor": ["VENDOR", "Factory"],
        "customer": ["CUSTOMER", "Customer"],
        "quantity": ["QTY"],
        "purchase_amount": ["Purchase amount", "Purchase Amount"],
        "sales_amount": ["Sales amount  with Tax 13%", "Sales Amount with Tax 13%"],
        "description": ["货描", "Description"],
        "style": ["WORKING  NO.(款号)", "Working Number"],
        "order": ["PO ORDER NO.", "PO Number"],
        "article": ["ARTICLE NO.(货号)", "Article Number"],
        "customer_no": ["CUSTOMER NO.(客户编码)", "Gps Customer Number"],
        "customer_order": ["CUSTOMER ORDER NO.(客户订单号)", "Market PO Number"],
        "delivery_date": ["交期", "PODD"],
        "mr": ["MR", "TMS Merchandiser"],
        "commercial_invoice": ["Commercial Invoice"],
        "promo_fee": ["工厂Promo附加费", "Factory Promo Price Charge"],
        "purchase_display": ["采购", "Purchase"],
        "sales_display": ["销售", "Sales"],
    }
    SOURCE_FIELD_HEADER_ALIASES = {
        "style": ["款号", "Working Number"],
        "article": ["颜色", "Article Number"],
        "description": ["描述", "Description"],
        "order": ["订单号", "PO Number"],
        "customer_order": ["客户订单号", "Market PO Number"],
        "customer_no": ["客户编号", "Gps Customer Number"],
        "warehouse": ["客户仓库", "Customer Warehouse"],
        "delivery_date": ["大货交期", "PODD"],
        "quantity": ["数量", "Ordered Quantity"],
        "mr": ["TMS业务", "TMS 业务", "TMS Merchandiser"],
        "commercial_invoice": ["TMS发票#", "Commercial Invoice"],
    }
    SOURCE_REQUIRED_FIELDS = (
        "style",
        "article",
        "description",
        "order",
        "customer_order",
        "customer_no",
        "warehouse",
        "delivery_date",
        "quantity",
        "mr",
    )
    WRITABLE_FIELDS = [
        "remark",
        "vendor",
        "customer",
        "quantity",
        "purchase_amount",
        "sales_amount",
        "description",
        "style",
        "order",
        "article",
        "customer_no",
        "customer_order",
        "delivery_date",
        "mr",
        "commercial_invoice",
        "promo_fee",
        "purchase_display",
        "sales_display",
    ]
    FINGERPRINT_FIELDS = [
        "remark",
        "vendor",
        "customer",
        "quantity",
        "purchase_amount",
        "sales_amount",
        "description",
        "style",
        "order",
        "article",
        "customer_no",
        "customer_order",
        "delivery_date",
        "mr",
        "commercial_invoice",
    ]
    MONEY_FIELDS = {"purchase_amount", "sales_amount", "promo_fee"}
    VENDOR_CODE_MAP = {
        "ELP008": "新龙泰",
        "1L8006": "新龙泰",
        "ELP012": "万代",
        "1L8012": "万代",
    }
    FACTORY_CODE_MAP = {
        "ELP008": "SLT",
        "1L8006": "SLT",
        "ELP012": "VENT",
        "1L8012": "VENT",
    }
    VENDOR_NAME_ALIASES = {
        "丹东新龙太": "新龙泰",
        "丹东新龙泰": "新龙泰",
        "新龙太": "新龙泰",
        "新龙泰": "新龙泰",
    }

    def process_files(
        self,
        source_paths: Iterable[str] | str | None = None,
        target_path: Optional[str] = None,
        output_dir: Optional[str] = None,
        legacy_output_dir: Optional[str] = None,
        *,
        sample_path: Optional[str] = None,
        bulk_path: Optional[str] = None,
        request_id: str = "",
    ) -> Dict[str, Any]:
        source_path_list, normalized_target_path, normalized_output_dir = self._normalize_process_args(
            source_paths,
            target_path,
            output_dir,
            legacy_output_dir,
            sample_path,
            bulk_path,
        )
        if not source_path_list:
            raise ValueError("请至少上传一个 Sample/Bulk 来源文件")
        if not normalized_target_path:
            raise ValueError("请上传内销对账大表")

        output_root = normalized_output_dir or os.path.dirname(os.path.abspath(normalized_target_path))
        os.makedirs(output_root, exist_ok=True)

        target_wb = self._load_workbook(normalized_target_path)
        if self.TARGET_SHEET_NAME not in target_wb.sheetnames:
            raise ValueError("内销对账单缺少 未清账 Sheet")

        target_ws = target_wb[self.TARGET_SHEET_NAME]
        target_columns = self._resolve_target_columns(target_ws)
        exclusion_config = self._parse_exclusion_config(target_wb, target_ws)
        source_rows: List[ExtractedRow] = []
        source_diagnostics: List[str] = []
        for source_path in source_path_list:
            extracted_rows = self._extract_source_rows(source_path)
            if not extracted_rows:
                source_diagnostics.extend(self._build_source_workbook_diagnostics(source_path))
            source_rows.extend(extracted_rows)
        if not source_rows:
            details = "；".join(source_diagnostics) if source_diagnostics else "没有可诊断的来源 sheet"
            raise ValueError(f"来源文件未读取到有效明细；{details}")

        first_blank_row = self._find_first_empty_row(target_ws)
        target_row_count = max(first_blank_row - 2, 0)
        existing_keys = self._build_existing_business_keys(target_ws, target_columns, first_blank_row)
        existing_fingerprints = self._build_existing_row_fingerprints(
            target_ws,
            target_columns,
            first_blank_row,
        )
        append_rows: List[ExtractedRow] = []
        seen_keys = set(existing_keys)
        seen_fingerprints = set(existing_fingerprints)
        duplicate_count = 0
        similar_count = 0
        for item in source_rows:
            fingerprint = self._build_source_row_fingerprint(item)
            if fingerprint in seen_fingerprints:
                duplicate_count += 1
                continue
            if item.key in seen_keys:
                similar_count += 1
            append_rows.append(item)
            seen_keys.add(item.key)
            seen_fingerprints.add(fingerprint)

        totals = {
            "quantity": Decimal("0"),
            "purchase_amount": Decimal("0"),
            "sales_amount_with_tax": Decimal("0"),
        }
        sample_count = sum(1 for item in source_rows if item.values.get("remark") == "Sample")
        bulk_count = sum(1 for item in source_rows if item.values.get("remark") == "Bulk")

        append_start_row = first_blank_row
        appended_count = len(append_rows)
        if appended_count:
            self._ensure_append_space(target_ws, append_start_row, appended_count)
            template_row = max(1, append_start_row - 1)

        for offset, item in enumerate(append_rows):
            target_row = append_start_row + offset
            self._copy_row_format(target_ws, template_row, target_row)
            self._write_target_row(
                target_ws,
                target_row,
                item,
                target_columns,
                exclusion_config.columns,
            )
            totals["quantity"] += self._decimal_or_zero(item.values.get("quantity"))
            totals["purchase_amount"] += self._decimal_or_zero(item.values.get("purchase_amount"))
            totals["sales_amount_with_tax"] += self._decimal_or_zero(item.values.get("sales_amount"))

        output_filename = build_generated_output_filename(
            "tms_finance_internal_reconciliation",
            request_id,
        )
        output_path = os.path.join(output_root, output_filename)
        try:
            write_generated_output_atomically(output_path, target_wb.save)
        finally:
            target_wb.close()

        updated_count = appended_count
        diagnostics = exclusion_config.diagnostics
        return {
            "success": True,
            "message": f"内销对账表数据提取完成：追加 {appended_count} 行。",
            "output_path": output_path,
            "output_file": output_filename,
            "updated_count": updated_count,
            "source_row_count": len(source_rows),
            "target_row_count": target_row_count,
            "excluded_rows": sorted(exclusion_config.rows),
            "excluded_columns": sorted(exclusion_config.columns),
            "appended_count": appended_count,
            "skipped_count": duplicate_count,
            "duplicate_count": duplicate_count,
            "similar_count": similar_count,
            "diagnostic_count": len(diagnostics),
            "diagnostics": diagnostics,
            "totals": {
                "quantity": self._number_for_response(totals["quantity"]),
                "purchase_amount": self._money_for_response(totals["purchase_amount"]),
                "sales_amount_with_tax": self._money_for_response(totals["sales_amount_with_tax"]),
            },
            "source_summary": {
                "sample_rows": sample_count,
                "bulk_rows": bulk_count,
                "source_rows": len(source_rows),
                "source_files": len(source_path_list),
            },
            "logs": [
                f"来源文件 {len(source_path_list)} 个，提取 {len(source_rows)} 行",
                f"目标首个全空行：{first_blank_row}",
                f"目标已有完整明细 {len(existing_fingerprints)} 行，跳过完全重复 {duplicate_count} 行",
                f"相同业务键但明细不同 {similar_count} 行，已继续追加",
                f"从第 {append_start_row} 行开始追加 {appended_count} 行",
            ],
        }

    def _normalize_process_args(
        self,
        source_paths: Iterable[str] | str | None,
        target_path: Optional[str],
        output_dir: Optional[str],
        legacy_output_dir: Optional[str],
        sample_path: Optional[str],
        bulk_path: Optional[str],
    ) -> Tuple[List[str], Optional[str], Optional[str]]:
        if legacy_output_dir is not None:
            legacy_sample_path = self._clean_path(source_paths)
            legacy_bulk_path = self._clean_path(target_path)
            legacy_target_path = self._clean_path(output_dir)
            return (
                [path for path in [legacy_sample_path, legacy_bulk_path] if path],
                legacy_target_path,
                legacy_output_dir,
            )

        if sample_path or bulk_path:
            return (
                [path for path in [sample_path, bulk_path] if path],
                target_path,
                output_dir,
            )

        if source_paths is None:
            return [], target_path, output_dir
        if isinstance(source_paths, (str, os.PathLike)):
            return [os.fspath(source_paths)], target_path, output_dir
        return [os.fspath(path) for path in source_paths], target_path, output_dir

    def _clean_path(self, value: Any) -> Optional[str]:
        if value is None:
            return None
        return os.fspath(value)

    def _load_workbook(self, workbook_path: str, *, data_only: bool = False) -> openpyxl.Workbook:
        prepared_workbook_path = os.fspath(
            ensure_openpyxl_workbook_path(
                workbook_path,
                os.path.dirname(os.path.abspath(workbook_path)),
                role_label="TMS Finance Excel",
            ),
        )
        return openpyxl.load_workbook(
            prepared_workbook_path,
            data_only=data_only,
            read_only=False,
            keep_vba=workbook_path.lower().endswith(".xlsm"),
        )

    def _extract_source_rows(self, workbook_path: str) -> List[ExtractedRow]:
        # 同时打开值工作簿和公式工作簿：金额列有时只有公式没有缓存值，
        # 需要用公式结构判断是否可以按业务规则重新计算。
        values_wb = self._load_workbook(workbook_path, data_only=True)
        formula_wb = self._load_workbook(workbook_path, data_only=False)
        rows: List[ExtractedRow] = []

        for values_ws in values_wb.worksheets:
            if values_ws.sheet_state != "visible":
                continue
            formula_ws = formula_wb[values_ws.title]
            columns = self._find_source_columns(values_ws)
            if columns is None:
                continue
            header_row = self._find_header_row(values_ws)
            if header_row is None:
                continue

            # 来源表为两层表头；遇到首个整行全空立即停止，避免处理 Total 或历史残留。
            row_index = header_row + 2
            while row_index <= values_ws.max_row:
                if self._is_row_empty(values_ws, row_index):
                    break
                if self._is_business_row(values_ws, row_index, columns):
                    rows.append(
                        self._build_extracted_row(
                            workbook_path,
                            values_ws,
                            formula_ws,
                            row_index,
                            columns,
                        ),
                    )
                row_index += 1

        return rows

    def _build_source_workbook_diagnostics(self, workbook_path: str) -> List[str]:
        workbook = self._load_workbook(workbook_path, data_only=True)
        diagnostics: List[str] = []
        file_name = os.path.basename(workbook_path)
        try:
            # 来源文件读取不到明细时，返回候选 sheet 和缺失表头，避免用户只看到泛化失败。
            visible_sheets = [ws for ws in workbook.worksheets if ws.sheet_state == "visible"]
            if not visible_sheets:
                return [f"{file_name}: 没有可见 sheet"]

            for ws in visible_sheets[:10]:
                header_row = self._find_header_row(ws)
                if header_row is None:
                    diagnostics.append(f"{file_name} / {ws.title}: 未找到基础表头 款号/订单号/数量")
                    continue
                missing_fields = self._missing_source_header_fields(ws, header_row)
                if missing_fields:
                    diagnostics.append(f"{file_name} / {ws.title}: 缺少表头 {', '.join(missing_fields)}")
                else:
                    diagnostics.append(f"{file_name} / {ws.title}: 表头完整但未读取到业务明细")
            if len(visible_sheets) > 10:
                diagnostics.append(f"{file_name}: 仅显示前 10 个候选 sheet")
        finally:
            workbook.close()
        return diagnostics

    def _missing_source_header_fields(self, ws: Worksheet, header_row: int) -> List[str]:
        header_map = self._build_header_map(ws, header_row)
        missing_fields: List[str] = []
        for field in self.SOURCE_REQUIRED_FIELDS:
            if self._find_header_alias_column(header_map, self.SOURCE_FIELD_HEADER_ALIASES[field]) is None:
                missing_fields.append(self.SOURCE_FIELD_HEADER_ALIASES[field][0])
        return missing_fields

    def _find_source_columns(self, ws: Worksheet) -> Optional[SourceColumns]:
        header_row = self._find_header_row(ws)
        if header_row is None:
            return None

        header_map = self._build_header_map(ws, header_row)
        source_columns = {
            field: self._find_header_alias_column(
                header_map,
                self.SOURCE_FIELD_HEADER_ALIASES[field],
            )
            for field in self.SOURCE_REQUIRED_FIELDS
        }
        if any(column is None for column in source_columns.values()):
            return None

        return SourceColumns(
            style=source_columns["style"],
            article=source_columns["article"],
            description=source_columns["description"],
            order=source_columns["order"],
            customer_order=source_columns["customer_order"],
            customer_no=source_columns["customer_no"],
            warehouse=source_columns["warehouse"],
            delivery_date=source_columns["delivery_date"],
            quantity=source_columns["quantity"],
            purchase_amount=self._find_nested_column(
                ws,
                header_row,
                parent_names=["工厂价格", "Factory Price"],
                child_keywords=["PO总金额", "总金额", "PO Total Price"],
                fallback=14,
            ),
            tms_unit_price=self._find_nested_column(
                ws,
                header_row,
                parent_names=["TMS价格", "TMS Price"],
                child_keywords=["单价", "Price Per Unit"],
                fallback=15,
            ),
            promo_fee=self._find_nested_column(
                ws,
                header_row,
                parent_names=["TMS价格", "TMS Price"],
                child_keywords=["VAS/SHAS附加费", "附加费", "Promo", "Total Adjustments"],
                fallback=17,
            ),
            sales_amount=self._find_nested_column(
                ws,
                header_row,
                parent_names=["TMS价格", "TMS Price"],
                child_keywords=["PO总金额", "总金额", "PO Total Price"],
                fallback=18,
            ),
            vendor_code=self._find_nested_column(
                ws,
                header_row,
                parent_names=["工厂", "Factory"],
                child_keywords=["工厂code", "Code"],
                fallback=19,
            ),
            vendor_name=self._find_nested_column(
                ws,
                header_row,
                parent_names=["工厂", "Factory"],
                child_keywords=["中文", "工厂", "Name"],
                fallback=20,
                exclude_keywords=["code"],
            ),
            mr=source_columns["mr"],
            commercial_invoice=self._find_header_alias_column(
                header_map,
                self.SOURCE_FIELD_HEADER_ALIASES["commercial_invoice"],
            ),
        )

    def _find_header_row(self, ws: Worksheet) -> Optional[int]:
        # Sample/Bulk 来源表前几行可能是标题或说明；只在前 10 行内扫描关键列，
        # 避免把明细中的同名文本误判成表头。
        for row_index in range(1, min(ws.max_row, 10) + 1):
            values = {
                self._normalize_header(ws.cell(row_index, column).value)
                for column in range(1, ws.max_column + 1)
            }
            if (
                self._row_has_header_alias(values, self.SOURCE_FIELD_HEADER_ALIASES["style"])
                and self._row_has_header_alias(values, self.SOURCE_FIELD_HEADER_ALIASES["order"])
                and self._row_has_header_alias(values, self.SOURCE_FIELD_HEADER_ALIASES["quantity"])
            ):
                return row_index
        return None

    def _build_header_map(self, ws: Worksheet, header_row: int) -> Dict[str, int]:
        mapping: Dict[str, int] = {}
        for column in range(1, ws.max_column + 1):
            header = self._normalize_header(ws.cell(header_row, column).value)
            if header:
                mapping[header] = column
        return mapping

    def _find_header_alias_column(
        self,
        header_map: Dict[str, int],
        aliases: List[str],
    ) -> Optional[int]:
        for alias in aliases:
            column = header_map.get(self._normalize_header(alias))
            if column is not None:
                return column
        return None

    def _row_has_header_alias(self, values: set[str], aliases: List[str]) -> bool:
        return any(self._normalize_header(alias) in values for alias in aliases)

    def _find_nested_column(
        self,
        ws: Worksheet,
        header_row: int,
        *,
        parent_names: List[str],
        child_keywords: List[str],
        fallback: int,
        exclude_keywords: Optional[List[str]] = None,
    ) -> int:
        parent_set = {self._normalize_header(name) for name in parent_names}
        child_set = [self._normalize_header(name) for name in child_keywords]
        exclude_set = [self._normalize_header(name) for name in (exclude_keywords or [])]
        current_parent = ""
        for column in range(1, ws.max_column + 1):
            # 来源表金额区是两层表头；旧模板列位稳定但标题可能细微变化，
            # 所以先按父/子表头定位，失败时再使用历史固定列作为兼容兜底。
            parent = self._normalize_header(ws.cell(header_row, column).value)
            if parent:
                current_parent = parent
            child = self._normalize_header(ws.cell(header_row + 1, column).value)
            if current_parent not in parent_set or not child:
                continue
            if exclude_set and any(keyword in child for keyword in exclude_set):
                continue
            if any(keyword in child for keyword in child_set):
                return column
        return fallback

    def _is_business_row(self, ws: Worksheet, row: int, columns: SourceColumns) -> bool:
        style = self._clean_text(ws.cell(row, columns.style).value)
        order = self._normalize_order(ws.cell(row, columns.order).value)
        quantity = ws.cell(row, columns.quantity).value
        return bool(style and order and self._parse_decimal(quantity) is not None)

    def _build_extracted_row(
        self,
        workbook_path: str,
        values_ws: Worksheet,
        formula_ws: Worksheet,
        row: int,
        columns: SourceColumns,
    ) -> ExtractedRow:
        warehouse = self._clean_text(values_ws.cell(row, columns.warehouse).value)
        remark = "Sample" if warehouse.upper() == "MSO" else "Bulk"
        vendor = self._map_vendor(
            values_ws.cell(row, columns.vendor_code).value,
            values_ws.cell(row, columns.vendor_name).value,
        )
        factory = self._map_factory(
            values_ws.cell(row, columns.vendor_code).value,
            values_ws.cell(row, columns.vendor_name).value,
        )
        style = self._normalize_style(values_ws.cell(row, columns.style).value)
        order = self._normalize_order(values_ws.cell(row, columns.order).value)
        article = self._clean_text(values_ws.cell(row, columns.article).value)
        commercial_invoice = (
            self._clean_text(values_ws.cell(row, columns.commercial_invoice).value)
            if columns.commercial_invoice
            else ""
        )
        purchase_amount = self._read_purchase_amount(values_ws, row, columns)
        sales_amount = self._read_sales_amount(values_ws, formula_ws, row, columns)
        quantity = self._number_for_cell(values_ws.cell(row, columns.quantity).value)
        values = {
            "remark": remark,
            "vendor": vendor,
            "factory": factory,
            "customer": "adidas",
            "quantity": quantity,
            "purchase_amount": purchase_amount,
            "sales_amount": sales_amount,
            "description": self._clean_text(values_ws.cell(row, columns.description).value),
            "style": style,
            "order": order,
            "article": article,
            "customer_no": self._clean_text(values_ws.cell(row, columns.customer_no).value),
            "customer_order": self._clean_placeholder(values_ws.cell(row, columns.customer_order).value),
            "delivery_date": values_ws.cell(row, columns.delivery_date).value,
            "mr": self._clean_text(values_ws.cell(row, columns.mr).value),
            "commercial_invoice": commercial_invoice,
            "promo_fee": "",
        }
        return ExtractedRow(
            source_file=os.path.basename(workbook_path),
            source_sheet=values_ws.title,
            source_row=row,
            key=(remark, style, order, article),
            values=values,
            commercial_invoice=commercial_invoice,
        )

    def _read_purchase_amount(self, ws: Worksheet, row: int, columns: SourceColumns) -> Optional[float]:
        amount = self._parse_decimal(ws.cell(row, columns.purchase_amount).value)
        if amount is not None:
            return self._money_for_response(amount)

        # 旧来源文件可能没有缓存 PO 总金额，只保留数量和单价；按 13% 税率重算，保证可写入。
        quantity = self._decimal_or_zero(ws.cell(row, columns.quantity).value)
        unit_price = self._decimal_or_zero(ws.cell(row, 12).value)
        tax = self._round_money(quantity * unit_price * Decimal("0.13"))
        return self._money_for_response(quantity * unit_price + tax)

    def _read_sales_amount(
        self,
        values_ws: Worksheet,
        formula_ws: Worksheet,
        row: int,
        columns: SourceColumns,
    ) -> Optional[float]:
        amount = self._parse_decimal(values_ws.cell(row, columns.sales_amount).value)
        if amount is not None:
            return self._money_for_response(amount)

        # 销售金额若只有公式没有缓存值，只在公式仍存在时按同一业务口径重算，
        # 避免把真实缺失金额静默补成 0。
        quantity = self._decimal_or_zero(values_ws.cell(row, columns.quantity).value)
        unit_price = self._decimal_or_zero(values_ws.cell(row, columns.tms_unit_price).value)
        promo_fee = self._decimal_or_zero(values_ws.cell(row, columns.promo_fee).value)
        tax = self._round_money((quantity * unit_price + promo_fee) * Decimal("0.13"))
        formula_value = self._clean_text(formula_ws.cell(row, columns.sales_amount).value)
        if formula_value.startswith("="):
            return self._money_for_response(quantity * unit_price + tax + promo_fee)
        return None

    def _resolve_target_columns(self, ws: Worksheet) -> Dict[str, int]:
        header_map = self._build_target_header_map(ws)
        missing_headers: List[str] = []
        columns: Dict[str, int] = {}
        for field, aliases in self.TARGET_FIELD_HEADER_ALIASES.items():
            column = self._find_header_alias_column(header_map, aliases)
            if column is None:
                missing_headers.append(self.TARGET_FIELD_HEADERS[field])
            else:
                columns[field] = column
        if missing_headers:
            raise ValueError("内销对账单缺少必要列：" + "、".join(missing_headers))
        return columns

    def _build_target_header_map(self, ws: Worksheet) -> Dict[str, int]:
        mapping: Dict[str, int] = {}
        for column in range(1, ws.max_column + 1):
            header = self._normalize_header(ws.cell(1, column).value)
            if header:
                mapping[header] = column
        return mapping

    def _parse_exclusion_config(
        self,
        workbook: openpyxl.Workbook,
        target_ws: Worksheet,
    ) -> ExclusionConfig:
        # 排除 sheet 是可选增强配置；缺失时不阻断处理，只在响应里给出诊断提示。
        if self.EXCLUSION_SHEET_NAME not in workbook.sheetnames:
            return ExclusionConfig(
                rows=set(),
                columns=set(),
                diagnostics=[{"reason": "未提供排除行列配置"}],
            )

        rules_ws = workbook[self.EXCLUSION_SHEET_NAME]
        target_header_map = self._build_target_header_map(target_ws)
        rows: set[int] = set()
        columns: set[int] = set()
        errors: List[str] = []

        for row_index in range(2, rules_ws.max_row + 1):
            for token in self._split_rule_tokens(rules_ws.cell(row_index, 1).value):
                parsed_row = self._parse_excluded_row(token)
                if parsed_row is None:
                    errors.append(f"A{row_index} 行号无效：{token}")
                else:
                    rows.add(parsed_row)

            for token in self._split_rule_tokens(rules_ws.cell(row_index, 2).value):
                parsed_column = self._parse_excluded_column(token, target_ws, target_header_map)
                if parsed_column is None:
                    errors.append(f"B{row_index} 列无效：{token}")
                else:
                    columns.add(parsed_column)

        if errors:
            raise ValueError("排除配置无效：" + "；".join(errors))
        return ExclusionConfig(rows=rows, columns=columns, diagnostics=[])

    def _split_rule_tokens(self, value: Any) -> List[str]:
        text = self._clean_text(value)
        if not text:
            return []
        return [token.strip() for token in re.split(r"[,，;；\r\n\t]+", text) if token.strip()]

    def _parse_excluded_row(self, token: str) -> Optional[int]:
        if not token.isdigit():
            return None
        row = int(token)
        return row if row > 0 else None

    def _parse_excluded_column(
        self,
        token: str,
        target_ws: Worksheet,
        target_header_map: Dict[str, int],
    ) -> Optional[int]:
        if re.fullmatch(r"[A-Za-z]{1,3}", token):
            try:
                column = column_index_from_string(token.upper())
            except ValueError:
                return None
            return column if 1 <= column <= target_ws.max_column else None

        column = target_header_map.get(self._normalize_header(token))
        if column is None:
            return None
        return column

    def _find_first_empty_row(self, ws: Worksheet) -> int:
        max_column = max(ws.max_column, len(self.TARGET_HEADERS))
        for row in range(2, ws.max_row + 2):
            if all(ws.cell(row, column).value in (None, "") for column in range(1, max_column + 1)):
                return row
        return ws.max_row + 1

    def _build_existing_business_keys(
        self,
        ws: Worksheet,
        target_columns: Dict[str, int],
        first_blank_row: int,
    ) -> set[BusinessKey]:
        keys: set[BusinessKey] = set()
        for row in range(2, first_blank_row):
            key = self._build_target_business_key(ws, row, target_columns)
            if key is not None:
                keys.add(key)
        return keys

    def _build_existing_row_fingerprints(
        self,
        ws: Worksheet,
        target_columns: Dict[str, int],
        first_blank_row: int,
    ) -> set[RowFingerprint]:
        fingerprints: set[RowFingerprint] = set()
        for row in range(2, first_blank_row):
            if self._build_target_business_key(ws, row, target_columns) is None:
                continue
            values = self._build_target_fingerprint_values(ws, row, target_columns)
            fingerprints.add(self._build_row_fingerprint(values))
        return fingerprints

    def _build_target_fingerprint_values(
        self,
        ws: Worksheet,
        row: int,
        target_columns: Dict[str, int],
    ) -> Dict[str, Any]:
        return {
            field: ws.cell(row, target_columns[field]).value
            for field in self.FINGERPRINT_FIELDS
        }

    def _build_source_row_fingerprint(self, item: ExtractedRow) -> RowFingerprint:
        return self._build_row_fingerprint(item.values)

    def _build_row_fingerprint(self, values: Dict[str, Any]) -> RowFingerprint:
        return tuple(
            self._normalize_fingerprint_value(field, values.get(field))
            for field in self.FINGERPRINT_FIELDS
        )

    def _build_target_business_key(
        self,
        ws: Worksheet,
        row: int,
        target_columns: Dict[str, int],
    ) -> Optional[BusinessKey]:
        remark = self._normalize_remark(ws.cell(row, target_columns["remark"]).value)
        style = self._normalize_style(ws.cell(row, target_columns["style"]).value)
        order = self._normalize_order(ws.cell(row, target_columns["order"]).value)
        article = self._clean_text(ws.cell(row, target_columns["article"]).value)
        if not (remark and style and order and article):
            return None
        return remark, style, order, article

    def _ensure_append_space(self, ws: Worksheet, append_start_row: int, append_count: int) -> None:
        if append_count <= 0:
            return
        append_end_row = append_start_row + append_count - 1
        for row in range(append_start_row, append_end_row + 1):
            # 目标模板可能在空白区下面预留公式或历史行；追加前先插行，避免覆盖用户已有内容。
            if not self._is_row_empty(ws, row):
                ws.insert_rows(append_start_row, append_count)
                return

    def _copy_row_format(self, ws: Worksheet, source_row: int, target_row: int) -> None:
        if source_row == target_row:
            return

        source_dimension = ws.row_dimensions[source_row]
        target_dimension = ws.row_dimensions[target_row]
        target_dimension.height = source_dimension.height
        target_dimension.hidden = source_dimension.hidden
        target_dimension.outlineLevel = source_dimension.outlineLevel
        target_dimension.collapsed = source_dimension.collapsed

        max_column = max(ws.max_column, len(self.TARGET_HEADERS))
        for column in range(1, max_column + 1):
            source_cell = ws.cell(source_row, column)
            target_cell = ws.cell(target_row, column)
            if source_cell.has_style:
                target_cell.font = copy(source_cell.font)
                target_cell.fill = copy(source_cell.fill)
                target_cell.border = copy(source_cell.border)
                target_cell.alignment = copy(source_cell.alignment)
                target_cell.number_format = source_cell.number_format
                target_cell.protection = copy(source_cell.protection)

    def _write_target_row(
        self,
        ws: Worksheet,
        row: int,
        item: ExtractedRow,
        target_columns: Dict[str, int],
        excluded_columns: set[int],
    ) -> None:
        values = dict(item.values)
        if self._target_uses_english_factory(ws, target_columns):
            values["remark"] = self._clean_text(values.get("remark")).upper()
            values["vendor"] = values.get("factory", values.get("vendor", ""))
        values["purchase_display"] = self._build_invoice_display(
            item.commercial_invoice,
            ws.cell(row, target_columns["purchase_invoice"]).value,
        )
        values["sales_display"] = self._build_invoice_display(
            item.commercial_invoice,
            ws.cell(row, target_columns["sales_invoice"]).value,
        )

        for field in self.WRITABLE_FIELDS:
            column = target_columns[field]
            if column in excluded_columns:
                continue
            cell = ws.cell(row, column)
            cell.value = values.get(field, "")
            if field in self.MONEY_FIELDS:
                cell.number_format = "0.00"

    def _target_uses_english_factory(self, ws: Worksheet, target_columns: Dict[str, int]) -> bool:
        vendor_header = self._normalize_header(ws.cell(1, target_columns["vendor"]).value)
        return vendor_header == self._normalize_header("Factory")

    def _build_invoice_display(self, commercial_invoice: str, invoice_value: Any) -> str:
        invoice = self._clean_text(invoice_value)
        if not commercial_invoice or not invoice:
            return ""
        return f"#{commercial_invoice}({invoice})"

    def _map_vendor(self, vendor_code: Any, vendor_name: Any) -> str:
        code = self._normalize_vendor_key(self._clean_text(vendor_code))
        name = self._clean_text(vendor_name)
        if code in self.VENDOR_CODE_MAP:
            return self.VENDOR_CODE_MAP[code]
        normalized_name = self._normalize_vendor_key(name)
        return self.VENDOR_NAME_ALIASES.get(normalized_name, name or code)

    def _map_factory(self, vendor_code: Any, vendor_name: Any) -> str:
        code = self._normalize_vendor_key(self._clean_text(vendor_code))
        if code in self.FACTORY_CODE_MAP:
            return self.FACTORY_CODE_MAP[code]
        return self._clean_text(vendor_name) or code

    def _is_row_empty(self, ws: Worksheet, row: int) -> bool:
        return all(
            self._clean_text(ws.cell(row, column).value) == ""
            for column in range(1, ws.max_column + 1)
        )

    def _normalize_vendor_key(self, value: str) -> str:
        return value.strip().upper() if value.isascii() else value.strip()

    def _normalize_remark(self, value: Any) -> str:
        text = self._clean_text(value)
        upper_text = text.upper()
        if upper_text == "SAMPLE":
            return "Sample"
        if upper_text == "BULK":
            return "Bulk"
        return text

    def _normalize_fingerprint_value(self, field: str, value: Any) -> str:
        if field == "remark":
            return self._normalize_remark(value)
        if field == "style":
            return self._normalize_style(value)
        if field == "order":
            return self._normalize_order(value)
        if field in self.MONEY_FIELDS:
            amount = self._parse_decimal(value)
            return "" if amount is None else format(self._round_money(amount), ".2f")
        if field == "quantity":
            return self._normalize_quantity_for_fingerprint(value)
        if field == "delivery_date":
            return self._normalize_date_for_fingerprint(value)
        return self._clean_text(value)

    def _normalize_quantity_for_fingerprint(self, value: Any) -> str:
        number = self._parse_decimal(value)
        if number is None:
            return self._clean_text(value)
        if number == number.to_integral_value():
            return str(int(number))
        normalized = format(number.normalize(), "f")
        return normalized.rstrip("0").rstrip(".")

    def _normalize_date_for_fingerprint(self, value: Any) -> str:
        if isinstance(value, datetime):
            return value.date().isoformat()
        if isinstance(value, date):
            return value.isoformat()
        return self._clean_text(value)

    def _clean_placeholder(self, value: Any) -> str:
        text = self._clean_text(value)
        return "" if text.lower() in {"(blank)", "(空白)", "none"} else text

    def _clean_text(self, value: Any) -> str:
        if value is None:
            return ""
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        return str(value).replace("\u200b", "").replace("\ufeff", "").strip()

    def _normalize_header(self, value: Any) -> str:
        return re.sub(r"\s+", "", self._clean_text(value)).lower()

    def _normalize_style(self, value: Any) -> str:
        text = self._clean_text(value).upper()
        while text.endswith("."):
            text = text[:-1]
        return text

    def _normalize_order(self, value: Any) -> str:
        text = self._clean_text(value)
        if text.endswith(".0") and text[:-2].isdigit():
            return text[:-2]
        return text

    def _money_or_blank(self, value: Any) -> Any:
        amount = self._parse_decimal(value)
        return "" if amount is None else self._money_for_response(amount)

    def _number_for_cell(self, value: Any) -> Any:
        number = self._parse_decimal(value)
        if number is None:
            return value
        return self._number_for_response(number)

    def _parse_decimal(self, value: Any) -> Optional[Decimal]:
        if value in (None, ""):
            return None
        try:
            return Decimal(str(value).replace(",", "").strip())
        except (InvalidOperation, AttributeError):
            return None

    def _decimal_or_zero(self, value: Any) -> Decimal:
        return self._parse_decimal(value) or Decimal("0")

    def _round_money(self, value: Decimal) -> Decimal:
        return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    def _money_for_response(self, value: Decimal) -> float:
        return float(self._round_money(value))

    def _number_for_response(self, value: Decimal) -> int | float:
        if value == value.to_integral_value():
            return int(value)
        return float(value)
