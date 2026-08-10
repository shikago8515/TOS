from __future__ import annotations

from decimal import Decimal

from pydantic import BaseModel, Field


MONTH_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])$"


class AllStylePayload(BaseModel):
    pack: str = Field(min_length=1, max_length=64)
    season: str = Field(min_length=1, max_length=96)
    working_number: str = Field(min_length=1, max_length=128)
    factory_code: str = Field(min_length=1, max_length=64)
    factory_name: str = Field(min_length=1, max_length=255)
    merch: str = Field(min_length=1, max_length=128)
    fc_month: str | None = Field(default=None, pattern=MONTH_PATTERN)
    fc_quantity: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)


class AllStyleBatchItem(AllStylePayload):
    id: int | None = Field(default=None, ge=1)


class AllStyleBatchPayload(BaseModel):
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
    upserts: list[FactoryCapacityBatchItem] = Field(default_factory=list, max_length=500)
    delete_ids: list[int] = Field(default_factory=list, max_length=500)


class StatusOverridePayload(BaseModel):
    factory_code: str = Field(min_length=1, max_length=64)
    order_month: str = Field(pattern=MONTH_PATTERN)
    pack: str = Field(min_length=1, max_length=64)
    status: str = Field(pattern=r"^[YN]$")


class StatusOverrideBatchPayload(BaseModel):
    items: list[StatusOverridePayload] = Field(min_length=1, max_length=5000)
