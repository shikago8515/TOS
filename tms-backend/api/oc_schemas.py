from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


MONTH_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])$"


class FactoryPayload(BaseModel):
    factory_code: str = Field(min_length=1, max_length=32)
    factory_name: str = Field(min_length=1, max_length=128)

    @field_validator("factory_code", mode="before")
    @classmethod
    def normalize_factory_code(cls, value: object) -> object:
        return value.strip().upper() if isinstance(value, str) else value

    @field_validator("factory_name", mode="before")
    @classmethod
    def normalize_factory_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class FactoryUpdatePayload(BaseModel):
    factory_name: str = Field(min_length=1, max_length=128)

    @field_validator("factory_name", mode="before")
    @classmethod
    def normalize_factory_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class FactoryStatusPayload(BaseModel):
    is_active: bool


class AllStylePayload(BaseModel):
    pack: str = Field(min_length=1, max_length=64)
    season: str = Field(min_length=1, max_length=96)
    working_number: str = Field(min_length=1, max_length=128)
    factory_code: str = Field(min_length=1, max_length=64)
    factory_name: str = Field(min_length=1, max_length=255)
    merch: str = Field(min_length=1, max_length=128)
    fc_month: str | None = Field(default=None, pattern=MONTH_PATTERN)
    fc_quantity: Decimal | None = Field(
        default=None,
        ge=0,
        max_digits=18,
        decimal_places=2,
    )

    @model_validator(mode="after")
    def validate_forecast_pair(self) -> "AllStylePayload":
        if (self.fc_month is None) != (self.fc_quantity is None):
            raise ValueError("FC Month 与 FC Quantity 必须同时填写或同时为空。")
        return self


class AllStyleBatchItem(AllStylePayload):
    id: int | None = Field(default=None, ge=1)


class AllStyleBatchPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    upserts: list[AllStyleBatchItem] = Field(default_factory=list, max_length=500)
    delete_ids: list[int] = Field(default_factory=list, max_length=500)


class FactoryDirectoryPayload(BaseModel):
    factory_code: str = Field(min_length=1, max_length=64)
    factory_name: str = Field(min_length=1, max_length=255)


class FactoryDirectoryBatchPayload(BaseModel):
    items: list[FactoryDirectoryPayload] = Field(min_length=1, max_length=500)


class FactoryCapacityPayload(BaseModel):
    factory_code: str = Field(min_length=1, max_length=64)
    factory_name: str = Field(min_length=1, max_length=255)
    capacity_month: str = Field(pattern=MONTH_PATTERN)
    capacity_value: Decimal = Field(ge=0, max_digits=18, decimal_places=2)


class FactoryCapacityBatchItem(FactoryCapacityPayload):
    id: int | None = Field(default=None, ge=1)


class FactoryCapacityBatchPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    upserts: list[FactoryCapacityBatchItem] = Field(default_factory=list, max_length=500)
    delete_ids: list[int] = Field(default_factory=list, max_length=500)


class BatchDeleteItem(BaseModel):
    id: int = Field(gt=0)
    expected_updated_at: datetime


class AllStyleBatchCreate(BaseModel):
    values: AllStylePayload


class AllStyleBatchUpdate(BaseModel):
    id: int = Field(gt=0)
    expected_updated_at: datetime
    values: AllStylePayload


class AllStyleBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    creates: list[AllStyleBatchCreate] = Field(default_factory=list)
    updates: list[AllStyleBatchUpdate] = Field(default_factory=list)
    deletes: list[BatchDeleteItem] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_operation_count(self) -> "AllStyleBatchRequest":
        if len(self.creates) + len(self.updates) + len(self.deletes) > 1000:
            raise ValueError("单次批量操作不能超过 1000 条。")
        return self


class FactoryCapacityBatchCreate(BaseModel):
    values: FactoryCapacityPayload


class FactoryCapacityBatchUpdate(BaseModel):
    id: int = Field(gt=0)
    expected_updated_at: datetime
    values: FactoryCapacityPayload


class FactoryCapacityBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    creates: list[FactoryCapacityBatchCreate] = Field(default_factory=list)
    updates: list[FactoryCapacityBatchUpdate] = Field(default_factory=list)
    deletes: list[BatchDeleteItem] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_operation_count(self) -> "FactoryCapacityBatchRequest":
        if len(self.creates) + len(self.updates) + len(self.deletes) > 1000:
            raise ValueError("单次批量操作不能超过 1000 条。")
        return self


class StatusOverridePayload(BaseModel):
    factory_code: str = Field(min_length=1, max_length=64)
    order_month: str = Field(pattern=MONTH_PATTERN)
    pack: str = Field(min_length=1, max_length=64)
    status: Literal["Y", "N"]


class StatusOverrideBatchPayload(BaseModel):
    items: list[StatusOverridePayload] = Field(min_length=1, max_length=5000)


class StatusOverrideBatchCell(BaseModel):
    factory_code: str = Field(min_length=1, max_length=64)
    order_month: str = Field(pattern=MONTH_PATTERN)
    pack: str = Field(min_length=1, max_length=64)
    status: Literal["Y", "N"] | None = None


class StatusOverrideBatchRequest(BaseModel):
    cells: list[StatusOverrideBatchCell] = Field(min_length=1, max_length=1000)

    @model_validator(mode="after")
    def validate_unique_business_keys(self) -> "StatusOverrideBatchRequest":
        seen_keys: set[tuple[str, str, str]] = set()
        for cell in self.cells:
            business_key = (
                cell.factory_code.strip().upper(),
                cell.order_month.strip(),
                cell.pack.strip().upper(),
            )
            if business_key in seen_keys:
                raise ValueError("状态覆盖批量操作中存在重复的业务单元格。")
            seen_keys.add(business_key)
        return self
