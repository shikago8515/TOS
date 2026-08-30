from __future__ import annotations

from pydantic import BaseModel, Field


class JasonResultSetExcelResultFile(BaseModel):
    id: int | None = None
    filename: str = ""
    contentType: str = ""
    fileSize: int = 0
    sha256: str = ""
    downloadPath: str = ""


class JasonResultSetExcelProcessResponse(BaseModel):
    success: bool
    message: str = ""
    output_file: str | None = None
    target_month: str | None = None
    date_filter_mode: str | None = None
    date_from: str | None = None
    date_to: str | None = None
    date_filter_label: str | None = None
    order_type_filter: str | None = None
    order_type_label: str | None = None
    written_row_count: int | None = None
    not_shipped_row_count: int | None = None
    partial_row_count: int | None = None
    unknown_lookup_count: int | None = None
    warnings: list[str] = Field(default_factory=list)
    request_id: str | None = None
    history_id: str | None = None
    result_file_id: int | None = None
    result_download_path: str | None = None
    result_download_backend_target: str | None = None
    result_file: JasonResultSetExcelResultFile | None = None
    history_warnings: list[str] = Field(default_factory=list)
    archive_job_id: str | None = None
    archive_status: str | None = None
    archive_message: str | None = None
    requestId: str | None = None
    historyId: str | None = None
    resultFileId: int | None = None
    resultDownloadPath: str | None = None
    resultDownloadBackendTarget: str | None = None
    resultFile: JasonResultSetExcelResultFile | None = None
    historyWarnings: list[str] = Field(default_factory=list)
