import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

import { buildTcInvResultRows, persistTcInvArtifacts, writeTcInvResultWorkbook } from "./artifacts.mjs";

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

function createStressResult(invoiceCount = 500) {
  const invoiceNumbers = Array.from(
    { length: invoiceCount },
    (_, index) => `INV-${String(index + 1).padStart(4, "0")}`,
  );
  return {
    invoiceNumbers,
    processedInvoiceResults: invoiceNumbers.map((invoiceNumber, index) => {
      const validateClicked = index % 5 !== 0;
      const becameApprove = validateClicked && index % 3 !== 0;
      return {
        invoiceNumber,
        ok: index % 11 !== 0,
        previewResult: {
          validateResult: {
            clicked: validateClicked,
            approveResult: {
              becameApprove,
              visible: becameApprove,
            },
          },
        },
      };
    }),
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
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tc-inv-result-"));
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

test("writes and verifies one 500-invoice result workbook", { timeout: 30000 }, async () => {
  const stressResult = createStressResult(500);
  const expectedRows = buildTcInvResultRows(stressResult);
  assert.equal(expectedRows.length, 500);
  assert.deepEqual(expectedRows[0], {
    invoiceNumber: "INV-0001",
    validateClicked: false,
    becameApprove: false,
  });
  assert.equal(expectedRows[499].invoiceNumber, "INV-0500");

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tc-inv-stress-"));
  const outputPath = path.join(tempDirectory, "result-500.xlsx");

  try {
    await writeTcInvResultWorkbook(outputPath, stressResult, exceljs);
    const workbook = new exceljs.Workbook();
    await workbook.xlsx.readFile(outputPath);
    assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["结果"]);

    const worksheet = workbook.getWorksheet("结果");
    assert.equal(worksheet.rowCount, 501);
    assert.equal(worksheet.columnCount, 3);
    for (let index = 0; index < expectedRows.length; index += 1) {
      const expected = expectedRows[index];
      const row = worksheet.getRow(index + 2);
      assert.equal(row.getCell(1).value, expected.invoiceNumber);
      assert.equal(row.getCell(2).value, expected.validateClicked ? "√" : "×");
      assert.equal(row.getCell(3).value, expected.becameApprove ? "√" : "×");
      assert.equal(
        row.getCell(2).fill.fgColor.argb,
        expected.validateClicked ? "FF92D050" : "FFFF0000",
      );
      assert.equal(
        row.getCell(3).fill.fgColor.argb,
        expected.becameApprove ? "FF92D050" : "FFFF0000",
      );
    }
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("copies downloaded Preview PDFs into executor artifacts", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "tc-inv-pdf-artifact-"));
  const sourcePdfPath = path.join(tempDirectory, "downloaded", "TC Invoice 1001.pdf");
  const artifactsDirectory = path.join(tempDirectory, "artifacts");
  const result = createResult();
  result.processedInvoiceResults[0].previewResult.validateResult.previewPdfDownloadResult = {
    ok: true,
    filePath: sourcePdfPath,
    fileName: "TC Invoice 1001.pdf",
  };

  try {
    await mkdir(path.dirname(sourcePdfPath), { recursive: true });
    await writeFile(sourcePdfPath, Buffer.from("%PDF-tc-inv"));
    const artifacts = await persistTcInvArtifacts({
      artifactsDir: artifactsDirectory,
      exceljs,
      result,
      rows: [],
      runId: "run-tc-1001",
    });

    assert.equal(artifacts.downloadUrls.previewPdfFiles.length, 1);
    const archived = artifacts.downloadUrls.previewPdfFiles[0];
    assert.equal(archived.invoiceNumber, "10-07-26-1125");
    assert.equal(archived.contentType, "application/pdf");
    assert.deepEqual(
      await readFile(path.join(artifactsDirectory, archived.artifactFileName)),
      Buffer.from("%PDF-tc-inv"),
    );
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
