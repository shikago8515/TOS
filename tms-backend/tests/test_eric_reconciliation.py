from __future__ import annotations

import importlib
import unittest

from modules.eric_module import EricModule


class EricReconciliationTests(unittest.TestCase):
    def test_conflict_and_quantity_rows_match_the_public_facade(self) -> None:
        reconciliation = importlib.import_module("modules.eric_reconciliation")
        final_data = {
            "records": [
                {"PO Number1": "123", "Working Number": "STYLE-1", "Shipment Mode": "Ocean"},
                {"PO Number1": "123", "Working Number": "STYLE-1", "Shipment Mode": "Air"},
            ]
        }
        key = ("0000000123", "STYLE-1")
        resolution = reconciliation.build_final_shipment_mode_index(final_data)[key]
        self.assertEqual(resolution.status, "conflict")
        self.assertEqual(resolution.diagnostic, "运输方式冲突：Air / Ocean")

        quantity_key = ("0000000123", "STYLE-1", "M")
        rows = reconciliation.build_size_check_rows(
            {quantity_key: 5},
            {quantity_key: 3},
            [quantity_key],
        )
        self.assertEqual(rows, [[
            "0000000123", "STYLE-1", "M", 5, 3, 2,
            reconciliation.CHECK_QTY_DIFF,
        ]])
        self.assertEqual(
            EricModule().build_size_check_rows(
                {quantity_key: 5}, {quantity_key: 3}, [quantity_key]
            ),
            rows,
        )
