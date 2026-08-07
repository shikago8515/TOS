from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

import openpyxl

from modules.excel_smart_dispatch.audit import (
    ExcelSmartReplaySample,
    download_upload_backup_replay_samples,
    evaluate_replay_samples,
    filter_replay_samples_by_report_status,
    load_replay_samples_from_csv,
    normalize_upload_backup_role_id,
    parse_upload_backup_object_key,
    summarize_replay_report,
    write_replay_samples_to_csv,
)


class ExcelSmartDispatchAuditTests(unittest.TestCase):
    def test_replay_report_counts_correct_prediction(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            workbook_path = self._workbook(
                Path(temp_dir) / "To ERIC Result Set.xlsx",
                [
                    "Working Number",
                    "Article Number",
                    "PO Number",
                    "Market PO Number",
                    "Gps Customer Number",
                    "Assigned Factory",
                    "PODD",
                    "Price Per Unit",
                    "Total Adjustments",
                    "Ordered Quantity",
                    "Shipped Qty",
                    "Shipped Status",
                    "Order Type",
                ],
            )

            report = evaluate_replay_samples([
                ExcelSmartReplaySample(
                    sample_id="sample-1",
                    expected_module_id="jason-result-set-excel",
                    expected_role_id="result_set_file",
                    filename=workbook_path.name,
                    path=workbook_path,
                ),
            ])

            self.assertEqual(report.total_count, 1)
            self.assertEqual(report.correct_count, 1)
            self.assertEqual(report.mismatch_count, 0)
            self.assertEqual(report.rows[0].status, "correct")
            self.assertEqual(report.rows[0].predicted_module_id, "jason-result-set-excel")
            self.assertEqual(report.rows[0].predicted_role_id, "result_set_file")

    def test_replay_report_counts_mismatch_prediction(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            workbook_path = self._workbook(
                Path(temp_dir) / "T1 OUTBOUND.xlsx",
                [
                    "Style Number",
                    "Invoice Date/Delivery Date",
                    "Outbound Quantity (in Units)",
                    "Units",
                    "PO Number",
                    "Line Number",
                    "Recording Facility ID",
                    "Other Reason",
                ],
                sheet_name="OUTBOUND",
            )

            report = evaluate_replay_samples([
                ExcelSmartReplaySample(
                    sample_id="sample-2",
                    expected_module_id="jason-result-set-excel",
                    expected_role_id="result_set_file",
                    filename=workbook_path.name,
                    path=workbook_path,
                ),
            ])

            self.assertEqual(report.total_count, 1)
            self.assertEqual(report.correct_count, 0)
            self.assertEqual(report.mismatch_count, 1)
            self.assertEqual(report.rows[0].status, "mismatch")
            self.assertEqual(report.rows[0].predicted_module_id, "jane-outbound-compare")
            self.assertEqual(report.rows[0].predicted_role_id, "outbound_file")

    def test_replay_report_can_scope_prediction_to_expected_module(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            workbook_path = self._workbook(
                Path(temp_dir) / "Result Set.xlsx",
                [
                    "Working Number",
                    "PO Number",
                    "Market PO Number",
                    "PO Line Item #",
                    "Company Code",
                    "Article Number",
                    "Customer Request Date (CRD)",
                    "PODD",
                    "Plant Code",
                    "Customer Size Run",
                    "Technical Notation",
                    "Shipment Mode",
                    "Technical Size",
                    "Ordered Quantity",
                    "Gps Customer Number",
                ],
                sheet_name="Result Set",
            )

            report = evaluate_replay_samples(
                [
                    ExcelSmartReplaySample(
                        sample_id="jane-tms-1",
                        expected_module_id="jane",
                        expected_role_id="tms_file",
                        filename=workbook_path.name,
                        path=workbook_path,
                    ),
                ],
                use_expected_module_context=True,
            )

            self.assertEqual(report.correct_count, 1)
            self.assertEqual(report.rows[0].predicted_module_id, "jane")
            self.assertEqual(report.rows[0].predicted_role_id, "tms_file")

    def test_replay_report_counts_parse_errors_without_stopping_batch(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            broken_path = Path(temp_dir) / "broken.xlsx"
            broken_path.write_bytes(b"not a workbook")

            report = evaluate_replay_samples([
                ExcelSmartReplaySample(
                    sample_id="broken-1",
                    expected_module_id="jane-bom-summary",
                    expected_role_id="bom",
                    filename=broken_path.name,
                    path=broken_path,
                ),
            ])

            self.assertEqual(report.total_count, 1)
            self.assertEqual(report.error_count, 1)
            self.assertEqual(report.rows[0].status, "error")
            self.assertIn("Unable to fingerprint workbook", report.rows[0].reasons[0])

    def test_filters_replay_samples_by_report_status(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            valid_path = self._workbook(
                Path(temp_dir) / "To ERIC Result Set.xlsx",
                [
                    "Working Number",
                    "Article Number",
                    "PO Number",
                    "Market PO Number",
                    "Gps Customer Number",
                    "Assigned Factory",
                    "PODD",
                    "Price Per Unit",
                    "Total Adjustments",
                    "Ordered Quantity",
                    "Shipped Qty",
                    "Shipped Status",
                    "Order Type",
                ],
            )
            broken_path = Path(temp_dir) / "broken.xlsx"
            broken_path.write_bytes(b"placeholder")
            samples = (
                ExcelSmartReplaySample(
                    sample_id="valid-1",
                    expected_module_id="jason-result-set-excel",
                    expected_role_id="result_set_file",
                    filename=valid_path.name,
                    path=valid_path,
                ),
                ExcelSmartReplaySample(
                    sample_id="broken-1",
                    expected_module_id="jason-result-set-excel",
                    expected_role_id="result_set_file",
                    filename=broken_path.name,
                    path=broken_path,
                ),
            )

            report = evaluate_replay_samples(samples)
            clean_samples = filter_replay_samples_by_report_status(
                samples,
                report,
                excluded_statuses=("error",),
            )

            self.assertEqual(clean_samples, (samples[0],))

    def test_summarizes_replay_report_by_module_role_and_unregistered_modules(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            jason_path = self._workbook(
                Path(temp_dir) / "To ERIC Result Set.xlsx",
                [
                    "Working Number",
                    "Article Number",
                    "PO Number",
                    "Market PO Number",
                    "Gps Customer Number",
                    "Assigned Factory",
                    "PODD",
                    "Price Per Unit",
                    "Total Adjustments",
                    "Ordered Quantity",
                    "Shipped Qty",
                    "Shipped Status",
                    "Order Type",
                ],
            )
            unknown_path = self._workbook(
                Path(temp_dir) / "source.xlsx",
                ["Ticket Owner", "PO Number"],
            )

            report = evaluate_replay_samples([
                ExcelSmartReplaySample(
                    sample_id="jason-1",
                    expected_module_id="jason-result-set-excel",
                    expected_role_id="result_set_file",
                    filename=jason_path.name,
                    path=jason_path,
                ),
                ExcelSmartReplaySample(
                    sample_id="mapper-1",
                    expected_module_id="excel-template-mapper-test",
                    expected_role_id="source",
                    filename=unknown_path.name,
                    path=unknown_path,
                ),
            ])

            summary = summarize_replay_report(report)

            self.assertEqual(summary["statusCounts"], {"correct": 1, "unknown": 1})
            self.assertEqual(
                summary["byModule"]["jason-result-set-excel"],
                {"total": 1, "correct": 1},
            )
            self.assertEqual(
                summary["byRole"]["excel-template-mapper-test/source"],
                {"total": 1, "unknown": 1},
            )
            self.assertEqual(
                summary["unregisteredExpectedModuleIds"],
                ["excel-template-mapper-test"],
            )

    def test_parses_current_and_legacy_upload_backup_object_keys(self) -> None:
        request_id = "a" * 32
        archive_key = "b" * 32

        current = parse_upload_backup_object_key(
            f"upload-backups/jason-result-set-excel/{request_id}/result_set_file/"
            f"{archive_key}-To-ERIC.xlsx",
        )
        legacy = parse_upload_backup_object_key(
            f"upload-backups/sophia-tina/2026/08/07/{request_id}/tms_files/"
            "20260807010203000000-Released.xlsx",
        )

        self.assertIsNotNone(current)
        self.assertEqual(current.module_id, "jason-result-set-excel")
        self.assertEqual(current.request_id, request_id)
        self.assertEqual(current.file_role, "result_set_file")
        self.assertEqual(current.filename, "To-ERIC.xlsx")

        self.assertIsNotNone(legacy)
        self.assertEqual(legacy.module_id, "sophia-tina")
        self.assertEqual(legacy.request_id, request_id)
        self.assertEqual(legacy.file_role, "tms_files")
        self.assertEqual(legacy.filename, "Released.xlsx")

    def test_normalizes_upload_backup_roles_to_dispatch_role_ids(self) -> None:
        self.assertEqual(
            normalize_upload_backup_role_id("jason-result-set-excel", "result_set"),
            "result_set_file",
        )
        self.assertEqual(
            normalize_upload_backup_role_id("jane-outbound-compare", "outbound"),
            "outbound_file",
        )
        self.assertEqual(
            normalize_upload_backup_role_id("jane", "country"),
            "country_file",
        )
        self.assertEqual(
            normalize_upload_backup_role_id("jessca", "invoice"),
            "invoices",
        )
        self.assertEqual(
            normalize_upload_backup_role_id("jane-bom-summary", "bom"),
            "bom_files",
        )
        self.assertEqual(
            normalize_upload_backup_role_id("jane-bom-compare", "bom_summary"),
            "bom_summary_file",
        )
        self.assertEqual(
            normalize_upload_backup_role_id("tms-finance-internal-reconciliation", "target"),
            "target_file",
        )
        self.assertEqual(
            normalize_upload_backup_role_id("eric", "pack"),
            "pack",
        )

    def test_loads_replay_samples_from_csv_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            workbook_path = Path(temp_dir) / "source.xlsx"
            workbook_path.write_bytes(b"placeholder")
            manifest_path = Path(temp_dir) / "manifest.csv"
            manifest_path.write_text(
                "\n".join([
                    "sample_id,expected_module_id,expected_role_id,filename,path",
                    f"row-1,jason-result-set-excel,result_set_file,Source.xlsx,{workbook_path}",
                ]),
                encoding="utf-8",
            )

            samples = load_replay_samples_from_csv(manifest_path)

            self.assertEqual(len(samples), 1)
            self.assertEqual(samples[0].sample_id, "row-1")
            self.assertEqual(samples[0].expected_module_id, "jason-result-set-excel")
            self.assertEqual(samples[0].expected_role_id, "result_set_file")
            self.assertEqual(samples[0].filename, "Source.xlsx")
            self.assertEqual(samples[0].path, workbook_path)

    def test_loads_replay_samples_from_csv_manifest_normalizes_role_aliases(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            workbook_path = Path(temp_dir) / "country.xlsx"
            workbook_path.write_bytes(b"placeholder")
            manifest_path = Path(temp_dir) / "manifest.csv"
            manifest_path.write_text(
                "\n".join([
                    "sample_id,expected_module_id,expected_role_id,filename,path",
                    f"row-1,jane,country,Country.xlsx,{workbook_path}",
                ]),
                encoding="utf-8",
            )

            samples = load_replay_samples_from_csv(manifest_path)

            self.assertEqual(len(samples), 1)
            self.assertEqual(samples[0].expected_role_id, "country_file")

    def test_downloads_upload_backup_samples_and_infers_expected_roles(self) -> None:
        request_id = "a" * 32
        archive_key = "b" * 32
        object_key = (
            f"upload-backups/jason-result-set-excel/{request_id}/result_set_file/"
            f"{archive_key}-To ERIC Result Set.xlsx"
        )
        skipped_object_key = (
            f"upload-backups/jane-outbound-compare/{request_id}/outbound_file/"
            f"{archive_key}-outbound.xlsx"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            sample_dir = Path(temp_dir) / "samples"
            response = _FakeObjectResponse(b"excel-bytes")
            object_loader = Mock(return_value=response)

            samples = download_upload_backup_replay_samples(
                sample_dir=sample_dir,
                bucket="tos-upload-backups",
                object_keys=(object_key, skipped_object_key, "other/readme.txt"),
                object_loader=object_loader,
                module_ids=("jason-result-set-excel",),
                limit=10,
            )

            self.assertEqual(len(samples), 1)
            sample = samples[0]
            self.assertEqual(sample.expected_module_id, "jason-result-set-excel")
            self.assertEqual(sample.expected_role_id, "result_set_file")
            self.assertEqual(sample.filename, "To ERIC Result Set.xlsx")
            self.assertEqual(sample.path.read_bytes(), b"excel-bytes")
            self.assertIn("tos-upload-backups", str(sample.path))
            object_loader.assert_called_once_with("tos-upload-backups", object_key)
            self.assertTrue(response.closed)

    def test_downloads_upload_backup_samples_with_normalized_role_ids(self) -> None:
        request_id = "a" * 32
        object_key = (
            f"upload-backups/jason-result-set-excel/2026/07/31/{request_id}/"
            "result_set/20260731082713353130-To ERIC Result Set.xlsx"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            samples = download_upload_backup_replay_samples(
                sample_dir=Path(temp_dir) / "samples",
                bucket="tos-upload-backups",
                object_keys=(object_key,),
                object_loader=Mock(return_value=_FakeObjectResponse(b"excel-bytes")),
                limit=10,
            )

            self.assertEqual(len(samples), 1)
            self.assertEqual(samples[0].expected_role_id, "result_set_file")

    def test_downloads_upload_backup_samples_to_short_local_paths(self) -> None:
        request_id = "a" * 32
        long_filename = (
            "Testing-USE-1l8-Bulk-adidas-Released-Order-Download-Report-RD-"
            "ML-2026-07-31-0426-Copy-with-extra-long-name-for-windows.xlsx"
        )
        object_key = (
            f"upload-backups/jason-result-set-excel/2026/07/31/{request_id}/"
            f"result_set/20260731082713353130-{long_filename}"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            samples = download_upload_backup_replay_samples(
                sample_dir=Path(temp_dir) / "samples",
                bucket="tos-upload-backups",
                object_keys=(object_key,),
                object_loader=Mock(return_value=_FakeObjectResponse(b"excel-bytes")),
                limit=10,
            )

            self.assertEqual(len(samples), 1)
            self.assertLess(len(str(samples[0].path)), 240)
            self.assertEqual(samples[0].path.read_bytes(), b"excel-bytes")
            self.assertIn("jason-result-set-excel", str(samples[0].path))
            self.assertIn("result_set", str(samples[0].path))

    def test_downloads_upload_backup_samples_without_limit(self) -> None:
        request_id = "a" * 32
        first_key = (
            f"upload-backups/jason-result-set-excel/{request_id}/result_set_file/"
            "11111111111111111111111111111111-first.xlsx"
        )
        second_key = (
            f"upload-backups/jason-result-set-excel/{request_id}/result_set_file/"
            "22222222222222222222222222222222-second.xlsx"
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            samples = download_upload_backup_replay_samples(
                sample_dir=Path(temp_dir) / "samples",
                bucket="tos-upload-backups",
                object_keys=(first_key, second_key),
                object_loader=Mock(return_value=_FakeObjectResponse(b"excel-bytes")),
                limit=None,
            )

            self.assertEqual(len(samples), 2)

    def test_writes_replay_samples_to_csv_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            workbook_path = Path(temp_dir) / "source.xlsx"
            workbook_path.write_bytes(b"placeholder")
            manifest_path = Path(temp_dir) / "manifest.csv"
            samples = (
                ExcelSmartReplaySample(
                    sample_id="sample-1",
                    expected_module_id="jason-result-set-excel",
                    expected_role_id="result_set_file",
                    filename="Source.xlsx",
                    path=workbook_path,
                ),
            )

            write_replay_samples_to_csv(samples, manifest_path)
            loaded = load_replay_samples_from_csv(manifest_path)

            self.assertEqual(loaded, samples)

    @staticmethod
    def _workbook(
        path: Path,
        headers: list[str],
        *,
        sheet_name: str = "Sheet1",
    ) -> Path:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = sheet_name
        sheet.append(headers)
        sheet.append(["value"] * len(headers))
        workbook.save(path)
        workbook.close()
        return path


class _FakeObjectResponse:
    def __init__(self, content: bytes) -> None:
        self.content = content
        self.closed = False

    def stream(self, chunk_size: int):
        for index in range(0, len(self.content), chunk_size):
            yield self.content[index:index + chunk_size]

    def close(self) -> None:
        self.closed = True


if __name__ == "__main__":
    unittest.main()
