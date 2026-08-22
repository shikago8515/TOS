import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  groupInforNexusValidationDescriptions,
} from "../shared/infornexus-document-feedback.mjs";

const TC_INV_DESCRIPTION_PALETTE = Object.freeze([
  { fill: "FFFFC7CE", font: "FF9C0006" },
  { fill: "FFFCE4D6", font: "FF833C0C" },
  { fill: "FFFFF2CC", font: "FF7F6000" },
  { fill: "FFE2F0D9", font: "FF375623" },
  { fill: "FFDDEBF7", font: "FF1F4E78" },
  { fill: "FFE4DFEC", font: "FF5F497A" },
  { fill: "FFD9EAD3", font: "FF274E13" },
  { fill: "FFF4CCCC", font: "FF660000" },
  { fill: "FFCFE2F3", font: "FF134F5C" },
  { fill: "FFD9D2E9", font: "FF351C75" },
  { fill: "FFFCE5CD", font: "FF783F04" },
  { fill: "FFC9DAF8", font: "FF073763" },
]);

export async function persistTcInvArtifacts(options) {
  const { artifactsDir, exceljs, result, rows, runId } = options;
  await mkdir(artifactsDir, { recursive: true });

  const safeRunId = sanitizeFileSegment(runId || result?.runId || "tc-inv");
  const resultJsonName = `${safeRunId}-tc-inv-result.json`;
  const resultExcelName = `${safeRunId}-tc-inv-result.xlsx`;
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
    throw new Error("TC INV result workbook requires ExcelJS.");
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
    { key: "feedbackTypeLabel", width: 20 },
    { key: "feedbackMessage", width: 90 },
  ];
  worksheet.addRow(["发票号", "是否点击validate", "是否变成approve", "Validate报错类型", "Validate报错信息"]);

  const headerRow = worksheet.getRow(1);
  headerRow.height = 22;
  headerRow.eachCell((cell) => {
    cell.font = { name: "Aptos Narrow", size: 11, bold: true, color: { argb: "FF000000" } };
    cell.alignment = { horizontal: "left", vertical: "middle" };
  });

  const resultRows = buildTcInvResultRows(result);
  const colorByDescription = buildTcInvFeedbackColorMap(resultRows);
  for (const item of resultRows) {
    const row = worksheet.addRow([
      item.invoiceNumber,
      item.validateClicked ? "√" : "×",
      item.becameApprove ? "√" : "×",
      item.feedbackTypeLabel,
      item.feedbackMessage,
    ]);
    row.height = Math.min(120, Math.max(20, (item.feedbackMessage.split("\n").length + 1) * 18));
    row.getCell(1).font = { name: "Aptos Narrow", size: 11, color: { argb: "FF000000" } };
    row.getCell(1).alignment = { horizontal: "left", vertical: "middle" };
    applyStatusCellStyle(row.getCell(2), item.validateClicked);
    applyStatusCellStyle(row.getCell(3), item.becameApprove);
    const descriptionPalette = colorByDescription.get(item.feedbackColorKey);
    applyFeedbackCellStyle(row.getCell(4), item.feedbackType, { palette: descriptionPalette });
    applyFeedbackCellStyle(row.getCell(5), item.feedbackType, {
      palette: descriptionPalette,
      wrapText: true,
    });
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
    const feedback = validateResult?.feedback;
    const validationGroups = getTcInvValidationGroups(feedback);
    const validationErrorMessage = formatTcInvValidationErrors(validationGroups);
    const pageErrorMessage = validationErrorMessage ? "" : formatTcInvPageErrors(feedback?.pageErrors);
    const legacyErrorMessage = validationErrorMessage || pageErrorMessage
      ? ""
      : formatLegacyTcInvErrorMessage(feedback);
    const capturedErrorMessage = validationErrorMessage || pageErrorMessage || legacyErrorMessage;
    const runtimeError = !capturedErrorMessage && item?.ok === false
      ? String(item?.errorMessage || "").trim()
      : "";
    const feedbackType = validationErrorMessage
      ? "validation-error"
      : pageErrorMessage
        ? "page-error"
        : legacyErrorMessage
          ? String(feedback?.type || "validation-error")
          : runtimeError
            ? "runtime-error"
            : "";
    const feedbackTypeLabel = {
      "validation-error": "校验错误",
      "page-error": "页面错误",
      "runtime-error": "运行错误",
    }[feedbackType] || "";
    const resolvedFeedbackMessage = capturedErrorMessage || runtimeError;
    return {
      invoiceNumber,
      validateClicked: validateResult?.clicked === true,
      becameApprove: validateResult?.approveResult?.becameApprove === true,
      feedbackType,
      feedbackTypeLabel,
      feedbackMessage: resolvedFeedbackMessage,
      feedbackColorKey: buildTcInvFeedbackColorKey({
        feedbackMessage: resolvedFeedbackMessage,
        feedbackType,
        validationGroups,
      }),
    };
  });
}

