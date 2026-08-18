import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

import {
  buildShippingAutomationResultRows,
  createShippingConsolidatedResultWorkbookBuffer,
  SHIPPING_CARTON_RANGE_CHECK_SHEET_NAME,
  SHIPPING_RESULT_SHEET_NAME,
} from "./shipping-consolidated-result-workbook.mjs";

const requireShared = createRequire(new URL("../../../playwright-console/package.json", import.meta.url));
const xlsx = requireShared("xlsx");
const exceljs = requireShared("exceljs");

function makeSourceWorkbook() {
  const workbook = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet([
    ["PO No", "change equipment ID", "inv number"],
    ["0901", "3331", "INV-1"],
    ["0902", "3332", "INV-2"],
  ]);
  xlsx.utils.book_append_sheet(workbook, sheet, "原始上传数据");
  return xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });
}

function makeFeedback(validationErrors) {
  return {
    validationErrors,
    warnings: [],
    pageErrors: [],
  };
}

test("groups changing PO/date/line values into one result description", () => {
  const rows = buildShippingAutomationResultRows({
    shipmentScanAction: "assign-equipment-id",
    poResults: [{ rowIndex: 2, ok: true }],
    createShipmentResults: [{
      changeEquipmentId: "3331",
      poNos: ["0901"],
      ok: false,
      shippingApproveResult: {
        attempted: true,
        clicked: true,
        succeeded: false,
        feedback: makeFeedback([
          "FCR date 2026-07-31 should be before PODD date 2026-07-22 for PO#0901, LineNumber 40.",
          "FCR date 2026-07-31 should be before PODD date 2026-07-22 for PO#0901, LineNumber 30.",
        ]),
      },
    }],
  }, [{ rowIndex: 2, poNo: "0901", changeEquipmentId: "3331", invoiceNumber: "INV-1" }]);

  assert.equal(rows.length, 1);
  assert.match(rows[0]["Approve报错描述"], /同类 2 行/);
  assert.equal(rows[0]["最终状态"], "Approve报错");
});

test("preserves original sheets and colors description templates consistently", async () => {
  const fcr1 = "FCR date 2026-07-31 should be before PODD date 2026-07-22 for PO#0901, LineNumber 40.";
  const fcr2 = "FCR date 2026-08-01 should be before PODD date 2026-07-25 for PO#0903, LineNumber 20.";
  const carton = "Carton quantity is invalid for PO#0902, LineNumber 10.";
  const poRows = [
    { rowIndex: 2, poNo: "0901", changeEquipmentId: "3331", invoiceNumber: "INV-1" },
    { rowIndex: 3, poNo: "0902", changeEquipmentId: "3332", invoiceNumber: "INV-2" },
    { rowIndex: 4, poNo: "0903", changeEquipmentId: "3333", invoiceNumber: "INV-3" },
  ];
  const result = {
    shipmentScanAction: "assign-equipment-id",
    poResults: poRows.map((row) => ({ rowIndex: row.rowIndex, ok: true })),
    createShipmentResults: [
      { changeEquipmentId: "3331", poNos: ["0901"], ok: false, shippingApproveResult: { attempted: true, clicked: true, succeeded: false, feedback: makeFeedback([fcr1]) } },
      { changeEquipmentId: "3332", poNos: ["0902"], ok: false, shippingApproveResult: { attempted: true, clicked: true, succeeded: false, feedback: makeFeedback([carton]) } },
      { changeEquipmentId: "3333", poNos: ["0903"], ok: false, shippingApproveResult: { attempted: true, clicked: true, succeeded: false, feedback: makeFeedback([fcr2]) } },
    ],
  };

  const buffer = await createShippingConsolidatedResultWorkbookBuffer({
    sourceWorkbookBuffer: makeSourceWorkbook(),
    result,
    poRows,
    cartonRangeCheckRows: [
      {
        "核对结果": "匹配",
        "PO NUMBER": "0901",
        "Excel行号": 2,
        "change equipment ID": "3331",
        "Excel cartons": 5,
        "应有箱号": "1-5",
        "浏览器 Range 原文": "1, 2-5",
        "浏览器展开箱号": "1-5",
        "浏览器唯一箱数": 5,
        "核对说明": "匹配：浏览器 Range 覆盖 1-5。",
        "浏览器结果行数": 2,
        "匹配PO行数": 2,
        "Shipment处理结果": "成功",
        QTY: 100,
        "PODD DATE": "2026-08-08",
        "inv number": "INV-1",
      },
    ],
    xlsx,
    exceljs,
  });
  const workbook = new exceljs.Workbook();
  await workbook.xlsx.load(buffer);

  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), [
    "原始上传数据",
    SHIPPING_RESULT_SHEET_NAME,
    SHIPPING_CARTON_RANGE_CHECK_SHEET_NAME,
  ]);
  assert.equal(workbook.getWorksheet("原始上传数据").getCell("A2").value, "0901");
  assert.equal(workbook.getWorksheet("原始上传数据").getCell("C3").value, "INV-2");
  const resultSheet = workbook.getWorksheet(SHIPPING_RESULT_SHEET_NAME);
  assert.equal(resultSheet.getCell("I2").value, fcr1);
  assert.equal(resultSheet.getCell("I3").value, carton);
  assert.equal(resultSheet.getCell("I4").value, fcr2);
  assert.equal(resultSheet.getCell("I2").fill.fgColor.argb, resultSheet.getCell("I4").fill.fgColor.argb);
  assert.notEqual(resultSheet.getCell("I2").fill.fgColor.argb, resultSheet.getCell("I3").fill.fgColor.argb);
  const cartonSheet = workbook.getWorksheet(SHIPPING_CARTON_RANGE_CHECK_SHEET_NAME);
  assert.equal(cartonSheet.getCell("A1").value, "核对结果");
  assert.equal(cartonSheet.getCell("W1").value, "remark");
  assert.equal(cartonSheet.getCell("A2").value, "匹配");
  assert.equal(cartonSheet.getCell("B2").value, "0901");
  assert.equal(cartonSheet.getCell("V2").value, "INV-1");
  assert.equal(cartonSheet.getCell("A2").fill.fgColor.argb, "FFC6EFCE");
  assert.deepEqual(cartonSheet.autoFilter, "A1:W2");
});

test("always creates the Cartons reconciliation sheet even when no rows were checked", async () => {
  const buffer = await createShippingConsolidatedResultWorkbookBuffer({
    sourceWorkbookBuffer: makeSourceWorkbook(),
    result: {},
    poRows: [],
    cartonRangeCheckRows: [],
    xlsx,
    exceljs,
  });
  const workbook = new exceljs.Workbook();
  await workbook.xlsx.load(buffer);
  const cartonSheet = workbook.getWorksheet(SHIPPING_CARTON_RANGE_CHECK_SHEET_NAME);
  assert.ok(cartonSheet);
  assert.equal(cartonSheet.rowCount, 1);
  assert.equal(cartonSheet.getCell("A1").value, "核对结果");
  assert.equal(cartonSheet.getCell("W1").value, "remark");
});
