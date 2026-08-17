from __future__ import annotations

import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import xlrd


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.tos_agent.file_intelligence import (  # noqa: E402
    FileObservation,
    classify_attachments,
    inspect_excel_structure,
    inspect_pdf_document_type,
)
from tests.tos_agent_fixture_factory import TosAgentFixtureFactory  # noqa: E402


class TosAgentFileIntelligenceTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temporary_directory = tempfile.TemporaryDirectory()
        self._factory = TosAgentFixtureFactory(Path(self._temporary_directory.name))

    def tearDown(self) -> None:
        self._temporary_directory.cleanup()

    def test_excel_invoice_headers_are_classified_as_invoice(self) -> None:
        attachment = self._factory.save_excel(
            "commercial-invoice.xlsx",
            {"Invoice": ("Invoice No", "Invoice Date", "Amount")},
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("invoice", result.document_type)
        self.assertGreaterEqual(result.confidence, 0.8)
        self.assertIn("invoice", result.evidence)
        self.assertEqual((), result.warnings)

    def test_excel_reference_headers_are_classified_as_reference(self) -> None:
        attachment = self._factory.save_excel(
            "reference.xlsx",
            {"Reference": ("Article No", "Style No", "Price")},
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("reference", result.document_type)
        self.assertGreaterEqual(result.confidence, 0.8)
        self.assertIn("reference", result.evidence)

    def test_legacy_xls_invoice_headers_are_classified_as_invoice(self) -> None:
        attachment, workbook = self._factory.save_fake_xls(
            "legacy-invoice.xls",
            {"CUSTOMER-SECRET": (("Invoice No", "Invoice Date", "Amount"),)},
        )

        with patch("xlrd.open_workbook", return_value=workbook):
            result = classify_attachments((attachment,))[0]

        self.assertEqual("invoice", result.document_type)
        self.assertTrue(workbook.released)

    def test_real_legacy_invoice_aliases_are_classified_without_leaking_headers(self) -> None:
        rows = (
            ("Inv No.:", "Date:", "Unit Price(PC)", "Total", "Final Total"),
            ("SECRET-CELL-VALUE",),
        )
        attachment, inspection_workbook = self._factory.save_fake_xls(
            "SECRET-REAL-INVOICE.xls",
            {"SECRET-SHEET": rows},
        )
        _, classification_workbook = self._factory.save_fake_xls(
            "SECRET-REAL-INVOICE.xls",
            {"SECRET-SHEET": rows},
        )

        with patch("xlrd.open_workbook", return_value=inspection_workbook):
            observation = inspect_excel_structure(attachment)
        with patch("xlrd.open_workbook", return_value=classification_workbook):
            result = classify_attachments((attachment,))[0]

        self.assertEqual(("invoice no", "invoice date", "amount"), observation.candidate_headers)
        self.assertNotIn("SECRET", str(observation.as_safe_mapping()))
        self.assertEqual("invoice", result.document_type)
        self.assertEqual(1.0, result.confidence)
        self.assertEqual(("invoice",), result.evidence)
        self.assertEqual((), result.warnings)
        self.assertTrue(inspection_workbook.released)
        self.assertTrue(classification_workbook.released)

    def test_partial_legacy_invoice_aliases_remain_unknown(self) -> None:
        attachment, workbook = self._factory.save_fake_xls(
            "partial-legacy-invoice.xls",
            {"Invoice": (("Date:", "Total"),)},
        )

        with patch("xlrd.open_workbook", return_value=workbook):
            result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertEqual(0.0, result.confidence)
        self.assertEqual(("受控文档证据不足，无法确定类型",), result.warnings)
        self.assertTrue(workbook.released)

    def test_legacy_xls_reference_headers_are_classified_as_reference(self) -> None:
        attachment, workbook = self._factory.save_fake_xls(
            "legacy-reference.xls",
            {"SHEET-SECRET": (("Article No", "Style No", "Price"),)},
        )

        with patch("xlrd.open_workbook", return_value=workbook):
            result = classify_attachments((attachment,))[0]

        self.assertEqual("reference", result.document_type)
        self.assertTrue(workbook.released)

    def test_damaged_legacy_xls_returns_fixed_warning(self) -> None:
        attachment = self._factory.save_bytes("damaged-secret.xls", b"not-an-xls")

        with patch(
            "xlrd.open_workbook",
            side_effect=xlrd.XLRDError("SECRET-INTERNAL-PARSER-DETAIL"),
        ):
            result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertEqual(("无法读取 Excel 安全结构信息",), result.warnings)
        self.assertNotIn("SECRET", " ".join(result.warnings))

    def test_legacy_xls_observation_is_bounded_and_sanitized(self) -> None:
        first_sheet_rows = (
            tuple([""] * 100 + ["Invoice No"]),
            *(tuple() for _ in range(19)),
            ("Invoice No", "Invoice Date", "Amount"),
        )
        sheets: dict[str, tuple[tuple[object, ...], ...]] = {
            "SHEET-SECRET-1": first_sheet_rows,
            **{f"SHEET-SECRET-{index}": (tuple(),) for index in range(2, 11)},
            "SHEET-SECRET-11": (("Article No", "Style No", "Price"),),
        }
        attachment, workbook = self._factory.save_fake_xls("SECRET-NAME.xls", sheets)

        with patch("xlrd.open_workbook", return_value=workbook):
            observation = inspect_excel_structure(attachment)

        self.assertEqual(10, len(observation.sheet_names))
        self.assertEqual((), observation.candidate_headers)
        self.assertNotIn("SECRET", str(observation.as_safe_mapping()))
        self.assertTrue(workbook.released)

    def test_packing_list_is_not_classified_as_tc_invoice(self) -> None:
        attachment = self._factory.save_pdf(
            "packing-list.pdf",
            ("PACKING LIST", "CARTON NO", "GROSS WEIGHT", "NET WEIGHT"),
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("packing_list", result.document_type)
        self.assertGreaterEqual(result.confidence, 0.8)
        self.assertNotIn("tc_invoice", result.evidence)

    def test_tax_invoice_markers_are_classified_as_tc_invoice(self) -> None:
        attachment = self._factory.save_pdf(
            "tc-invoice.pdf",
            ("TAX INVOICE", "INVOICE NO", "TOTAL AMOUNT"),
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("tc_invoice", result.document_type)
        self.assertGreaterEqual(result.confidence, 0.8)
        self.assertIn("tc_invoice", result.evidence)

    def test_unrecognized_attachment_returns_unknown_with_warning(self) -> None:
        attachment = self._factory.save_pdf("delivery-note.pdf", ("DELIVERY NOTE", "SHIPMENT"))

        result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertEqual(0.0, result.confidence)
        self.assertTrue(result.warnings)

    def test_conflicting_evidence_returns_unknown(self) -> None:
        attachment = self._factory.save_excel(
            "mixed.xlsx",
            {
                "Invoice": ("Invoice No", "Invoice Date", "Amount"),
                "Packing": ("Carton", "Gross Weight", "Net Weight"),
            },
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertTrue(result.warnings)

    def test_invoice_with_explicit_packing_list_signal_returns_unknown(self) -> None:
        attachment = self._factory.save_excel(
            "invoice-with-packing-signal.xlsx",
            {
                "Invoice": (
                    "Invoice No",
                    "Invoice Date",
                    "Amount",
                    "Packing List",
                    "Carton No",
                ),
            },
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertTrue(any("受控文档证据冲突" in warning for warning in result.warnings))

    def test_invoice_with_shared_reference_columns_remains_invoice(self) -> None:
        attachment = self._factory.save_excel(
            "invoice-with-style-price.xlsx",
            {"Invoice": ("Invoice No", "Invoice Date", "Amount", "Style No", "Price")},
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("invoice", result.document_type)

    def test_incomplete_packing_list_evidence_returns_unknown(self) -> None:
        attachment = self._factory.save_pdf(
            "incomplete-packing-list.pdf",
            ("PACKING LIST", "CARTON NO", "GROSS WEIGHT"),
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertTrue(result.warnings)

    def test_packing_list_signal_blocks_tc_invoice_classification(self) -> None:
        attachment = self._factory.save_pdf(
            "mixed-document.pdf",
            ("PACKING LIST", "CARTON NO", "TAX INVOICE", "INVOICE NO", "TOTAL AMOUNT"),
        )

        result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertTrue(result.warnings)

    def test_excel_observation_is_bounded_and_does_not_expose_cell_values_or_paths(self) -> None:
        attachment = self._factory.save_excel(
            "bounded.xlsx",
            {f"Sheet-{index}": ("Invoice No", "Invoice Date", "Amount") for index in range(12)},
            secret_value="CUSTOMER-SECRET-7788",
        )

        observation = inspect_excel_structure(attachment)
        serialized = observation.as_safe_mapping()

        self.assertIsInstance(observation, FileObservation)
        self.assertEqual(10, len(observation.sheet_names))
        self.assertLessEqual(len(observation.candidate_headers), 20)
        self.assertNotIn("CUSTOMER-SECRET-7788", str(serialized))
        self.assertNotIn(str(attachment.stored_path), str(serialized))

    def test_excel_observation_does_not_expose_filename_or_sheet_title_text(self) -> None:
        attachment = self._factory.save_excel(
            "CUSTOMER-SECRET-7788.xlsx",
            {"SHEET-SECRET-7788": ("Invoice No", "Invoice Date", "Amount")},
        )

        serialized = str(inspect_excel_structure(attachment).as_safe_mapping())

        self.assertNotIn("CUSTOMER-SECRET-7788", serialized)
        self.assertNotIn("SHEET-SECRET-7788", serialized)

    def test_pdf_observation_returns_only_controlled_markers(self) -> None:
        attachment = self._factory.save_pdf(
            "controlled.pdf",
            ("PACKING LIST", "CARTON NO", "CUSTOMER-SECRET-7788"),
        )

        observation = inspect_pdf_document_type(attachment)

        self.assertEqual(("packing list", "carton"), observation.text_markers)
        self.assertNotIn("CUSTOMER-SECRET-7788", str(observation.as_safe_mapping()))

    def test_pdf_fourth_page_markers_are_ignored(self) -> None:
        attachment = self._factory.save_pdf_pages(
            "four-pages.pdf",
            (
                ("TAX INVOICE", "INVOICE NO", "TOTAL AMOUNT"),
                ("SECOND PAGE",),
                ("THIRD PAGE",),
                ("PACKING LIST", "CARTON NO", "GROSS WEIGHT", "NET WEIGHT"),
            ),
        )

        observation = inspect_pdf_document_type(attachment)
        result = classify_attachments((attachment,))[0]

        self.assertNotIn("packing list", observation.text_markers)
        self.assertEqual("tc_invoice", result.document_type)

    def test_pdf_content_stream_over_limit_returns_controlled_warning(self) -> None:
        attachment = self._factory.save_pdf(
            "large-content-stream.pdf",
            ("X" * 70_000,),
        )

        observation = inspect_pdf_document_type(attachment)

        self.assertEqual(("PDF 内容流超出受控检查上限",), observation.warnings)
        self.assertEqual((), observation.text_markers)

    def test_damaged_pdf_returns_unknown_without_parser_details(self) -> None:
        attachment = self._factory.save_bytes("damaged.pdf", b"not-a-pdf")

        result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertTrue(result.warnings)
        self.assertNotIn(str(attachment.stored_path), " ".join(result.warnings))

    def test_oversized_attachment_returns_unknown_without_parsing(self) -> None:
        attachment = self._factory.save_bytes("oversized.pdf", b"%PDF-1.4")
        with attachment.stored_path.open("r+b") as handle:
            handle.truncate(25 * 1024 * 1024 + 1)

        result = classify_attachments((attachment,))[0]

        self.assertEqual("unknown", result.document_type)
        self.assertTrue(result.warnings)

    def test_twenty_small_attachments_are_classified_within_five_seconds(self) -> None:
        attachments = tuple(
            self._factory.save_pdf(
                f"attachment-{index}.pdf",
                ("PACKING LIST", "CARTON NO", "GROSS WEIGHT", "NET WEIGHT"),
            )
            for index in range(20)
        )

        started_at = time.perf_counter()
        results = classify_attachments(attachments)
        elapsed_seconds = time.perf_counter() - started_at

        self.assertEqual(20, len(results))
        self.assertTrue(all(result.document_type == "packing_list" for result in results))
        self.assertLess(elapsed_seconds, 5.0, f"20 attachments took {elapsed_seconds:.3f}s")


if __name__ == "__main__":
    unittest.main()
