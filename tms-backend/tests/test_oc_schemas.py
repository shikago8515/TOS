from __future__ import annotations

import unittest

from pydantic import ValidationError

from api.oc_schemas import FactoryPayload, FactoryStatusPayload, FactoryUpdatePayload


class OcSchemaTests(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