export function buildTcInvFeedbackColorMap(rows = []) {
  const colorByDescription = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = String(row?.feedbackColorKey || "").trim();
    if (!key || colorByDescription.has(key)) continue;
    colorByDescription.set(
      key,
      TC_INV_DESCRIPTION_PALETTE[colorByDescription.size % TC_INV_DESCRIPTION_PALETTE.length],
    );
  }
  return colorByDescription;
}

function formatTcInvValidationErrors(validationGroups) {
  return (Array.isArray(validationGroups) ? validationGroups : [])
    .map((group, index) => {
      const countText = group.count > 1 ? `（同类 ${group.count} 行）` : "";
      return `校验错误 ${index + 1}: ${group.representative}${countText}`;
    })
    .join("\n");
}

function formatTcInvPageErrors(pageErrors) {
  return uniqueTextValues(pageErrors)
    .map((message, index) => `页面错误 ${index + 1}: ${message}`)
    .join("\n");
}

function formatLegacyTcInvErrorMessage(feedback) {
  const type = String(feedback?.type || "").trim();
  if (type !== "validation-error" && type !== "page-error") return "";
  const storedMessage = String(feedback?.message || "").trim();
  if (!storedMessage) return "";
  const errorLines = storedMessage
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^(?:校验错误|页面错误)\s*\d*\s*:/i.test(line));
  return errorLines.length > 0 ? errorLines.join("\n") : storedMessage;
}

function uniqueTextValues(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value || "").replace(/\s+/g, " ").trim())
    .filter(Boolean))];
}

function getTcInvValidationGroups(feedback) {
  const groups = feedback?.validationGroups;
  if (Array.isArray(groups) && groups.length > 0) {
    return groups.map((group) => ({
      signature: String(group?.signature || "").trim(),
      representative: String(group?.representative || "").trim(),
      count: Math.max(1, Number(group?.count || 1)),
    })).filter((group) => group.signature && group.representative);
  }
  return groupInforNexusValidationDescriptions(feedback?.validationErrors);
}

function buildTcInvFeedbackColorKey({ feedbackMessage, feedbackType, validationGroups }) {
  const signatures = (Array.isArray(validationGroups) ? validationGroups : [])
    .map((group) => String(group?.signature || "").trim())
    .filter(Boolean)
    .sort();
  if (signatures.length > 0) {
    return `validation:${signatures.join("||")}`;
  }
  const normalizedMessage = String(feedbackMessage || "").replace(/\s+/g, " ").trim().toLowerCase();
  return normalizedMessage ? `${String(feedbackType || "feedback")}:${normalizedMessage}` : "";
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

function applyFeedbackCellStyle(cell, type, options = {}) {
  const palette = options.palette || {
    "validation-error": { fill: "FFFFC7CE", font: "FF9C0006" },
    "page-error": { fill: "FFF4B183", font: "FF7F3600" },
    warning: { fill: "FFFFEB9C", font: "FF9C6500" },
    "runtime-error": { fill: "FFD9E1F2", font: "FF1F4E78" },
  }[String(type || "")];
  cell.font = {
    name: "Aptos Narrow",
    size: 11,
    color: { argb: palette?.font || "FF000000" },
  };
  cell.alignment = {
    horizontal: "left",
    vertical: "top",
    wrapText: Boolean(options.wrapText),
  };
  if (palette) {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: palette.fill },
    };
  }
}

function countFailedTcInvRows(rows, failedInvoiceNumbers) {
  const failedInvoices = new Set(Array.isArray(failedInvoiceNumbers) ? failedInvoiceNumbers.filter(Boolean) : []);
  if (failedInvoices.size === 0) {
    return 0;
  }
  return rows.filter((row) => failedInvoices.has(row.groupInvoiceNumber || row.invoiceNumber)).length;
}

function sanitizeFileSegment(value) {
  return String(value || "tc-inv")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "tc-inv";
}
