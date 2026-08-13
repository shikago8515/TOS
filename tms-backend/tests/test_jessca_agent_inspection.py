from __future__ import annotations

import contextlib
import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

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

    def test_inspection_skips_secret_title_before_real_header_row(self) -> None:
        workbook_input = self._create_workbook_rows(
            "reference",
            "title-then-header.xlsx",
            [
                ["CUSTOMER-SECRET-7788"],
                ["Article No.", "Style No.", "Price"],
                ["A-001", "S-001", "12.50"],
            ],
        )

        inspection = inspect_jessca_inputs("input-set-5", [workbook_input], self.run_inputs_dir)

        self.assertEqual(inspection.files[0].candidate_headers, ("Article No.", "Style No.", "Price"))
        self.assertNotIn("CUSTOMER-SECRET-7788", inspection.model_dump_json())

    def test_inspection_does_not_expose_unrecognized_workbook_rows(self) -> None:
        workbook_input = self._create_workbook_rows(
            "invoice",
            "no-header.xlsx",
            [["PO-SECRET-001"], ["CUSTOMER-7788"], ["12.50"]],
        )

        inspection = inspect_jessca_inputs("input-set-6", [workbook_input], self.run_inputs_dir)

        self.assertEqual(inspection.files[0].candidate_headers, ())
        self.assertNotIn("PO-SECRET-001", inspection.model_dump_json())
        self.assertNotIn("CUSTOMER-7788", inspection.model_dump_json())

    def test_missing_stored_file_raises_sanitized_boundary_error(self) -> None:
        missing_path = self.run_inputs_dir / "missing.xlsx"
        missing_input = StoredInput(
            input_id="invoice-missing",
            role="invoice",
            original_name="missing.xlsx",
            stored_path=missing_path,
            size_bytes=0,
            sha256="0" * 64,
        )

        with self.assertRaisesRegex(InputBoundaryError, "输入文件不可用") as raised:
            inspect_jessca_inputs("input-set-7", [missing_input], self.run_inputs_dir)

        self.assertNotIn(str(missing_path), str(raised.exception))

    def test_damaged_xlsx_and_pdf_return_fixed_sanitized_warnings(self) -> None:
        damaged_xlsx = self.run_inputs_dir / "damaged.xlsx"
        damaged_pdf = self.run_inputs_dir / "damaged.pdf"
        damaged_xlsx.write_bytes(b"not a zip file")
        damaged_pdf.write_bytes(b"not a pdf file")

        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            inspection = inspect_jessca_inputs(
                "input-set-8",
                [
                    self._stored_input("invoice", "damaged.xlsx", damaged_xlsx),
                    self._stored_input("tc_invoice", "damaged.pdf", damaged_pdf),
                ],
                self.run_inputs_dir,
            )

        warnings = inspection.model_dump_json()
        self.assertIn("无法读取 Excel 安全元数据。", warnings)
        self.assertIn("无法读取 PDF 页数。", warnings)
        self.assertNotIn(str(damaged_xlsx), warnings)
        self.assertNotIn(str(damaged_pdf), warnings)
        self.assertEqual(stderr.getvalue(), "")

    def test_missing_trusted_inputs_directory_raises_sanitized_boundary_error(self) -> None:
        missing_directory = self.run_inputs_dir.parent / "missing-inputs"

        with self.assertRaisesRegex(InputBoundaryError, "输入目录不可用") as raised:
            inspect_jessca_inputs("input-set-9", [], missing_directory)

        self.assertNotIn(str(missing_directory), str(raised.exception))

    def test_valid_zip_with_damaged_workbook_xml_returns_fixed_warning(self) -> None:
        damaged_path = self.run_inputs_dir / "damaged-workbook.xml.xlsx"
        with ZipFile(damaged_path, "w", compression=ZIP_DEFLATED) as archive:
            archive.writestr("[Content_Types].xml", "<Types></Types>")
            archive.writestr("xl/workbook.xml", "<workbook><broken>")

        inspection = inspect_jessca_inputs(
            "input-set-10",
            [self._stored_input("invoice", "damaged-workbook.xml.xlsx", damaged_path)],
            self.run_inputs_dir,
        )

        serialized = inspection.model_dump_json()
        self.assertIn("无法读取 Excel 安全元数据。", serialized)
        self.assertNotIn(str(damaged_path), serialized)
        self.assertNotIn("XMLSyntaxError", serialized)
        self.assertNotIn("lxml", serialized)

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

    def _create_workbook_rows(self, role: str, name: str, rows: list[list[str]]) -> StoredInput:
        path = self.run_inputs_dir / name
        workbook = Workbook()
        worksheet = workbook.active
        for row in rows:
            worksheet.append(row)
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
