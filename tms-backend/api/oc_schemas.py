from __future__ import annotations

from decimal import Decimal

from pydantic import BaseModel, Field, field_validator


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
    fc_month: str = Field(pattern=MONTH_PATTERN)
    fc_quantity: Decimal = Field(ge=0, max_digits=18, decimal_places=2)


class FactoryCapacityPayload(BaseModel):
    factory_code: str = Field(min_length=1, max_length=64)
    factory_name: str = Field(min_length=1, max_length=255)
    capacity_month: str = Field(pattern=MONTH_PATTERN)
    capacity_value: Decimal = Field(ge=0, max_digits=18, decimal_places=2)


class StatusOverridePayload(BaseModel):
    factory_code: str = Field(min_length=1, max_length=64)
    order_month: str = Field(pattern=MONTH_PATTERN)
    pack: str = Field(min_length=1, max_length=64)
    status: str = Field(pattern=r"^[YN]$")
