from __future__ import annotations

import unittest
from datetime import datetime, timezone

from pydantic import ValidationError

from api.oc_schemas import (
    AllStyleBatchCreate,
    AllStyleBatchRequest,
    AllStyleBatchUpdate,
    AllStylePayload,
    BatchDeleteItem,
    FactoryCapacityBatchCreate,
    FactoryCapacityBatchRequest,
    FactoryCapacityPayload,
    FactoryPayload,
    FactoryStatusPayload,
    FactoryUpdatePayload,
)


class OcSchemaTests(unittest.TestCase):
    def setUp(self) -> None:
        self.base_style = {
            "pack": "SS26",
            "season": "Spring",
            "working_number": "W-001",
            "factory_code": "F001",
            "factory_name": "Untrusted Name",
            "merch": "Amy",
        }

    def test_factory_payload_normalizes_code_and_name(self) -> None:
        payload = FactoryPayload(factory_code=" 1l8006 ", factory_name=" DDSLT ")

        self.assertEqual(payload.factory_code, "1L8006")
        self.assertEqual(payload.factory_name, "DDSLT")

    def test_factory_update_payload_trims_name(self) -> None:
        payload = FactoryUpdatePayload(factory_name=" VENT ")

        self.assertEqual(payload.factory_name, "VENT")

    def test_factory_payload_rejects_whitespace_only_values(self) -> None:
        with self.assertRaises(ValidationError):
            FactoryPayload(factory_code="   ", factory_name="   ")

    def test_factory_status_payload_requires_boolean(self) -> None:
        payload = FactoryStatusPayload(is_active=False)

        self.assertFalse(payload.is_active)

    def test_all_style_allows_both_forecast_fields_empty(self) -> None:
        payload = AllStylePayload(
            **self.base_style,
            fc_month=None,
            fc_quantity=None,
        )

        self.assertIsNone(payload.fc_month)
        self.assertIsNone(payload.fc_quantity)

    def test_all_style_rejects_half_complete_forecast(self) -> None:
        with self.assertRaises(ValidationError):
            AllStylePayload(
                **self.base_style,
                fc_month="2026-09",
                fc_quantity=None,
            )

    def test_factory_capacity_requires_non_negative_oc(self) -> None:
        with self.assertRaises(ValidationError):
            FactoryCapacityPayload(
                factory_code="F001",
                factory_name="Untrusted Name",
                capacity_month="2026-09",
                capacity_value=-1,
            )

    def test_batch_requests_use_concrete_items_and_accept_1000_operations(self) -> None:
        values = AllStylePayload(
            **self.base_style,
            fc_month=None,
            fc_quantity=None,
        )
        expected_updated_at = datetime(2026, 8, 10, tzinfo=timezone.utc)
        request = AllStyleBatchRequest(
            creates=[AllStyleBatchCreate(values=values) for _ in range(998)],
            updates=[
                AllStyleBatchUpdate(
                    id=1,
                    expected_updated_at=expected_updated_at,
                    values=values,
                )
            ],
            deletes=[BatchDeleteItem(id=2, expected_updated_at=expected_updated_at)],
        )

        self.assertEqual(len(request.creates), 998)
        self.assertIsInstance(request.creates[0], AllStyleBatchCreate)
        self.assertIsInstance(request.updates[0], AllStyleBatchUpdate)
        self.assertIsInstance(request.deletes[0], BatchDeleteItem)

    def test_batch_requests_reject_more_than_1000_operations(self) -> None:
        values = FactoryCapacityPayload(
            factory_code="F001",
            factory_name="Untrusted Name",
            capacity_month="2026-09",
            capacity_value=100,
        )

        with self.assertRaises(ValidationError):
            FactoryCapacityBatchRequest(
                creates=[FactoryCapacityBatchCreate(values=values) for _ in range(1001)]
            )


if __name__ == "__main__":
    unittest.main()
