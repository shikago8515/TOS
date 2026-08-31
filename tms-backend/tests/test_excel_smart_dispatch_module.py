from __future__ import annotations

import io
import json
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock, patch

import openpyxl

from modules.excel_smart_dispatch import (
    BusinessProcessingError,
    DetectionBusyError,
    DetectionExpiredError,
    DetectionNotFoundError,
    DetectionUpload,
    ExcelSmartDispatchService,
    PublicBusinessProcessingError,
)
from modules.excel_smart_dispatch.adapters import (
    InternalReconciliationAdapter,
    JaneAdapter,
    JaneBomCompareAdapter,
    JaneBomSummaryAdapter,
    JaneOutboundAdapter,
    JasonResultSetAdapter,
    JesscaAdapter,
    SophiaTinaAdapter,
    WorkSalesAdapter,
)
from utils.public_error_utils import PublicProcessingError


class FakeJaneAdapter:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.calls: list[dict[str, Any]] = []

    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        self.calls.append(
            {
                "files_by_role": files_by_role,
                "parameters": parameters,
                "output_dir": output_dir,
            },
        )
        if self.fail:
            raise ValueError("业务文件校验失败")
        output_path = output_dir / "jane-smart-result.xlsx"
        output_path.write_bytes(b"result")
        return {
            "success": True,
            "message": f"Jane OUTBOUND 核对完成：{output_path.name}",
            "output_path": str(output_path),
            "summary": [{"label": "核对行", "value": "2"}],
            "warnings": [],
            "logs": [f"处理完成：{output_path}"],
        }


class PublicFailingJaneAdapter(FakeJaneAdapter):
    def execute(
        self,
        files_by_role: dict[str, list[Path]],
        parameters: dict[str, str],
        output_dir: Path,
    ) -> dict[str, Any]:
        raise PublicBusinessProcessingError(
            "BULK Sales 文件 bad bulk.xlsx 的 BULK DATA Sheet "
            "缺少字段：SALES INVOICE NUMBER"
        )


