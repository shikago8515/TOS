from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class ShippingPdfReconciliationSummary(BaseModel):
    excel_invoice_count: int = 0
    pdf_file_count: int = 0
    matched_count: int = 0
    passed_count: int = 0
    failed_count: int = 0
    shipment_missing_count: int = 0
    missing_pdf_count: int = 0
    unmatched_pdf_count: int = 0


class ShippingPdfReconciliationRow(BaseModel):
    invoice_number: str = ""
    pdf_file: str = ""
    excel_quantity: str = "-"
    pdf_total_quantity: str = "-"
    quantity_matches: bool = False
    excel_cartons: str = "-"
    pdf_total_cartons: str = "-"
    cartons_match: bool = False
    shipment_number: str = "-"
    shipment_present: bool = False
    excel_podd_date: str = ""
    pdf_ex_factory_date: str = ""
    date_matches: bool = False
    overall_passed: bool = False
    errors: list[str] = Field(default_factory=list)


class ShippingPdfReconciliationResponse(BaseModel):
    success: bool
    message: str
    request_id: str
    source_module_id: str
    trigger_mode: str
    output_file: str
    download_path: str
    history_id: str | None = None
    result_download_path: str = ""
    result_download_backend_target: str = ""
    result_file_id: int | None = None
    result_file: dict[str, Any] | None = None
    history_warnings: list[str] = Field(default_factory=list)
    archive_job_id: str | None = None
    archive_status: str | None = None
    archive_message: str | None = None
    summary: ShippingPdfReconciliationSummary
    rows: list[ShippingPdfReconciliationRow] = Field(default_factory=list)
