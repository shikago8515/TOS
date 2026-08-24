from __future__ import annotations

import importlib
import unittest

from modules.eric_module import EricModule


class EricYticParserTests(unittest.TestCase):
    def test_block_status_and_ship_mode_rules_match_the_facade(self) -> None:
        parser = importlib.import_module("modules.eric_ytic_parser")
        rows = [
            ["header"],
            ["123"],
            ["detail"],
            ["456"],
            ["detail"],
        ]

        self.assertEqual(parser.find_ytic_blocks(rows), [(1, 3), (3, 5)])
        self.assertEqual(parser.status_for_quantities(5, 5), parser.CHECK_OK)
        self.assertEqual(parser.status_for_quantities(None, 5), parser.CHECK_YTIC_ONLY)
        self.assertEqual(parser.status_for_quantities(5, None), parser.CHECK_FINAL_ONLY)
        self.assertEqual(parser.status_for_quantities(5, 3), parser.CHECK_QTY_DIFF)
        self.assertEqual(parser.normalize_ship_mode("BY COURIER", "Germany"), "Ocean")
        self.assertEqual(parser.normalize_ship_mode("BY COURIER", "Peru"), "Air Express")
        self.assertEqual(EricModule.normalize_ship_mode("BY COURIER", "Germany"), "Ocean")


if __name__ == "__main__":
    unittest.main()