class ExcelSmartDispatchDetectionTests(unittest.TestCase):
    def test_detects_sophia_tina_required_file_groups(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "Released Orders.xlsx",
                        [
                            "Factory",
                            "Working Number",
                            "Article Number",
                            "Article Description",
                            "Customer Request Date (CRD)",
                            "PODD",
                            "Gps Customer Number",
                            "Country/Region",
                            "Ordered Quantity",
                        ],
                    ),
                    self._upload(
                        "article-season-cbd-app-hdw.xlsx",
                        [
                            "Working Number (M)",
                            "Article Number (A)",
                            "Season (M)",
                            "Marketing Forecast (M)",
                            "Milestone (C)",
                            "Intl. FOB (C)",
                        ],
                    ),
                    self._upload(
                        "Factory Price.xlsx",
                        [
                            "Season",
                            "Working Number",
                            "Article Number",
                            "Factory",
                            "Factory Price",
                        ],
                    ),
                ],
            )

            candidate = self._candidate(result, "sophia-tina")
            self.assertEqual(candidate["status"], "ready")
            assigned_roles = {
                role["role_id"]
                for role in candidate["roles"]
                if role["assigned_file_ids"]
            }
            self.assertTrue({"tms_files", "tms_price_files", "price_files"}.issubset(assigned_roles))

    def test_detects_sophia_tina_tms_headers_below_preview_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload_with_header_row(
                        "PODD 20260701 - 20251231.xlsx",
                        [
                            "Factory",
                            "Working Number",
                            "Article Number",
                            "Article Description",
                            "Customer Request Date (CRD)",
                            "PODD",
                            "Gps Customer Number",
                            "Country/Region",
                            "Ordered Quantity",
                        ],
                        header_row=20,
                        sheet_name="Result Set",
                    ),
                ],
            )

            candidate = self._candidate(result, "sophia-tina")
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["tms_files"]), 1)

    def test_detects_sophia_tina_shipment_method_export_headers(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "Shipment-method.xlsx",
                        [
                            "Sales Line",
                            "Purchasing Document Market",
                            "Shipping Instruction",
                            "Customer Requested Date",
                            "T1 Supplier ID",
                            "Market Lvl1",
                        ],
                        sheet_name="Raw data",
                    ),
                ],
            )

            candidate = self._candidate(result, "sophia-tina")
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["shipment_method_files"]), 1)

    def test_detects_jason_result_set(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "To ERIC Result Set.xlsx",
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
                    ),
                ],
            )

            candidate = self._candidate(result, "jason-result-set-excel")
            self.assertEqual(candidate["status"], "ready")
            self.assertEqual(candidate["parameter_schema"][0]["id"], "date_from")

    def test_detects_lucia_internal_reconciliation_files(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "Bulk Source.xlsx",
                        [
                            "款号",
                            "颜色",
                            "描述",
                            "订单号",
                            "客户订单号",
                            "客户编号",
                            "客户仓库",
                            "大货交期",
                            "数量",
                            "TMS业务",
                        ],
                    ),
                    self._upload(
                        "内销对账单.xlsx",
                        [
                            "Date1",
                            "Sales invoice",
                            "Purchase invoice",
                            "REMARK",
                            "VENDOR",
                            "CUSTOMER",
                            "QTY",
                            "Purchase amount",
                            "WORKING NO.(款号)",
                            "PO ORDER NO.",
                            "ARTICLE NO.(货号)",
                        ],
                        sheet_name="未清账",
                    ),
                ],
            )

            candidate = self._candidate(result, "tms-finance-internal-reconciliation")
            self.assertEqual(candidate["status"], "ready")

    def test_detects_lucia_work_sales_files(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "iPLEX Bulk Sales.xlsx",
                        [
                            "SALES INVOICE NUMBER",
                            "STYLE NUMBER",
                            "BUYER UNIT PX",
                            "FACTORY UNIT PX",
                            "SHIP QTY",
                            "SALES INVOICE AMT (NET)",
                            "PUR INVOICE AMOUNT",
                            "HANDOVER DATE",
                        ],
                    ),
                    self._upload(
                        "TURNOVER.xlsx",
                        [
                            "STYLE NUMBER",
                            "UNIT PRICE(EXCLUDE VAT)",
                            "SHIP QUANTITY",
                            "MERCH",
                            "HANDOVER DATE",
                            "SALES INVOICE NUMBER",
                        ],
                        sheet_name="Turnover Details",
                    ),
                ],
            )

            candidate = self._candidate(result, "tms-finance-work-sales")
            self.assertEqual(candidate["status"], "ready")

    def test_filename_without_required_headers_does_not_produce_high_confidence(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            with self.assertRaisesRegex(ValueError, "没有可识别"):
                service.detect_uploads(
                    [self._upload("To ERIC Result Set.xlsx", ["Wrong Header"])]
                )

    def test_detects_jane_outbound_roles_and_keeps_paths_private(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
            )

            result = service.detect_uploads(
                [
                    self._upload(
                        "T1 OUTBOUND.xlsx",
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
                    ),
                    self._upload(
                        "Copy of TMS.xlsx",
                        [
                            "Factory",
                            "PO Number",
                            "PO Line Item #",
                            "Working Number",
                            "Article Number",
                            "PODD",
                            "Ordered Quantity",
                        ],
                    ),
                ],
            )

            self.assertEqual(result["selected_module_id"], "jane-outbound-compare")
            candidate = self._candidate(result, "jane-outbound-compare")
            self.assertEqual(candidate["status"], "ready")
            self.assertGreaterEqual(candidate["confidence"], 85)
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["outbound_file"]), 1)
            self.assertEqual(len(role_files["tms_file"]), 1)

            manifest_path = (
                Path(temp_dir)
                / "sessions"
                / result["detection_id"]
                / "manifest.json"
            )
            manifest_text = manifest_path.read_text(encoding="utf-8")
            manifest = json.loads(manifest_text)
            self.assertNotIn(str(Path(temp_dir).resolve()), manifest_text)
            self.assertEqual(len(manifest["files"]), 2)

    def test_preferred_module_limits_detection_candidates(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "Copy of TMS.xlsx",
                        [
                            "Factory",
                            "Working Number",
                            "Article Number",
                            "Article Description",
                            "Customer Request Date (CRD)",
                            "PODD",
                            "Gps Customer Number",
                            "Country/Region",
                            "Ordered Quantity",
                            "PO Number",
                            "PO Line Item #",
                        ],
                    ),
                ],
                preferred_module_id="jane-outbound-compare",
            )

            self.assertEqual(result["selected_module_id"], "jane-outbound-compare")
            self.assertEqual(
                [candidate["module_id"] for candidate in result["candidates"]],
                ["jane-outbound-compare"],
            )
            candidate = self._candidate(result, "jane-outbound-compare")
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["tms_file"]), 1)
            self.assertEqual(candidate["status"], "incomplete")

    def test_preferred_module_rejects_unknown_module_id(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)

            with self.assertRaisesRegex(ValueError, "Excel"):
                service.detect_uploads(
                    [self._jason_upload()],
                    preferred_module_id="unknown-module",
                )

    def test_detects_jane_finished_goods_files_with_preferred_module(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "Result Set.xlsx",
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
                    ),
                    self._upload(
                        "country.xlsx",
                        ["CST NO", "DESTINATION", "REGION", "CATEGORY"],
                    ),
                ],
                preferred_module_id="jane",
            )

            candidate = self._candidate(result, "jane")
            self.assertEqual(candidate["status"], "ready")
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["tms_file"]), 1)
            self.assertEqual(len(role_files["country_file"]), 1)

    def test_detects_jessca_invoice_and_reference_with_preferred_module(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "invoice.xlsx",
                        [
                            "PO NO.",
                            "STOCK NO.",
                            "COLOR",
                            "DESCRIPTIONS",
                            "QTY(PC)",
                            "UNIT PRICE(PC)",
                            "FOB",
                        ],
                    ),
                    self._upload(
                        "reference.xlsx",
                        ["Style No.", "Article No.", "Price"],
                    ),
                ],
                preferred_module_id="jessca",
            )

            candidate = self._candidate(result, "jessca")
            self.assertEqual(candidate["status"], "ready")
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["invoices"]), 1)
            self.assertEqual(len(role_files["reference_file"]), 1)

    def test_detects_jessca_invoice_with_legacy_fob_location_header(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "FTY-INV-NO.-10-06-26-0737.xlsx",
                        [
                            "PO",
                            "PONO",
                            "STOCKNO",
                            "COLOR",
                            "DESCRIPTIONS",
                            "QTYPC",
                            "UNITPRICEPC",
                            "FOB DALIAN",
                        ],
                    ),
                    self._upload(
                        "reference.xlsx",
                        ["Style No.", "Article No.", "Price"],
                    ),
                ],
                preferred_module_id="jessca",
            )

            candidate = self._candidate(result, "jessca")
            self.assertEqual(candidate["status"], "ready")
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["invoices"]), 1)

    def test_detects_jane_bom_summary_files_with_preferred_module(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "BOM.xlsx",
                        [
                            "Part Group #",
                            "Material Reference #",
                            "Material Name",
                            "Group Code Supplier",
                            "Supplier Name",
                            "Material Description",
                            "Color",
                        ],
                    ),
                    self._upload(
                        "pack.xlsx",
                        ["Pack", "Season", "Working Number", "Merch"],
                    ),
                ],
                preferred_module_id="jane-bom-summary",
            )

            candidate = self._candidate(result, "jane-bom-summary")
            self.assertEqual(candidate["status"], "ready")
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["bom_files"]), 1)
            self.assertEqual(len(role_files["pack_file"]), 1)

    def test_detects_jane_bom_compare_files_with_preferred_module(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "T1 PRODUCTION.xlsx",
                        [
                            "Style ID",
                            "Production Lot ID",
                            "Production Quantity (in Units)",
                            "Units",
                            "Production Date",
                            "Recording Facility ID",
                            "Input Material UID/ID",
                            "Input Lot Quantity Used (In Units)",
                            "Seller Facility ID",
                        ],
                        sheet_name="PRODUCTION",
                    ),
                    self._upload(
                        "BOM Summary.xlsx",
                        [
                            "Factory",
                            "Articles",
                            "Material Reference #",
                            "Group Code Supplier",
                            "Color",
                        ],
                    ),
                ],
                preferred_module_id="jane-bom-compare",
            )

            candidate = self._candidate(result, "jane-bom-compare")
            self.assertEqual(candidate["status"], "ready")
            role_files = {
                role["role_id"]: role["assigned_file_ids"]
                for role in candidate["roles"]
            }
            self.assertEqual(len(role_files["production_file"]), 1)
            self.assertEqual(len(role_files["bom_summary_file"]), 1)

    def test_missing_required_role_caps_candidate_confidence(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
            )

            result = service.detect_uploads(
                [
                    self._upload(
                        "T1 OUTBOUND.xlsx",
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
                    ),
                ],
            )

            candidate = self._candidate(result, "jane-outbound-compare")
            self.assertEqual(candidate["status"], "incomplete")
            self.assertLessEqual(candidate["confidence"], 59)
            missing_roles = [
                role["role_id"] for role in candidate["roles"] if role["missing"]
            ]
            self.assertEqual(missing_roles, ["tms_file"])

    def test_marks_candidate_ambiguous_when_one_file_matches_two_roles(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "ambiguous.xlsx",
                        [
                            "SALES INVOICE NUMBER",
                            "STYLE NUMBER",
                            "BUYER UNIT PX",
                            "FACTORY UNIT PX",
                            "SHIP QTY",
                            "SALES INVOICE AMT (NET)",
                            "PUR INVOICE AMOUNT",
                            "HANDOVER DATE",
                            "UNIT PRICE(EXCLUDE VAT)",
                            "SHIP QUANTITY",
                            "MERCH",
                        ],
                    ),
                ],
            )

            candidate = self._candidate(result, "tms-finance-work-sales")
            self.assertEqual(candidate["status"], "ambiguous")
            self.assertIn("文件角色存在歧义", candidate["reasons"])
            self.assertEqual(
                result["selected_module_id"],
                "tms-finance-work-sales",
            )

    def test_marks_ambiguous_when_second_role_is_below_assignment_threshold(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    self._upload(
                        "ambiguous-below-threshold.xlsx",
                        [
                            "SALES INVOICE NUMBER",
                            "STYLE NUMBER",
                            "BUYER UNIT PX",
                            "FACTORY UNIT PX",
                            "SHIP QTY",
                            "SALES INVOICE AMT (NET)",
                            "PUR INVOICE AMOUNT",
                            "HANDOVER DATE",
                            "UNIT PRICE(EXCLUDE VAT)",
                        ],
                    ),
                ],
            )

            candidate = self._candidate(result, "tms-finance-work-sales")
            self.assertEqual(candidate["status"], "ambiguous")
            self.assertIn("文件角色存在歧义", candidate["reasons"])

    def test_detects_legacy_xls_with_limited_xlrd_reader(self) -> None:
        headers = [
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
        ]
        fake_book = FakeXlsBook(headers)
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            with patch(
                "modules.excel_smart_dispatch.fingerprint.xlrd.open_workbook",
                return_value=fake_book,
            ):
                result = service.detect_uploads(
                    [DetectionUpload("To ERIC Result Set.xls", io.BytesIO(b"xls"))],
                )

            candidate = self._candidate(result, "jason-result-set-excel")
            self.assertEqual(candidate["status"], "ready")
            self.assertTrue(fake_book.released)

    def test_rejects_more_than_thirty_files(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
            )
            uploads = [
                self._upload(f"source-{index}.xlsx", ["Header"])
                for index in range(31)
            ]

            with self.assertRaisesRegex(ValueError, "30"):
                service.detect_uploads(uploads)

    def test_keeps_corrupt_file_invalid_when_other_file_is_recognizable(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            result = service.detect_uploads(
                [
                    DetectionUpload("broken.xlsx", io.BytesIO(b"broken")),
                    self._jason_upload(),
                ],
            )

            self.assertEqual(result["files"][0]["status"], "invalid")
            self.assertEqual(
                self._candidate(result, "jason-result-set-excel")["status"],
                "ready",
            )

    def test_rejects_invalid_extension_and_path_filename(self) -> None:
        for filename in ("source.csv", "../source.xlsx", r"folder\source.xlsx"):
            with self.subTest(filename=filename), tempfile.TemporaryDirectory() as temp_dir:
                service = self._service(temp_dir)
                with self.assertRaises(ValueError):
                    service.detect_uploads(
                        [DetectionUpload(filename, io.BytesIO(b"content"))],
                    )

    def test_enforces_single_and_total_upload_size_limits(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                max_file_bytes=2,
            )
            with self.assertRaisesRegex(ValueError, "100 MiB"):
                service.detect_uploads(
                    [DetectionUpload("source.xlsx", io.BytesIO(b"123"))],
                )

        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                max_file_bytes=10 * 1024 * 1024,
                max_total_bytes=100,
            )
            with self.assertRaisesRegex(ValueError, "500 MiB"):
                service.detect_uploads([self._jason_upload()])

    def test_dispatch_uses_confirmed_roles_and_removes_successful_session(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            adapter = FakeJaneAdapter()
            backup_calls: list[tuple[str, str, str, Path, str]] = []
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                adapters={"jane-outbound-compare": adapter},
                input_backup_handler=lambda *args: backup_calls.append(args),
            )
            detection = service.detect_uploads(self._jane_uploads())
            candidate = self._candidate(detection, "jane-outbound-compare")
            session_dir = Path(temp_dir) / "sessions" / detection["detection_id"]
            result_spool_calls: list[tuple[str, str, Path, str]] = []

            def spool_result(
                module_id: str,
                request_id: str,
                file_path: Path,
                original_filename: str,
            ) -> None:
                self.assertTrue(session_dir.exists())
                result_spool_calls.append(
                    (module_id, request_id, file_path, original_filename)
                )

            service.result_archive_handler = spool_result

            result = service.dispatch(
                detection_id=detection["detection_id"],
                module_id="jane-outbound-compare",
                role_assignments=self._role_assignments(candidate),
                parameters={},
            )

            self.assertEqual(result["module_id"], "jane-outbound-compare")
            self.assertRegex(
                result["output_file"],
                r"^jane-smart-result_[0-9a-f]{32}\.xlsx$",
            )
            self.assertIn(result["output_file"], result["message"])
            self.assertNotIn("jane-smart-result.xlsx", result["message"])
            self.assertIn(result["output_file"], result["logs"][0])
            self.assertEqual(result["summary"][0]["label"], "核对行")
            self.assertEqual(len(adapter.calls), 1)
            self.assertNotEqual(
                adapter.calls[0]["output_dir"],
                Path(temp_dir) / "output",
            )
            self.assertTrue(
                str(adapter.calls[0]["output_dir"]).startswith(
                    str(Path(temp_dir) / "sessions" / detection["detection_id"])
                )
            )
            self.assertTrue((Path(temp_dir) / "output" / result["output_file"]).is_file())
            self.assertEqual(len(backup_calls), 2)
            self.assertEqual(len(result_spool_calls), 1)
            self.assertEqual(result.get("archive_status"), "queued")
            self.assertEqual(result.get("archive_job_id"), result["request_id"])
            self.assertIn("result_spool", result["timings_ms"])
            self.assertTrue(
                all(call[0] == "jane-outbound-compare" for call in backup_calls),
            )
            self.assertFalse(
                (Path(temp_dir) / "sessions" / detection["detection_id"]).exists()
            )
            with self.assertRaises(DetectionNotFoundError):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=self._role_assignments(candidate),
                    parameters={},
                )

    def test_dispatch_rejects_unknown_module_role_file_and_duplicate_assignment(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                adapters={"jane-outbound-compare": FakeJaneAdapter()},
            )
            detection = service.detect_uploads(self._jane_uploads())
            candidate = self._candidate(detection, "jane-outbound-compare")
            assignments = self._role_assignments(candidate)

            with self.assertRaisesRegex(ValueError, "不支持"):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="unknown-module",
                    role_assignments=assignments,
                    parameters={},
                )
            with self.assertRaisesRegex(ValueError, "未知文件角色"):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=[{"role_id": "unknown", "file_ids": []}],
                    parameters={},
                )
            with self.assertRaisesRegex(ValueError, "不属于当前识别会话"):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=[
                        {"role_id": "outbound_file", "file_ids": ["missing"]},
                    ],
                    parameters={},
                )
            duplicate_file_id = assignments[0]["file_ids"][0]
            with self.assertRaisesRegex(ValueError, "不能分配给多个角色"):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=[
                        {"role_id": "outbound_file", "file_ids": [duplicate_file_id]},
                        {"role_id": "tms_file", "file_ids": [duplicate_file_id]},
                    ],
                    parameters={},
                )

    def test_dispatch_rejects_incomplete_and_reversed_jason_dates(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                adapters={"jason-result-set-excel": FakeJaneAdapter()},
            )
            detection = service.detect_uploads([self._jason_upload()])
            candidate = self._candidate(detection, "jason-result-set-excel")
            assignments = self._role_assignments(candidate)

            with self.assertRaisesRegex(ValueError, "开始日期"):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jason-result-set-excel",
                    role_assignments=assignments,
                    parameters={"date_to": "2026-07-31"},
                )
            with self.assertRaisesRegex(ValueError, "不能晚于"):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jason-result-set-excel",
                    role_assignments=assignments,
                    parameters={
                        "date_from": "2026-08-01",
                        "date_to": "2026-07-31",
                    },
                )

    def test_dispatch_validation_failure_keeps_session_for_retry(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                adapters={"jane-outbound-compare": FakeJaneAdapter()},
            )
            detection = service.detect_uploads(self._jane_uploads())

            with self.assertRaisesRegex(ValueError, "tms_file"):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=[
                        {
                            "role_id": "outbound_file",
                            "file_ids": [detection["files"][0]["file_id"]],
                        },
                    ],
                    parameters={},
                )

            self.assertTrue(
                (Path(temp_dir) / "sessions" / detection["detection_id"]).exists()
            )

    def test_dispatch_wraps_business_error_and_keeps_session_for_retry(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                adapters={"jane-outbound-compare": FakeJaneAdapter(fail=True)},
            )
            detection = service.detect_uploads(self._jane_uploads())

            with self.assertRaises(BusinessProcessingError):
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=self._role_assignments(
                        self._candidate(detection, "jane-outbound-compare"),
                    ),
                    parameters={},
                )

            self.assertTrue(
                (Path(temp_dir) / "sessions" / detection["detection_id"]).exists()
            )

    def test_dispatch_preserves_public_business_error_and_keeps_session_for_retry(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                adapters={"jane-outbound-compare": PublicFailingJaneAdapter()},
            )
            detection = service.detect_uploads(self._jane_uploads())

            with self.assertRaises(PublicBusinessProcessingError) as context:
                service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=self._role_assignments(
                        self._candidate(detection, "jane-outbound-compare"),
                    ),
                    parameters={},
                )

            self.assertIn("SALES INVOICE NUMBER", context.exception.public_message)
            self.assertTrue(
                (Path(temp_dir) / "sessions" / detection["detection_id"]).exists()
            )

    def test_delete_cannot_remove_session_during_dispatch_validation(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            adapter = FakeJaneAdapter()
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                adapters={"jane-outbound-compare": adapter},
            )
            detection = service.detect_uploads(self._jane_uploads())
            candidate = self._candidate(detection, "jane-outbound-compare")
            original_validate = service._validate_dispatch_inputs
            delete_errors: list[Exception] = []

            def validate_with_concurrent_delete(*args: Any, **kwargs: Any) -> Any:
                validated = original_validate(*args, **kwargs)
                try:
                    service.delete_detection(detection["detection_id"])
                except Exception as exc:
                    delete_errors.append(exc)
                return validated

            with patch.object(
                service,
                "_validate_dispatch_inputs",
                side_effect=validate_with_concurrent_delete,
            ):
                result = service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=self._role_assignments(candidate),
                    parameters={},
                )

            self.assertTrue(result["success"])
            self.assertEqual(len(delete_errors), 1)
            self.assertIsInstance(delete_errors[0], DetectionBusyError)

    def test_dispatch_rejects_expired_and_busy_sessions(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            now = datetime(2026, 7, 15, 8, 0, tzinfo=UTC)
            current_time = [now]
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                adapters={"jane-outbound-compare": FakeJaneAdapter()},
                clock=lambda: current_time[0],
            )
            busy_detection = service.detect_uploads(self._jane_uploads())
            busy_dir = Path(temp_dir) / "sessions" / busy_detection["detection_id"]
            (busy_dir / ".processing").write_text("busy", encoding="utf-8")

            with self.assertRaises(DetectionBusyError):
                service.dispatch(
                    detection_id=busy_detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=self._role_assignments(
                        self._candidate(busy_detection, "jane-outbound-compare")
                    ),
                    parameters={},
                )

            (busy_dir / ".processing").unlink()
            expired_detection = service.detect_uploads(self._jane_uploads())
            current_time[0] = now + timedelta(minutes=31)
            with self.assertRaises(DetectionExpiredError):
                service.dispatch(
                    detection_id=expired_detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=self._role_assignments(
                        self._candidate(expired_detection, "jane-outbound-compare")
                    ),
                    parameters={},
                )

    def test_delete_rejects_expired_session(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            now = datetime(2026, 7, 15, 8, 0, tzinfo=UTC)
            current_time = [now]
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                clock=lambda: current_time[0],
            )
            detection = service.detect_uploads(self._jane_uploads())
            current_time[0] = now + timedelta(minutes=31)

            with self.assertRaises(DetectionExpiredError):
                service.delete_detection(detection["detection_id"])

    def test_cleanup_does_not_remove_processing_session_after_ttl(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            now = datetime(2026, 7, 15, 8, 0, tzinfo=UTC)
            current_time = [now]
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                clock=lambda: current_time[0],
            )
            detection = service.detect_uploads(self._jane_uploads())
            session_dir = Path(temp_dir) / "sessions" / detection["detection_id"]
            (session_dir / ".processing").write_text("busy", encoding="utf-8")
            current_time[0] = now + timedelta(minutes=31)

            service.cleanup_expired_sessions()

            self.assertTrue(session_dir.exists())

    def test_cleanup_removes_stale_processing_lock(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            now = datetime(2026, 7, 15, 8, 0, tzinfo=UTC)
            current_time = [now]
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                clock=lambda: current_time[0],
                processing_lock_timeout_seconds=60,
            )
            detection = service.detect_uploads(self._jane_uploads())
            session_dir = Path(temp_dir) / "sessions" / detection["detection_id"]
            (session_dir / ".processing").write_text(now.isoformat(), encoding="utf-8")
            current_time[0] = now + timedelta(minutes=31)

            service.cleanup_expired_sessions()

            self.assertFalse(session_dir.exists())

    def test_dispatch_releases_stale_processing_lock_and_retries_session(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            now = datetime(2026, 7, 15, 8, 0, tzinfo=UTC)
            current_time = [now]
            adapter = FakeJaneAdapter()
            service = ExcelSmartDispatchService(
                session_root=Path(temp_dir) / "sessions",
                output_dir=Path(temp_dir) / "output",
                clock=lambda: current_time[0],
                processing_lock_timeout_seconds=60,
                adapters={"jane-outbound-compare": adapter},
            )
            detection = service.detect_uploads(self._jane_uploads())
            candidate = self._candidate(detection, "jane-outbound-compare")
            session_dir = Path(temp_dir) / "sessions" / detection["detection_id"]
            (session_dir / ".processing").write_text(now.isoformat(), encoding="utf-8")
            current_time[0] = now + timedelta(seconds=61)

            recovered = True
            try:
                result = service.dispatch(
                    detection_id=detection["detection_id"],
                    module_id="jane-outbound-compare",
                    role_assignments=self._role_assignments(candidate),
                    parameters={},
                )
            except DetectionExpiredError:
                recovered = False
                result = {}

            self.assertTrue(recovered)
            self.assertEqual(result.get("success"), True)
            self.assertEqual(len(adapter.calls), 1)
            self.assertFalse(session_dir.exists())

    def test_copy_dispatch_output_never_overwrites_existing_result(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            service = self._service(temp_dir)
            source_path = Path(temp_dir) / "source.xlsx"
            source_path.write_bytes(b"new-result")
            request_id = "a" * 32
            existing_path = Path(temp_dir) / "output" / f"source_{request_id}.xlsx"
            existing_path.write_bytes(b"existing-result")

            output_filename = service._copy_dispatch_output(source_path, request_id)

            self.assertEqual(existing_path.read_bytes(), b"existing-result")
            self.assertNotEqual(output_filename, existing_path.name)
            self.assertEqual(
                (Path(temp_dir) / "output" / output_filename).read_bytes(),
                b"new-result",
            )

    @staticmethod
    def _service(temp_dir: str) -> ExcelSmartDispatchService:
        return ExcelSmartDispatchService(
            session_root=Path(temp_dir) / "sessions",
            output_dir=Path(temp_dir) / "output",
        )

    @classmethod
    def _jane_uploads(cls) -> list[DetectionUpload]:
        return [
            cls._upload(
                "T1 OUTBOUND.xlsx",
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
            ),
            cls._upload(
                "Copy of TMS.xlsx",
                [
                    "Factory",
                    "PO Number",
                    "PO Line Item #",
                    "Working Number",
                    "Article Number",
                    "PODD",
                    "Ordered Quantity",
                ],
            ),
        ]

    @classmethod
    def _jason_upload(cls) -> DetectionUpload:
        return cls._upload(
            "To ERIC Result Set.xlsx",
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

    @staticmethod
    def _role_assignments(candidate: dict[str, Any]) -> list[dict[str, Any]]:
        return [
            {
                "role_id": role["role_id"],
                "file_ids": role["assigned_file_ids"],
            }
            for role in candidate["roles"]
            if role["assigned_file_ids"]
        ]

    @staticmethod
    def _candidate(result: dict[str, object], module_id: str) -> dict[str, object]:
        candidates = result["candidates"]
        assert isinstance(candidates, list)
        return next(
            candidate
            for candidate in candidates
            if candidate["module_id"] == module_id
        )

    @staticmethod
    def _upload(
        filename: str,
        headers: list[str],
        *,
        sheet_name: str = "Sheet1",
    ) -> DetectionUpload:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = sheet_name
        sheet.append(headers)
        sheet.append(["value"] * len(headers))
        stream = io.BytesIO()
        workbook.save(stream)
        workbook.close()
        stream.seek(0)
        return DetectionUpload(filename=filename, file=stream)

    @staticmethod
    def _upload_with_header_row(
        filename: str,
        headers: list[str],
        *,
        header_row: int,
        sheet_name: str = "Sheet1",
    ) -> DetectionUpload:
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.title = sheet_name
        for _row_index in range(1, header_row):
            sheet.append([])
        sheet.append(headers)
        sheet.append(["value"] * len(headers))
        stream = io.BytesIO()
        workbook.save(stream)
        workbook.close()
        stream.seek(0)
        return DetectionUpload(filename=filename, file=stream)


class ExcelSmartDispatchAdapterTests(unittest.TestCase):
    def test_sophia_adapter_preserves_explicit_public_file_read_failure(self) -> None:
        module = MagicMock()
        module.process_reports.return_value = {
            "success": False,
            "message": "TMS Price 文件读取失败",
            "public_error": "TMS Price 文件读取失败",
        }
        with patch(
            "modules.excel_smart_dispatch.adapters.SophiaTinaModule",
            return_value=module,
        ):
            with self.assertRaises(PublicBusinessProcessingError) as context:
                SophiaTinaAdapter().execute(
                    {
                        "tms_files": [Path("tms.xlsx")],
                        "tms_price_files": [Path("tms-price.xlsx")],
                        "price_files": [Path("price.xlsx")],
                        "pack_files": [],
                        "allocation_files": [],
                        "shipment_method_files": [],
                    },
                    {},
                    Path("output"),
                )

        self.assertEqual(
            context.exception.public_message,
            "TMS Price 文件读取失败",
        )

    def test_adapter_marks_safe_failure_message_as_public(self) -> None:
        module = MagicMock()
        module.process_files.return_value = {
            "success": False,
            "message": (
                "BULK Sales 文件 bad bulk.xlsx 的 BULK DATA Sheet "
                "缺少字段：SALES INVOICE NUMBER"
            ),
            "public_error": (
                "BULK Sales 文件 bad bulk.xlsx 的 BULK DATA Sheet "
                "缺少字段：SALES INVOICE NUMBER"
            ),
        }
        with patch(
            "modules.excel_smart_dispatch.adapters.TmsFinanceWorkSalesModule",
            return_value=module,
        ):
            with self.assertRaises(PublicBusinessProcessingError) as context:
                WorkSalesAdapter().execute(
                    {
                        "bulk_sales_file": [Path("bad bulk.xlsx")],
                        "turnover_file": [Path("turnover.xlsx")],
                    },
                    {},
                    Path("output"),
                )

        self.assertIn("bad bulk.xlsx", context.exception.public_message)
        self.assertIn("BULK DATA", context.exception.public_message)
        self.assertIn("SALES INVOICE NUMBER", context.exception.public_message)

    def test_adapter_does_not_publish_unclassified_technical_failure(self) -> None:
        module = MagicMock()
        module.process_files.return_value = {
            "success": False,
            "message": (
                "处理出错：Nested.from_tree() missing 1 required positional "
                "argument: 'node'"
            ),
        }
        with patch(
            "modules.excel_smart_dispatch.adapters.TmsFinanceWorkSalesModule",
            return_value=module,
        ):
            with self.assertRaises(BusinessProcessingError) as context:
                WorkSalesAdapter().execute(
                    {
                        "bulk_sales_file": [Path("bad bulk.xlsx")],
                        "turnover_file": [Path("turnover.xlsx")],
                    },
                    {},
                    Path("output"),
                )

        self.assertNotIsInstance(context.exception, PublicBusinessProcessingError)
        self.assertNotIn("Nested", str(context.exception))

    def test_sophia_adapter_maps_required_and_optional_roles(self) -> None:
        files = {
            "tms_files": [Path("tms.xlsx")],
            "tms_price_files": [Path("tms-price.xlsx")],
            "price_files": [Path("price.xlsx")],
            "pack_files": [],
            "allocation_files": [Path("allocation.xlsx")],
            "shipment_method_files": [],
        }
        module = MagicMock()
        module.process_reports.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.SophiaTinaModule",
            return_value=module,
        ) as module_class:
            SophiaTinaAdapter().execute(files, {}, Path("output"))

        module_class.assert_called_once_with(preserve_native_pivots=True)
        module.process_reports.assert_called_once_with(
            ["tms.xlsx"],
            ["tms-price.xlsx"],
            ["price.xlsx"],
            None,
            "output",
            allocation_paths=["allocation.xlsx"],
            shipment_method_paths=None,
        )

    def test_jason_adapter_maps_confirmed_parameters(self) -> None:
        module = MagicMock()
        module.process_result_set.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.JasonResultSetExcelModule",
            return_value=module,
        ):
            JasonResultSetAdapter().execute(
                {"result_set_file": [Path("result-set.xlsx")]},
                {
                    "date_from": "2026-07-01",
                    "date_to": "2026-07-31",
                    "order_type_filter": "bulk_sample",
                },
                Path("output"),
            )

        module.process_result_set.assert_called_once_with(
            result_set_path=Path("result-set.xlsx"),
            output_dir=Path("output"),
            date_from="2026-07-01",
            date_to="2026-07-31",
            order_type_filter="bulk_sample",
        )

    def test_internal_reconciliation_adapter_maps_multiple_sources(self) -> None:
        module = MagicMock()
        module.process_files.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.TmsFinanceInternalReconciliationModule",
            return_value=module,
        ):
            InternalReconciliationAdapter().execute(
                {
                    "source_files": [Path("sample.xlsx"), Path("bulk.xlsx")],
                    "target_file": [Path("target.xlsx")],
                },
                {},
                Path("output"),
            )

        module.process_files.assert_called_once_with(
            source_paths=["sample.xlsx", "bulk.xlsx"],
            target_path="target.xlsx",
            output_dir="output",
        )

    def test_work_sales_adapter_maps_both_files(self) -> None:
        module = MagicMock()
        module.process_files.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.TmsFinanceWorkSalesModule",
            return_value=module,
        ):
            WorkSalesAdapter().execute(
                {
                    "bulk_sales_file": [Path("bulk-sales.xls")],
                    "turnover_file": [Path("turnover.xlsx")],
                },
                {},
                Path("output"),
            )

        module.process_files.assert_called_once_with(
            bulk_sales_path="bulk-sales.xls",
            turnover_path="turnover.xlsx",
            output_dir="output",
        )

    def test_work_sales_adapter_preserves_safe_value_error(self) -> None:
        module = MagicMock()
        module.process_files.side_effect = PublicProcessingError(
            "文件 bulk-sales.xls 的 BULK DATA Sheet 缺少必需字段："
            "SALES INVOICE NUMBER"
        )
        with patch(
            "modules.excel_smart_dispatch.adapters.TmsFinanceWorkSalesModule",
            return_value=module,
        ):
            with self.assertRaises(PublicBusinessProcessingError) as context:
                WorkSalesAdapter().execute(
                    {
                        "bulk_sales_file": [Path("bulk-sales.xls")],
                        "turnover_file": [Path("turnover.xlsx")],
                    },
                    {},
                    Path("output"),
                )

        self.assertIn("BULK Sales 导出表", context.exception.public_message)
        self.assertIn("BULK DATA", context.exception.public_message)
        self.assertIn("SALES INVOICE NUMBER", context.exception.public_message)

    def test_jane_adapter_maps_both_files(self) -> None:
        module = MagicMock()
        module.process_reports.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.JaneOutboundCompareModule",
            return_value=module,
        ):
            JaneOutboundAdapter().execute(
                {
                    "outbound_file": [Path("outbound.xlsx")],
                    "tms_file": [Path("tms.xlsx")],
                },
                {},
                Path("output"),
            )

        module.process_reports.assert_called_once_with(
            "outbound.xlsx",
            "tms.xlsx",
            "output",
        )

    def test_jane_finished_goods_adapter_maps_tms_and_country_files(self) -> None:
        module = MagicMock()
        module.process_reports.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.JaneModule",
            return_value=module,
        ):
            JaneAdapter().execute(
                {
                    "tms_file": [Path("result-set.xlsx")],
                    "country_file": [Path("country.xlsx")],
                },
                {},
                Path("output"),
            )

        module.process_reports.assert_called_once_with(
            tms_path="result-set.xlsx",
            country_path="country.xlsx",
            output_dir="output",
        )

    def test_jessca_adapter_maps_invoice_and_reference_files(self) -> None:
        module = MagicMock()
        module.process_invoices.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.JesscaModule",
            return_value=module,
        ):
            JesscaAdapter().execute(
                {
                    "invoices": [Path("invoice-1.xlsx"), Path("invoice-2.xlsx")],
                    "reference_file": [Path("reference.xlsx")],
                },
                {},
                Path("output"),
            )

        module.process_invoices.assert_called_once_with(
            invoice_paths=["invoice-1.xlsx", "invoice-2.xlsx"],
            ref_path="reference.xlsx",
            output_dir="output",
        )

    def test_jane_bom_summary_adapter_maps_bom_and_pack_files(self) -> None:
        module = MagicMock()
        module.process_reports.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.JaneBomSummaryModule",
            return_value=module,
        ):
            JaneBomSummaryAdapter().execute(
                {
                    "bom_files": [Path("bom.xlsx")],
                    "pack_file": [Path("pack.xlsx")],
                },
                {},
                Path("output"),
            )

        module.process_reports.assert_called_once_with(
            ["bom.xlsx"],
            "pack.xlsx",
            "output",
        )

    def test_jane_bom_compare_adapter_maps_production_and_summary_files(self) -> None:
        module = MagicMock()
        module.process_reports.return_value = self._result()
        with patch(
            "modules.excel_smart_dispatch.adapters.JaneBomCompareModule",
            return_value=module,
        ):
            JaneBomCompareAdapter().execute(
                {
                    "production_file": [Path("production.xlsx")],
                    "bom_summary_file": [Path("bom-summary.xlsx")],
                },
                {},
                Path("output"),
            )

        module.process_reports.assert_called_once_with(
            "production.xlsx",
            "bom-summary.xlsx",
            "output",
        )

    @staticmethod
    def _result() -> dict[str, Any]:
        return {
            "success": True,
            "message": "处理完成",
            "output_path": "output/result.xlsx",
        }


class FakeXlsSheet:
    name = "Sheet1"

    def __init__(self, headers: list[str]) -> None:
        self.rows = [headers, ["value"] * len(headers)]
        self.nrows = len(self.rows)
        self.ncols = len(headers)

    def cell_value(self, row_index: int, column_index: int) -> object:
        return self.rows[row_index][column_index]


class FakeXlsBook:
    def __init__(self, headers: list[str]) -> None:
        self.sheet = FakeXlsSheet(headers)
        self.released = False

    def sheets(self) -> list[FakeXlsSheet]:
        return [self.sheet]

    def release_resources(self) -> None:
        self.released = True


if __name__ == "__main__":
    unittest.main()
