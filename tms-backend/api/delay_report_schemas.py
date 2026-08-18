"""Pydantic contracts for the Delay Report API."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class DelayReportValues(BaseModel):
    model_config = ConfigDict(extra="forbid")

    factory_code: str | None = Field(default=None, max_length=64)
    po_number: str = Field(min_length=1, max_length=128)
    eucs_po: str | None = Field(default=None, max_length=255)
    order_classification: str | None = Field(default=None, max_length=128)
    salesline: str | None = Field(default=None, max_length=128)
    po_qty: Decimal | None = Field(default=None, max_digits=18, decimal_places=2)
    bal_qty: Decimal | None = Field(default=None, max_digits=18, decimal_places=2)
    crd: date | None = None
    current_lpd: date | None = None
    new_lpd: date | None = None
    drc_new_lpd: int | None = None
    lpd_detail_reason: str | None = Field(default=None, max_length=512)
    psdd: date | None = None
    current_podd: date | None = None
    new_podd: date | None = None
    drc_new_podd: int | None = None
    podd_detail_reason: str | None = Field(default=None, max_length=512)
    ticket_number: str | None = Field(default=None, max_length=128)
    t2_name: str | None = Field(default=None, max_length=255)
    shipment_mode: str | None = Field(default=None, max_length=96)
    working_number: str | None = Field(default=None, max_length=128)
    supplier_confirmed: Literal["Yes", "No", "Null"] = "Null"
    tms_merchandiser: str | None = Field(default=None, max_length=128)
    fill_in_date: date | None = None

    @field_validator(
        "factory_code",
        "po_number",
        "eucs_po",
        "order_classification",
        "salesline",
        "lpd_detail_reason",
        "podd_detail_reason",
        "ticket_number",
        "t2_name",
        "shipment_mode",
        "working_number",
        "tms_merchandiser",
        mode="before",
    )
    @classmethod
    def strip_text(cls, value: object) -> object:
        if not isinstance(value, str):
            return value
        normalized = value.strip()
        return normalized or None


class DelayReportBatchCreate(BaseModel):
    values: DelayReportValues


class DelayReportBatchUpdate(BaseModel):
    id: int = Field(gt=0)
    expected_row_version: int = Field(gt=0)
    values: DelayReportValues


class DelayReportBatchDelete(BaseModel):
    id: int = Field(gt=0)
    expected_row_version: int = Field(gt=0)


class DelayReportBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    creates: list[DelayReportBatchCreate] = Field(default_factory=list)
    updates: list[DelayReportBatchUpdate] = Field(default_factory=list)
    deletes: list[DelayReportBatchDelete] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_operation_count(self) -> "DelayReportBatchRequest":
        if len(self.creates) + len(self.updates) + len(self.deletes) > 1000:
            raise ValueError("单次批量操作不能超过 1000 条")
        return self


class DelayReportImportPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    upload_token: str = Field(min_length=16, max_length=128)
    sheet_name: str = Field(min_length=1, max_length=255)
    header_row: int = Field(ge=1, le=10000)
    mapping: dict[str, int] = Field(min_length=1, max_length=24)
    duplicate_mode: Literal["append", "update", "skip"] = "append"
    match_fields: list[str] = Field(default_factory=list, max_length=24)

    @field_validator("mapping")
    @classmethod
    def validate_source_columns(cls, value: dict[str, int]) -> dict[str, int]:
        if any(column < 1 or column > 16384 for column in value.values()):
            raise ValueError("来源列超出 Excel 支持范围")
        return value


class DelayReportImportCommitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    upload_token: str = Field(min_length=16, max_length=128)


class DelayReportMappingProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    profile_name: str = Field(min_length=1, max_length=128)
    sheet_name: str = Field(default="", max_length=255)
    header_row: int = Field(default=1, ge=1, le=10000)
    header_fingerprint: str = Field(default="", max_length=64)
    mapping: dict[str, int] = Field(min_length=1, max_length=24)
