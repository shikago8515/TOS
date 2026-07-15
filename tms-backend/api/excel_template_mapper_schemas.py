from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class ExcelSmartFile(BaseModel):
    file_id: str
    filename: str
    size: int
    extension: str
    status: Literal["valid", "invalid"]
    warnings: list[str] = Field(default_factory=list)


class ExcelSmartRole(BaseModel):
    role_id: str
    label: str
    required: bool
    multiple: bool
    min_count: int
    max_count: int
    assigned_file_ids: list[str] = Field(default_factory=list)
    missing: bool


class ExcelSmartParameterOption(BaseModel):
    value: str
    label: str


class ExcelSmartParameter(BaseModel):
    id: str
    label: str
    type: Literal["date", "select", "text"]
    required: bool
    default_value: str = ""
    options: list[ExcelSmartParameterOption] = Field(default_factory=list)


class ExcelSmartCandidate(BaseModel):
    module_id: str
    module_name: str
    confidence: int
    confidence_level: Literal["high", "medium", "low"]
    status: Literal["ready", "incomplete", "ambiguous"]
    reasons: list[str] = Field(default_factory=list)
    roles: list[ExcelSmartRole] = Field(default_factory=list)
    parameter_schema: list[ExcelSmartParameter] = Field(default_factory=list)


class ExcelSmartDetectionResponse(BaseModel):
    detection_id: str
    expires_at: str
    files: list[ExcelSmartFile]
    candidates: list[ExcelSmartCandidate]
    selected_module_id: str


class ExcelSmartRoleAssignment(BaseModel):
    role_id: str
    file_ids: list[str] = Field(default_factory=list)


class ExcelSmartDispatchRequest(BaseModel):
    detection_id: str
    module_id: str
    role_assignments: list[ExcelSmartRoleAssignment]
    parameters: dict[str, str] = Field(default_factory=dict)


class ExcelSmartSummaryItem(BaseModel):
    label: str
    value: str
    note: str | None = None


class ExcelSmartDispatchResponse(BaseModel):
    success: bool
    message: str
    module_id: str
    module_name: str
    request_id: str
    output_file: str
    summary: list[ExcelSmartSummaryItem] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    logs: list[str] = Field(default_factory=list)
    duration_ms: int
    timings_ms: dict[str, int] = Field(default_factory=dict)
    history_id: str | None = None
    result_file_id: int | None = None
    result_download_path: str | None = None
    result_download_backend_target: str | None = None
    result_file: dict[str, Any] | None = None
    history_warnings: list[str] = Field(default_factory=list)
    archive_job_id: str | None = None
    archive_status: Literal[
        "queued",
        "processing",
        "retry_wait",
        "waiting_config",
        "completed",
        "partial_failed",
        "failed",
    ] = "queued"
    archive_message: str = ""


class ExcelSmartArchiveSourceFiles(BaseModel):
    total: int = 0
    completed: int = 0
    failed: int = 0


class ExcelSmartArchiveStatusResponse(BaseModel):
    request_id: str
    status: Literal[
        "queued",
        "processing",
        "retry_wait",
        "waiting_config",
        "completed",
        "partial_failed",
        "failed",
    ]
    message: str
    source_files: ExcelSmartArchiveSourceFiles
    result_status: str
    attempts: int = 0
    next_retry_at: str = ""
    result_file_id: int | None = None
    result_download_path: str | None = None
    result_download_backend_target: str | None = None
    result_file: dict[str, Any] | None = None
    history_warnings: list[str] = Field(default_factory=list)
