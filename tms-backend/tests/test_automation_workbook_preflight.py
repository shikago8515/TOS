from __future__ import annotations

import base64
from io import BytesIO
import unittest

from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook

from api import automation_workbook_preflight_api
from modules.automation_workbook_preflight import (
    WorkbookPreflightError,
    validate_automation_workbook,
)
from utils.request_identity import LEGACY_LOCAL_DATA_SCOPE, require_portal_data_scope


def _xlsx_bytes(rows: list[list[object]], sheet_name: str = "Sheet1") -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = sheet_name
    for row in rows:
        worksheet.append(row)
    output = BytesIO()
    workbook.save(output)
    workbook.close()
    return output.getvalue()


class AutomationWorkbookPreflightModuleTests(unittest.TestCase):
    def test_scan_reuses_common_validator_with_profile_specific_invoice_rule(self) -> None:
        content = _xlsx_bytes([
            ["change equipment ID", "PO NUMBER", "PODD DATE", "inv number", "cartons"],
            ["1144", "090001", "2026/7/10", "INV-1144", 10],
            ["1144", "090002", "2026/7/10", "", 5],
        ])

        result = validate_automation_workbook(
            automation_id="xinlongtai-shipping-automation",
            content=content,
            filename="shipping.xlsx",
        )
        self.assertTrue(result["ok"])
        self.assertEqual(result["validation"]["rowCount"], 2)

        with self.assertRaises(WorkbookPreflightError) as caught:
            validate_automation_workbook(
                automation_id="shipping-automation",
                content=content,
                filename="shipping.xlsx",
            )
        self.assertIn("第 3 行“inv number”不能为空", str(caught.exception))

    def test_scan_rejects_conflicting_values_in_one_equipment_group(self) -> None:
        content = _xlsx_bytes([
            ["change equipment ID", "PO NUMBER", "PODD DATE", "inv number"],
            ["1144", "090001", "2026/7/10", "INV-A"],
            ["1144", "090002", "2026/7/11", "INV-B"],
        ])
        with self.assertRaises(WorkbookPreflightError) as caught:
            validate_automation_workbook(
                automation_id="xinlongtai-shipping-automation",
                content=content,
                filename="shipping.xlsx",
            )
        self.assertIn("发票号“INV-A”不一致", str(caught.exception))
        self.assertIn("日期“2026/7/10”不一致", str(caught.exception))

    def test_backend_preflight_is_limited_to_the_four_requested_modules(self) -> None:
        content = _xlsx_bytes([
            ["change equipment ID", "PO NUMBER", "PODD DATE", "inv number"],
            ["1144", "090001", "2026/7/10", "INV-A"],
        ])
        with self.assertRaises(WorkbookPreflightError) as caught:
            validate_automation_workbook(
                automation_id="dispatch-automation",
                content=content,
                filename="sample.xlsx",
            )
        self.assertEqual(caught.exception.code, "WORKBOOK_PREFLIGHT_AUTOMATION_UNSUPPORTED")

    def test_standard_tc_inv_uses_its_own_headers_and_amount_rules(self) -> None:
        content = _xlsx_bytes([
            ["Invoice#", "PODD", "ZADD Amount", "Other Cost"],
            ["INV-001", "31-Jul-2026", "USD 12.50", ""],
            ["", "", "", "3.25"],
        ])
        result = validate_automation_workbook(
            automation_id="tc-inv-automation",
            content=content,
            filename="tc-inv.xlsx",
        )
        self.assertEqual(result["validation"]["invoiceCount"], 1)

        invalid = _xlsx_bytes([
            ["Invoice#", "PODD", "ZADD Amount"],
            ["INV-001", "", "abc"],
        ])
        with self.assertRaises(WorkbookPreflightError) as caught:
            validate_automation_workbook(
                automation_id="tc-inv-automation",
                content=invalid,
                filename="tc-inv.xlsx",
            )
        self.assertIn("交期不能为空", str(caught.exception))
        self.assertIn("必须是有效金额", str(caught.exception))

    def test_xo_tc_inv_detects_sor_header_and_validates_po_and_charge(self) -> None:
        content = _xlsx_bytes([
            ["PO issue list"],
            ["Inv No", "Charge Code", "upcharge $ total", "Submission", "PO no."],
            ["INV-100", "ZADD", "12.50", "31 Jul 2026", "090001"],
            ["", "ZDOC", "5", "", "090002"],
        ], sheet_name="SOR")
        result = validate_automation_workbook(
            automation_id="xo-tc-inv-automation",
            content=content,
            filename="xo-tc-inv.xlsx",
        )
        self.assertEqual(result["validation"]["invoiceCount"], 1)
        self.assertEqual(result["validation"]["rowCount"], 2)

        unsupported = _xlsx_bytes([
            ["Inv No", "Charge Code", "upcharge $ total", "Submission", "PO no."],
            ["INV-100", "FUEL", "12.50", "31 Jul 2026", "090001"],
        ], sheet_name="SOR")
        with self.assertRaises(WorkbookPreflightError) as caught:
            validate_automation_workbook(
                automation_id="xo-tc-inv-automation",
                content=unsupported,
                filename="xo-tc-inv.xlsx",
            )
        self.assertIn("未支持的费用类型：FUEL", str(caught.exception))


class AutomationWorkbookPreflightApiTests(unittest.TestCase):
    def setUp(self) -> None:
        app = FastAPI()
        app.include_router(automation_workbook_preflight_api.router, prefix="/api")
        app.dependency_overrides[require_portal_data_scope] = lambda: LEGACY_LOCAL_DATA_SCOPE
        self.client = TestClient(app)

    def test_backend_endpoint_returns_structured_validation(self) -> None:
        content = _xlsx_bytes([
            ["change equipment ID", "PO NUMBER", "PODD DATE", "inv number"],
            ["1144", "090001", "2026/7/10", "INV-1144"],
        ])
        response = self.client.post("/api/automation/workbook-preflight", json={
            "automationId": "shipping-automation",
            "fileBase64": base64.b64encode(content).decode("ascii"),
            "fileName": "shipping.xlsx",
        })
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["ok"])
        self.assertTrue(response.json()["preflightOnly"])

    def test_backend_endpoint_does_not_create_a_run_when_validation_fails(self) -> None:
        content = _xlsx_bytes([
            ["change equipment ID", "PO NUMBER", "PODD DATE", "inv number"],
            ["1144", "090001", "2026/7/10", ""],
        ])
        response = self.client.post("/api/automation/workbook-preflight", json={
            "automationId": "shipping-automation",
            "fileBase64": base64.b64encode(content).decode("ascii"),
            "fileName": "shipping.xlsx",
        })
        self.assertEqual(response.status_code, 400)
        detail = response.json()["detail"]
        self.assertEqual(detail["code"], "SHIPPING_WORKBOOK_VALIDATION_FAILED")
        self.assertEqual(detail["validation"]["errorCount"], 1)


if __name__ == "__main__":
    unittest.main()
