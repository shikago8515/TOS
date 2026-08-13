from __future__ import annotations

import hashlib
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook
from pypdf import PdfWriter

from modules.jessca_agent.inspection import InputBoundaryError, inspect_jessca_inputs
from modules.jessca_agent.schemas import StoredInput


class JesscaAgentInspectionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.run_inputs_dir = Path(self.temp_dir.name) / "run" / "inputs"
        self.run_inputs_dir.mkdir(parents=True)
        self.valid_inputs = (
            self._create_workbook("invoice", "invoice.xlsx", ["PO", "ARTICLE", "STYLE"], ["PO-SECRET-001", "A-001", "S-001"]),
            self._create_workbook("reference", "reference.xlsx", ["Article No.", "Style No.", "Price"], ["A-001", "S-001", "12.50"]),
            self._create_pdf("tc_invoice", "tc-invoice.pdf"),
        )
        self.invoice_only = (self.valid_inputs[0],)
        outside_path = Path(self.temp_dir.name) / "outside.xlsx"
        outside_path.write_bytes(b"not trusted")
        self.outside_input = self._stored_input("invoice", "outside.xlsx", outside_path)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_inspection_reports_sanitized_metadata_without_cell_values(self) -> None:
        inspection = inspect_jessca_inputs("input-set-1", self.valid_inputs, self.run_inputs_dir)

        self.assertEqual(inspection.missing_inputs, ())
        self.assertEqual([file.role for file in inspection.files], ["invoice", "reference", "tc_invoice"])
        serialized = inspection.model_dump_json()
        self.assertIn("Article No.", serialized)
        self.assertNotIn("PO-SECRET-001", serialized)

    def test_inspection_blocks_missing_reference(self) -> None:
        inspection = inspect_jessca_inputs("input-set-2", self.invoice_only, self.run_inputs_dir)

        self.assertEqual(inspection.missing_inputs, ("reference",))

    def test_inspection_rejects_path_outside_run_directory(self) -> None:
        with self.assertRaises(InputBoundaryError):
            inspect_jessca_inputs("input-set-3", [self.outside_input], self.run_inputs_dir)

    def test_xls_reports_safe_metadata_without_using_a_second_workbook_parser(self) -> None:
        legacy_path = self.run_inputs_dir / "legacy-invoice.xls"
        legacy_path.write_bytes(b"legacy workbook placeholder")
        legacy_input = self._stored_input("invoice", "legacy-invoice.xls", legacy_path)

        inspection = inspect_jessca_inputs("input-set-4", [legacy_input], self.run_inputs_dir)

        inspected = inspection.files[0]
        self.assertEqual(inspected.extension, ".xls")
        self.assertEqual(inspected.sheet_names, ())
        self.assertEqual(inspected.candidate_headers, ())

    def _create_workbook(
        self,
        role: str,
        name: str,
        header_row: list[str],
        data_row: list[str],
    ) -> StoredInput:
        path = self.run_inputs_dir / name
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.append(header_row)
        worksheet.append(data_row)
        workbook.save(path)
        workbook.close()
        return self._stored_input(role, name, path)

    def _create_pdf(self, role: str, name: str) -> StoredInput:
        path = self.run_inputs_dir / name
        writer = PdfWriter()
        writer.add_blank_page(width=72, height=72)
        with path.open("wb") as handle:
            writer.write(handle)
        return self._stored_input(role, name, path)

    @staticmethod
    def _stored_input(role: str, name: str, path: Path) -> StoredInput:
        return StoredInput(
            input_id=f"{role}-1",
            role=role,
            original_name=name,
            stored_path=path,
            size_bytes=path.stat().st_size,
            sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
        )


if __name__ == "__main__":
    unittest.main()
