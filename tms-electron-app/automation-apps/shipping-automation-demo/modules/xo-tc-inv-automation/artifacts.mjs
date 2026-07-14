import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export async function persistTcInvArtifacts(options) {
  const { artifactsDir, exceljs, result, rows, runId } = options;
  await mkdir(artifactsDir, { recursive: true });

  const safeRunId = sanitizeFileSegment(runId || result?.runId || "xo-tc-inv");
  const resultJsonName = `${safeRunId}-xo-tc-inv-result.json`;
  const resultExcelName = `${safeRunId}-xo-tc-inv-result.xlsx`;
  const resultJsonPath = path.join(artifactsDir, resultJsonName);
  const resultExcelPath = path.join(artifactsDir, resultExcelName);

  await writeFile(resultJsonPath, JSON.stringify(result, null, 2), "utf8");
  await writeTcInvResultWorkbook(resultExcelPath, result, exceljs);

  return {
    downloadUrls: {
      resultJsonUrl: `/artifacts/${resultJsonName}`,
      resultExcelUrl: `/artifacts/${resultExcelName}`,
    },
    failedRowCount: countFailedTcInvRows(rows, result.failedInvoiceNumbers),
    resultExcelPath,
    resultJsonPath,
  };
}

export async function writeTcInvResultWorkbook(targetPath, result, exceljs) {
  if (!exceljs?.Workbook) {
    throw new Error("XO TC INV result workbook requires ExcelJS.");
  }

  const workbook = new exceljs.Workbook();
  workbook.creator = "TOS";
  workbook.created = new Date();
  const worksheet = workbook.addWorksheet("结果", {
    properties: { defaultRowHeight: 20 },
    views: [{ state: "frozen", ySplit: 1, activeCell: "A2", showGridLines: true }],
  });

  worksheet.columns = [
    { key: "invoiceNumber", width: 18 },
    { key: "validateClicked", width: 20 },
    { key: "becameApprove", width: 20 },
  ];
  worksheet.addRow(["发票号", "是否点击validate", "是否变成approve"]);

  const headerRow = worksheet.getRow(1);
  headerRow.height = 22;
  headerRow.eachCell((cell) => {
    cell.font = { name: "Aptos Narrow", size: 11, bold: true, color: { argb: "FF000000" } };
    cell.alignment = { horizontal: "left", vertical: "middle" };
  });

  for (const item of buildTcInvResultRows(result)) {
    const row = worksheet.addRow([
      item.invoiceNumber,
      item.validateClicked ? "√" : "×",
      item.becameApprove ? "√" : "×",
    ]);
    row.height = 20;
    row.getCell(1).font = { name: "Aptos Narrow", size: 11, color: { argb: "FF000000" } };
    row.getCell(1).alignment = { horizontal: "left", vertical: "middle" };
    applyStatusCellStyle(row.getCell(2), item.validateClicked);
    applyStatusCellStyle(row.getCell(3), item.becameApprove);
  }

  const buffer = await workbook.xlsx.writeBuffer();
  await writeFile(targetPath, buffer);
}

export function buildTcInvResultRows(result) {
  const processedResults = Array.isArray(result?.processedInvoiceResults)
    ? result.processedInvoiceResults
    : [];
  const processedByInvoice = new Map();
  for (const item of processedResults) {
    const invoiceNumber = String(item?.invoiceNumber || "").trim();
    if (invoiceNumber) {
      processedByInvoice.set(invoiceNumber, item);
    }
  }

  const invoiceNumbers = [];
  const seen = new Set();
  for (const value of [...(Array.isArray(result?.invoiceNumbers) ? result.invoiceNumbers : []), ...processedByInvoice.keys()]) {
    const invoiceNumber = String(value || "").trim();
    if (!invoiceNumber || seen.has(invoiceNumber)) {
      continue;
    }
    seen.add(invoiceNumber);
    invoiceNumbers.push(invoiceNumber);
  }

  return invoiceNumbers.map((invoiceNumber) => {
    const item = processedByInvoice.get(invoiceNumber);
    const validateResult = item?.previewResult?.validateResult;
    return {
      invoiceNumber,
      validateClicked: validateResult?.clicked === true,
      becameApprove: validateResult?.approveResult?.becameApprove === true,
    };
  });
}

function applyStatusCellStyle(cell, successful) {
  cell.font = { name: "Aptos Narrow", size: 11, color: { argb: "FF000000" } };
  cell.alignment = { horizontal: "left", vertical: "middle" };
  cell.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: successful ? "FF92D050" : "FFFF0000" },
  };
}

function countFailedTcInvRows(rows, failedInvoiceNumbers) {
  const failedInvoices = new Set(Array.isArray(failedInvoiceNumbers) ? failedInvoiceNumbers.filter(Boolean) : []);
  if (failedInvoices.size === 0) {
    return 0;
  }
  return rows.filter((row) => failedInvoices.has(row.groupInvoiceNumber || row.invoiceNumber)).length;
}

function sanitizeFileSegment(value) {
  return String(value || "xo-tc-inv")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "xo-tc-inv";
}
