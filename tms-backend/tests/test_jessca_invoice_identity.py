import unittest

from modules.jessca_invoice_identity import (
    build_invoice_identity_candidate,
    resolve_invoice_identities,
)


class InvoiceIdentityCandidateTests(unittest.TestCase):
    def test_candidate_normalizes_filename_number_and_reports_internal_mismatch(self):
        candidate = build_invoice_identity_candidate(
            side="FTY",
            source_file="FTY INV 10_08_26_1014.xls",
            internal_numbers=["10-08-26-1020"],
            business_keys=[("0902758178", "LH1934", "RC2616OW002")],
        )

        self.assertEqual(candidate.internal_numbers, ("10-08-26-1020",))
        self.assertEqual(candidate.filename_numbers, ("10-08-26-1014",))
        self.assertEqual(
            candidate.diagnostics,
            (
                "FTY 文件名与表内 Invoice Number 不一致："
                "文件名=10-08-26-1014；表内=10-08-26-1020",
            ),
        )

    def test_candidate_normalizes_common_filename_separators(self):
        fixtures = (
            ("TC Invoice 10-08-26-1014.pdf", "10-08-26-1014"),
            ("TC Invoice 10_08_26_1014.pdf", "10-08-26-1014"),
            ("TC Invoice 10.08.26.1014.pdf", "10-08-26-1014"),
            ("TC Invoice 10 08 26 1014.pdf", "10-08-26-1014"),
        )

        for source_file, expected in fixtures:
            with self.subTest(source_file=source_file):
                candidate = build_invoice_identity_candidate(
                    side="TC",
                    source_file=source_file,
                    internal_numbers=[expected],
                    business_keys=[],
                )
                self.assertEqual(candidate.filename_numbers, (expected,))
                self.assertEqual(candidate.diagnostics, ())

    def test_candidate_reports_missing_internal_number(self):
        candidate = build_invoice_identity_candidate(
            side="TC",
            source_file="TC Invoice 10-08-26-1014.pdf",
            internal_numbers=[],
            business_keys=[],
        )

        self.assertEqual(candidate.usable_internal_number, "")
        self.assertEqual(candidate.diagnostics, ("TC 表内 Invoice Number 缺失",))

    def test_candidate_rejects_multiple_internal_and_filename_numbers(self):
        candidate = build_invoice_identity_candidate(
            side="FTY",
            source_file="FTY 10-08-26-1014 revised 10-08-26-1015.xls",
            internal_numbers=["10-08-26-1020", "10-08-26-1021"],
            business_keys=[],
        )

        self.assertEqual(candidate.usable_internal_number, "")
        self.assertEqual(candidate.usable_filename_number, "")
        self.assertEqual(
            candidate.diagnostics,
            (
                "FTY 表内 Invoice Number 不唯一：10-08-26-1020、10-08-26-1021",
                "FTY 文件名 Invoice Number 不唯一：10-08-26-1014、10-08-26-1015",
            ),
        )

    def test_candidate_business_fingerprint_is_complete_order_independent_multiset(self):
        candidate = build_invoice_identity_candidate(
            side="FTY",
            source_file="invoice.xls",
            internal_numbers=["INV-1"],
            business_keys=[
                (" PO-2 ", "art-2", "style-2"),
                ("PO-1", "ART-1", "STYLE-1"),
                ("PO-1", "ART-1", "STYLE-1"),
            ],
        )

        self.assertEqual(
            candidate.business_fingerprint,
            (
                ("PO-1", "ART-1", "STYLE-1"),
                ("PO-1", "ART-1", "STYLE-1"),
                ("PO-2", "ART-2", "STYLE-2"),
            ),
        )

        incomplete = build_invoice_identity_candidate(
            side="TC",
            source_file="invoice.pdf",
            internal_numbers=["INV-2"],
            business_keys=[("PO-1", "", "STYLE-1")],
        )
        self.assertEqual(incomplete.business_fingerprint, ())


