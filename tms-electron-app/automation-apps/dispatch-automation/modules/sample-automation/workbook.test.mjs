import assert from "node:assert/strict";
import test from "node:test";

import { assertValidSampleAutomationWorkbookRows } from "./workbook.mjs";

test("sample automation blocks incomplete rows before Infor Nexus starts", () => {
  assert.throws(
    () => assertValidSampleAutomationWorkbookRows([
      {
        rowIndex: 3,
        changeEquipmentId: "",
        poNo: "0902914652",
        cartons: "2",
        issueDate: "8/31/26",
        invoiceNumber: "",
      },
    ]),
    (error) => {
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, "SAMPLE_AUTOMATION_WORKBOOK_VALIDATION_FAILED");
      assert.equal(error.validation.errorCount, 2);
      assert.match(error.message, /change equipment ID/);
      assert.match(error.message, /inv number/);
      assert.match(error.message, /任务尚未启动/);
      return true;
    },
  );
});

test("sample automation accepts the five required business fields", () => {
  const validation = assertValidSampleAutomationWorkbookRows([
    {
      rowIndex: 2,
      changeEquipmentId: "1111",
      poNo: "0902806223",
      cartons: "3",
      issueDate: "2026-07-23",
      invoiceNumber: "INV-1111",
    },
  ]);
  assert.equal(validation.ok, true);
  assert.equal(validation.rowCount, 1);
});
