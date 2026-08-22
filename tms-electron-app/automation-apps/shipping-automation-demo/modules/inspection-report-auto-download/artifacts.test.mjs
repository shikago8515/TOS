import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

import {
  buildInspectionReportResultRows,
  persistInspectionReportArtifacts,
  resultWorkbookFileName,
  writeInspectionReportResultWorkbook,
} from "./artifacts.mjs";

const require = createRequire(import.meta.url);
const exceljs = require("exceljs");

test("names the result workbook with the local execution date", () => {
  assert.equal(
    resultWorkbookFileName(new Date(2026, 7, 21, 15, 30, 0)),
    "2026-08-21-验货报告下载.xlsx",
  );
  assert.equal(
    resultWorkbookFileName(new Date(2026, 7, 21, 15, 30, 0), 3),
    "2026-08-21-验货报告下载-3.xlsx",
  );
});

function createResult() {
  return {
    ok: false,
    status: "partial",
    runId: "inspection-report-test-run",
    generatedAt: "2026-08-21T08:30:00.000Z",
    message: "验货报告部分完成。",
    inputSourceMode: "report-date",
    reportDateFrom: "2026-08-14",
    reportDateTo: "2026-08-21",
    dateFilterMode: "range",
    inspectors: ["Andy Kang", "Blair Yang"],
    factories: [{ name: "1L8006 DANDONG SLT GARMENT INDUSTRY CO., LTD" }],
    totalPoCount: 3,
    completedPoCount: 2,
    failedPoCount: 1,
    downloadedFileCount: 2,
    downloadConcurrency: 6,
    downloadDirectory: "D:/inspection-report/2026-08-21-report",
    groupResults: [
      {
        no: "0902599925",
        poNumber: "0902599925",
        ok: true,
        fileResults: [{
          downloadSource: "tradebeyond-original-preview-headless-pdf",
          factoryName: "1L8006 DANDONG SLT GARMENT INDUSTRY CO., LTD",
          fileName: "0902599925.pdf",
          filePath: "D:/inspection-report/2026-08-21-report/0902599925.pdf",
          inspectors: ["Andy Kang"],
          reportDate: "2026-08-20",
          reportNo: "QCR2608-100001",
          size: 204800,
          version: 2,
        }],
      },
      {
        no: "0902599983",
        poNumber: "0902599983",
        ok: false,
        error: "TradeBeyond Preview Report 返回加载错误。",
        fileResults: [{
          downloadSource: "tradebeyond-original-preview-headless-pdf",
          factoryName: "1L8006 DANDONG SLT GARMENT INDUSTRY CO., LTD",
          fileName: "0902599983.pdf",
          filePath: "D:/inspection-report/2026-08-21-report/0902599983.pdf",
          inspectors: ["Blair Yang"],
          reportDate: "2026-08-20",
          reportNo: "QCR2608-100002",
          size: 102400,
          version: 1,
        }],
        failedReportResults: [{
          error: "Preview Report 页面加载失败。",
          factoryName: "1L8006 DANDONG SLT GARMENT INDUSTRY CO., LTD",
          inspectors: ["Blair Yang"],
          reportDate: "2026-08-20",
          reportNo: "QCR2608-100003",
          version: 0,
        }],
      },
      {
        no: "0902600000",
        poNumber: "0902600000",
        ok: false,
        noResults: true,
        error: "没有找到验货报告。",
        fileResults: [],
      },
    ],
  };
}

test("builds one result row per downloaded or failed report", () => {
  const rows = buildInspectionReportResultRows(createResult());
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((row) => row.status), [
    "已下载",
    "已下载",
    "下载失败",
    "未找到",
  ]);
  assert.equal(rows[0].poNumber, "0902599925");
  assert.equal(rows[0].reportNo, "QCR2608-100001");
  assert.equal(rows[0].fileSizeKb, 200);
  assert.equal(rows[2].error, "Preview Report 页面加载失败。");
  assert.equal(rows[3].statusKey, "missing");
});

test("writes a styled workbook with summary, filters and colored statuses", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "inspection-report-result-"));
  const outputPath = path.join(tempDirectory, "result.xlsx");
  try {
    await writeInspectionReportResultWorkbook(outputPath, createResult(), exceljs);
    const workbook = new exceljs.Workbook();
    await workbook.xlsx.readFile(outputPath);

    assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["执行摘要", "下载明细"]);
    const summary = workbook.getWorksheet("执行摘要");
    const details = workbook.getWorksheet("下载明细");
    assert.equal(summary.getCell("A1").value, "项目");
    assert.equal(summary.getCell("B2").value, "部分完成");
    assert.equal(summary.getCell("B2").fill.fgColor.argb, "FFFFEB9C");
    assert.equal(details.rowCount, 5);
    assert.deepEqual(details.getRow(1).values.slice(1, 6), ["序号", "PO", "验货报告编号", "报告版本", "结果状态"]);
    assert.equal(details.getCell("B2").value, "0902599925");
    assert.equal(details.getCell("B2").numFmt, "@");
    assert.equal(details.getCell("E2").fill.fgColor.argb, "FFC6EFCE");
    assert.equal(details.getCell("E4").fill.fgColor.argb, "FFFFC7CE");
    assert.equal(details.getCell("E5").fill.fgColor.argb, "FFE7E6E6");
    assert.equal(details.getCell("L4").alignment.wrapText, true);
    assert.equal(details.autoFilter, "A1:N1");
    assert.equal(details.views[0].state, "frozen");
    assert.equal(details.views[0].ySplit, 1);
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("copies the generated workbook to executor artifacts with download URLs", async () => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "inspection-report-artifacts-"));
  const downloadDirectory = path.join(tempDirectory, "downloads");
  const artifactsDir = path.join(tempDirectory, "artifacts");
  const resultExcelPath = path.join(downloadDirectory, "验货报告下载结果.xlsx");
  const result = { ...createResult(), resultExcelPath };
  try {
    await writeInspectionReportResultWorkbook(resultExcelPath, result, exceljs);
    const artifacts = await persistInspectionReportArtifacts({
      artifactsDir,
      result,
      runId: result.runId,
    });
    await access(artifacts.artifactResultExcelPath);
    await access(artifacts.resultJsonPath);
    assert.match(artifacts.downloadUrls.resultExcelUrl, /inspection-report-result\.xlsx$/);
    assert.match(artifacts.downloadUrls.resultJsonUrl, /inspection-report-result\.json$/);
    const artifactBytes = await readFile(artifacts.artifactResultExcelPath);
    assert.equal(artifactBytes.subarray(0, 2).toString("ascii"), "PK");
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});