class InvoiceIdentityResolverTests(unittest.TestCase):
    @staticmethod
    def _candidate(
        side: str,
        source_file: str,
        internal_number: str,
        business_keys=(),
    ):
        return build_invoice_identity_candidate(
            side=side,
            source_file=source_file,
            internal_numbers=[internal_number] if internal_number else [],
            business_keys=business_keys,
        )

    def test_resolver_uses_unique_filename_after_internal_numbers_differ(self):
        fty = self._candidate(
            "FTY",
            "FTY INV 10-08-26-1014.xls",
            "10-08-26-1020",
        )
        tc = self._candidate(
            "TC",
            "TC Invoice 10-08-26-1014.pdf",
            "10-08-26-1014",
        )

        resolution = resolve_invoice_identities([fty], [tc])

        self.assertEqual(len(resolution.groups), 1)
        group = resolution.groups[0]
        self.assertEqual(group.match_basis, "filename_number")
        self.assertEqual(group.match_value, "10-08-26-1014")
        self.assertEqual(tuple(item.source_file for item in group.fty_candidates), (fty.source_file,))
        self.assertEqual(tuple(item.source_file for item in group.tc_candidates), (tc.source_file,))
        self.assertIn(
            "配组依据：文件名 Invoice Number=10-08-26-1014",
            group.diagnostics,
        )
        self.assertIn(
            "FTY/TC 表内 Invoice Number 不一致：FTY=10-08-26-1020；TC=10-08-26-1014",
            group.diagnostics,
        )

    def test_resolver_uses_unique_complete_business_fingerprint_as_last_fallback(self):
        business_keys = [("0902758178", "LH1934", "RC2616OW002")]
        fty = self._candidate("FTY", "factory.xls", "10-08-26-1020", business_keys)
        tc = self._candidate("TC", "tc.pdf", "10-08-26-1014", business_keys)

        resolution = resolve_invoice_identities([fty], [tc])

        self.assertEqual(len(resolution.groups), 1)
        group = resolution.groups[0]
        self.assertEqual(group.match_basis, "business_fingerprint")
        self.assertEqual(group.match_value, "PO+Article+Style")
        self.assertIn("配组依据：唯一业务指纹 PO+Article+Style", group.diagnostics)

    def test_resolver_rejects_duplicate_business_fingerprint_candidates(self):
        business_keys = [("PO-1", "ART-1", "STYLE-1")]
        fty_candidates = [
            self._candidate("FTY", "factory-a.xls", "FTY-A", business_keys),
            self._candidate("FTY", "factory-b.xls", "FTY-B", business_keys),
        ]
        tc_candidates = [self._candidate("TC", "tc.pdf", "TC-A", business_keys)]

        resolution = resolve_invoice_identities(fty_candidates, tc_candidates)

        self.assertEqual(len(resolution.groups), 3)
        self.assertTrue(all(group.match_basis == "unmatched" for group in resolution.groups))
        self.assertTrue(
            all(
                "业务指纹候选不唯一" in "；".join(group.diagnostics)
                for group in resolution.groups
            )
        )

    def test_resolver_rejects_filename_bundle_with_conflicting_internal_numbers(self):
        fty_candidates = [
            self._candidate(
                "FTY",
                "FTY 10-08-26-1014.xls",
                "10-08-26-1020",
            )
        ]
        tc_candidates = [
            self._candidate(
                "TC",
                "TC 10-08-26-1014 A.pdf",
                "10-08-26-1014",
            ),
            self._candidate(
                "TC",
                "TC 10-08-26-1014 B.pdf",
                "10-08-26-1015",
            ),
        ]

        resolution = resolve_invoice_identities(fty_candidates, tc_candidates)

        self.assertEqual(len(resolution.groups), 3)
        self.assertTrue(all(group.match_basis == "unmatched" for group in resolution.groups))
        self.assertTrue(
            all(
                "文件名 Invoice Number=10-08-26-1014 候选存在冲突表内号"
                in "；".join(group.diagnostics)
                for group in resolution.groups
            )
        )

    def test_resolver_supports_split_files_with_same_internal_number(self):
        fty_candidates = [
            self._candidate("FTY", "factory-part-a.xls", "INV-1"),
            self._candidate("FTY", "factory-part-b.xls", "INV-1"),
        ]
        tc_candidates = [self._candidate("TC", "tc.pdf", "INV-1")]

        resolution = resolve_invoice_identities(fty_candidates, tc_candidates)

        self.assertEqual(len(resolution.groups), 1)
        group = resolution.groups[0]
        self.assertEqual(group.match_basis, "internal_number")
        self.assertEqual(group.match_value, "INV-1")
        self.assertEqual(len(group.fty_candidates), 2)
        self.assertEqual(len(group.tc_candidates), 1)
        self.assertEqual(group.diagnostics, ())

    def test_resolution_accounts_for_every_source_file_once(self):
        business_keys = [("PO-2", "ART-2", "STYLE-2")]
        fty_candidates = [
            self._candidate("FTY", "factory-exact.xls", "INV-1"),
            self._candidate("FTY", "factory-business.xls", "FTY-2", business_keys),
            self._candidate("FTY", "factory-only.xls", "FTY-3"),
        ]
        tc_candidates = [
            self._candidate("TC", "tc-exact.pdf", "INV-1"),
            self._candidate("TC", "tc-business.pdf", "TC-2", business_keys),
            self._candidate("TC", "tc-only.pdf", "TC-3"),
        ]

        resolution = resolve_invoice_identities(fty_candidates, tc_candidates)

        resolved_fty_files = [
            candidate.source_file
            for group in resolution.groups
            for candidate in group.fty_candidates
        ]
        resolved_tc_files = [
            candidate.source_file
            for group in resolution.groups
            for candidate in group.tc_candidates
        ]
        self.assertEqual(
            resolved_fty_files,
            ["factory-exact.xls", "factory-business.xls", "factory-only.xls"],
        )
        self.assertCountEqual(
            resolved_tc_files,
            ["tc-exact.pdf", "tc-business.pdf", "tc-only.pdf"],
        )
        self.assertEqual(len(resolved_fty_files), len(set(resolved_fty_files)))
        self.assertEqual(len(resolved_tc_files), len(set(resolved_tc_files)))


if __name__ == "__main__":
    unittest.main()
