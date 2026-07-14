import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

import { buildTcInvResultRows, writeTcInvResultWorkbook } from "./artifacts.mjs";

const require = createRequire(import.meta.url);
const exceljs = require("exceljs");

function createResult() {
  return {
    invoiceNumbers: ["10-07-26-1125", "10-07-26-1126", "10-07-26-1127"],
    processedInvoiceResults: [
      {
        invoiceNumber: "10-07-26-1125",
        ok: false,
        previewResult: {
          validateResult: {
            clicked: true,
            approveResult: { becameApprove: true, visible: true },
          },
        },
      },
      {
        invoiceNumber: "10-07-26-1126",
        ok: true,
        previewResult: {
          validateResult: {
            clicked: true,
            approveResult: { becameApprove: false, visible: false },
          },
        },
      },
    ],
  };
}

test("builds one real web-status row for every uploaded invoice", () => {
  assert.deepEqual(buildTcInvResultRows(createResult()), [
    { invoiceNumber: "10-07-26-1125", validateClicked: true, becameApprove: true },
    { invoiceNumber: "10-07-26-1126", validateClicked: true, becameApprove: false },
    { invoiceNumber: "10-07-26-1127", validateClicked: false, becameApprove: false },
  ]);
});

test("writes only the three-column formatted result sheet", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "xo-tc-inv-result-"));
  const outputPath = path.join(tempDirectory, "result.xlsx");

  try {
    await writeTcInvResultWorkbook(outputPath, createResult(), exceljs);
    const workbook = new exceljs.Workbook();
    await workbook.xlsx.readFile(outputPath);

    assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["结果"]);
    const worksheet = workbook.getWorksheet("结果");
    assert.deepEqual(worksheet.getRow(1).values.slice(1), ["发票号", "是否点击validate", "是否变成approve"]);
    assert.deepEqual(worksheet.getRow(2).values.slice(1), ["10-07-26-1125", "√", "√"]);
    assert.deepEqual(worksheet.getRow(3).values.slice(1), ["10-07-26-1126", "√", "×"]);
    assert.deepEqual(worksheet.getRow(4).values.slice(1), ["10-07-26-1127", "×", "×"]);
    assert.equal(worksheet.getCell("B2").fill.fgColor.argb, "FF92D050");
    assert.equal(worksheet.getCell("C3").fill.fgColor.argb, "FFFF0000");
    assert.equal(worksheet.columnCount, 3);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
