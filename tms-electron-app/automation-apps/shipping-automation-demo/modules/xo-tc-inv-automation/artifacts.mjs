import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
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
  const previewPdfFiles = await persistTcInvPreviewPdfArtifacts({
    artifactsDir,
    result,
    safeRunId,
  });

  return {
    downloadUrls: {
      resultJsonUrl: `/artifacts/${resultJsonName}`,
      resultExcelUrl: `/artifacts/${resultExcelName}`,
      previewPdfFiles,
    },
    previewPdfArtifactCount: previewPdfFiles.length,
    failedRowCount: countFailedTcInvRows(rows, result.failedInvoiceNumbers),
    resultExcelPath,
    resultJsonPath,
  };
}

async function persistTcInvPreviewPdfArtifacts({ artifactsDir, result, safeRunId }) {
  const processedResults = Array.isArray(result?.processedInvoiceResults)
    ? result.processedInvoiceResults
    : [];
  const artifacts = [];

  for (const [index, item] of processedResults.entries()) {
    const previewPdf = item?.previewResult?.validateResult?.previewPdfDownloadResult
      || item?.previewResult?.previewPdfDownloadResult
      || item?.previewPdfDownloadResult;
    const sourcePath = String(previewPdf?.filePath || "").trim();
    if (!previewPdf?.ok || !sourcePath) continue;

    const originalFileName = String(previewPdf.fileName || path.basename(sourcePath) || `invoice-${index + 1}.pdf`);
    const artifactFileName = `${safeRunId}-preview-pdf-${String(index + 1).padStart(4, "0")}-${sanitizeFileSegment(originalFileName)}`;
    const artifactPath = path.join(artifactsDir, artifactFileName);
    try {
      if (path.resolve(sourcePath) !== path.resolve(artifactPath)) {
        await copyFile(sourcePath, artifactPath);
      }
      const fileStat = await stat(artifactPath);
      artifacts.push({
        invoiceNumber: String(item?.invoiceNumber || "").trim(),
        fileName: originalFileName,
        artifactFileName,
        url: `/artifacts/${artifactFileName}`,
        contentType: "application/pdf",
        size: fileStat.size,
      });
    } catch (error) {
      previewPdf.artifactError = error instanceof Error ? error.message : String(error || "Preview PDF artifact persist failed.");
    }
  }

  return artifacts;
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
