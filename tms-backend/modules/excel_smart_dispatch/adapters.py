from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol

from modules.excel_smart_dispatch.errors import (
    BusinessProcessingError,
    PublicBusinessProcessingError,
)
from modules.jane_bom_compare_module import JaneBomCompareModule
from modules.jane_bom_summary_module import JaneBomSummaryModule
from modules.jane_module import JaneModule
from modules.jane_outbound_compare_module import JaneOutboundCompareModule
from modules.jason_result_set_excel_module import JasonResultSetExcelModule
from modules.jessca_module import JesscaModule
from modules.sophia_tina_module import SophiaTinaModule
from modules.tms_finance_internal_reconciliation_module import (
    TmsFinanceInternalReconciliationModule,
)
from modules.tms_finance_work_sales_module import TmsFinanceWorkSalesModule
from utils.public_error_utils import (
    PROCESSING_ERROR_MESSAGE,
    PublicProcessingError,
    sanitize_public_text,
)


class ExcelBusinessAdapter(Protocol):
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]: ...


class SophiaTinaAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        module = SophiaTinaModule(preserve_native_pivots=True)
        result = module.process_reports(
            self._paths(files_by_role, "tms_files"),
            self._paths(files_by_role, "tms_price_files"),
            self._paths(files_by_role, "price_files"),
            self._optional_paths(files_by_role, "pack_files"),
            str(output_dir),
            allocation_paths=self._optional_paths(files_by_role, "allocation_files"),
            shipment_method_paths=self._optional_paths(
                files_by_role,
                "shipment_method_files",
            ),
        )
        return _normalize_result(
            result,
            [
                ("Working Number", result.get("working_count", 0)),
                ("结果行", result.get("result_count", 0)),
                ("诊断", result.get("diagnostics_count", 0)),
            ],
        )

    @staticmethod
    def _paths(files_by_role: dict[str, list[Path]], role_id: str) -> list[str]:
        return [str(path) for path in files_by_role[role_id]]

    @classmethod
    def _optional_paths(
        cls,
        files_by_role: dict[str, list[Path]],
        role_id: str,
    ) -> list[str] | None:
        paths = cls._paths(files_by_role, role_id)
        return paths or None


class JasonResultSetAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        result = JasonResultSetExcelModule().process_result_set(
            result_set_path=files_by_role["result_set_file"][0],
            output_dir=output_dir,
            date_from=parameters["date_from"],
            date_to=parameters["date_to"],
            order_type_filter=parameters["order_type_filter"],
        )
        return _normalize_result(
            result,
            [
                ("写入行", result.get("written_row_count", 0)),
                ("未出货", result.get("not_shipped_row_count", 0)),
                ("部分出货", result.get("partial_row_count", 0)),
                ("未匹配模板", result.get("unknown_lookup_count", 0)),
            ],
        )


class InternalReconciliationAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        result = TmsFinanceInternalReconciliationModule().process_files(
            source_paths=[str(path) for path in files_by_role["source_files"]],
            target_path=str(files_by_role["target_file"][0]),
            output_dir=str(output_dir),
        )
        return _normalize_result(
            result,
            [
                ("来源行", result.get("source_row_count", 0)),
                ("追加行", result.get("appended_count", 0)),
                ("重复行", result.get("duplicate_count", 0)),
                ("相似行", result.get("similar_count", 0)),
            ],
        )


class WorkSalesAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        bulk_sales_path = files_by_role["bulk_sales_file"][0]
        turnover_path = files_by_role["turnover_file"][0]
        try:
            result = TmsFinanceWorkSalesModule().process_files(
                bulk_sales_path=str(bulk_sales_path),
                turnover_path=str(turnover_path),
                output_dir=str(output_dir),
            )
        except PublicProcessingError as exc:
            public_message = sanitize_public_text(
                exc,
                path_aliases=[
                    (bulk_sales_path, "BULK Sales 导出表"),
                    (bulk_sales_path.name, "BULK Sales 导出表"),
                    (turnover_path, "TURNOVER 目标表"),
                    (turnover_path.name, "TURNOVER 目标表"),
                ],
                fallback=PROCESSING_ERROR_MESSAGE,
            )
            raise PublicBusinessProcessingError(public_message) from exc
        return _normalize_result(
            result,
            [
                ("来源行", result.get("source_row_count", 0)),
                ("Sales 写入", result.get("sales_written_count", 0)),
                ("Purchase 写入", result.get("purchase_written_count", 0)),
            ],
        )


class JaneOutboundAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        result = JaneOutboundCompareModule().process_reports(
            str(files_by_role["outbound_file"][0]),
            str(files_by_role["tms_file"][0]),
            str(output_dir),
        )
        return _normalize_result(
            result,
            [
                ("核对行", result.get("checked_row_count", 0)),
                ("匹配行", result.get("matched_row_count", 0)),
                ("差异", result.get("issue_count", 0)),
                ("新增行", result.get("missing_outbound_row_count", 0)),
            ],
        )


class JaneAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        result = JaneModule().process_reports(
            tms_path=str(files_by_role["tms_file"][0]),
            country_path=str(files_by_role["country_file"][0]),
            output_dir=str(output_dir),
        )
        return _normalize_result(
            result,
            [
                ("Working Number", result.get("working_count", 0)),
            ],
        )


class JesscaAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        result = JesscaModule().process_invoices(
            invoice_paths=[str(path) for path in files_by_role["invoices"]],
            ref_path=str(files_by_role["reference_file"][0]),
            output_dir=str(output_dir),
        )
        matches = result.get("matches") or {}
        return _normalize_result(
            result,
            [
                ("发票", len(files_by_role["invoices"])),
                ("商品", result.get("total_items", 0)),
                ("一致", matches.get("一致", 0)),
                ("不一致", matches.get("不一致", 0)),
                ("未找到", matches.get("未找到", 0)),
            ],
        )


class JaneBomSummaryAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        result = JaneBomSummaryModule().process_reports(
            [str(path) for path in files_by_role["bom_files"]],
            str(files_by_role["pack_file"][0]),
            str(output_dir),
        )
        return _normalize_result(
            result,
            [
                ("BOM", result.get("bom_count", 0)),
                ("输出行", result.get("row_count", 0)),
            ],
        )


class JaneBomCompareAdapter:
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        result = JaneBomCompareModule().process_reports(
            str(files_by_role["production_file"][0]),
            str(files_by_role["bom_summary_file"][0]),
            str(output_dir),
        )
        return _normalize_result(
            result,
            [
                ("Production 行", result.get("checked_row_count", 0)),
                ("BOM 物料行", result.get("bom_material_row_count", 0)),
                ("差异单元格", result.get("mismatch_cell_count", 0)),
                ("需补入行", result.get("missing_row_count", 0)),
            ],
        )


def default_adapters() -> dict[str, ExcelBusinessAdapter]:
    return {
        "sophia-tina": SophiaTinaAdapter(),
        "jason-result-set-excel": JasonResultSetAdapter(),
        "tms-finance-internal-reconciliation": InternalReconciliationAdapter(),
        "tms-finance-work-sales": WorkSalesAdapter(),
        "jane-outbound-compare": JaneOutboundAdapter(),
        "jane": JaneAdapter(),
        "jessca": JesscaAdapter(),
        "jane-bom-summary": JaneBomSummaryAdapter(),
        "jane-bom-compare": JaneBomCompareAdapter(),
    }


def _normalize_result(
    result: dict[str, Any],
    summary_values: list[tuple[str, Any]],
) -> dict[str, Any]:
    if not result.get("success") or not result.get("output_path"):
        public_error = str(result.get("public_error") or "").strip()
        if public_error:
            public_message = sanitize_public_text(
                public_error,
                fallback=PROCESSING_ERROR_MESSAGE,
            )
            raise PublicBusinessProcessingError(public_message)
        raise BusinessProcessingError("Excel 业务处理失败")
    return {
        "success": True,
        "message": str(result.get("message") or "处理完成"),
        "output_path": str(result["output_path"]),
        "summary": [
            {"label": label, "value": str(value)}
            for label, value in summary_values
        ],
        "warnings": [str(item) for item in result.get("warnings") or []],
        "logs": [str(item) for item in result.get("logs") or []],
    }
