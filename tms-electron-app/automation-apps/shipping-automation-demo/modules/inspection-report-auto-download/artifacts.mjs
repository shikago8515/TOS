import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const RESULT_WORKBOOK_LABEL = "验货报告下载";
const HEADER_FILL = "FF0F766E";
const HEADER_FONT = "FFFFFFFF";
const BORDER_COLOR = "FFD9E2E8";

const STATUS_STYLES = Object.freeze({
  downloaded: { fill: "FFC6EFCE", font: "FF006100" },
  resumed: { fill: "FFDDEBF7", font: "FF1F4E78" },
  failed: { fill: "FFFFC7CE", font: "FF9C0006" },
  pending: { fill: "FFFFEB9C", font: "FF9C6500" },
  missing: { fill: "FFE7E6E6", font: "FF595959" },
});

export async function persistInspectionReportArtifacts(options) {
  const {
    artifactsDir,
    result,
    runId,
  } = options;
  if (!artifactsDir) {
    throw new Error("Inspection Report artifacts directory is required.");
  }

  await mkdir(artifactsDir, { recursive: true });
  const safeRunId = sanitizeFileSegment(runId || result?.runId || "inspection-report");
  const resultJsonName = `${safeRunId}-inspection-report-result.json`;
  const resultExcelName = `${safeRunId}-inspection-report-result.xlsx`;
  const resultJsonPath = path.join(artifactsDir, resultJsonName);
  const artifactResultExcelPath = path.join(artifactsDir, resultExcelName);
  const resultExcelPath = String(result?.resultExcelPath || "").trim();
  if (!resultExcelPath) {
    throw new Error("Inspection Report result workbook was not generated.");
  }

  await writeFile(resultJsonPath, JSON.stringify(result, null, 2), "utf8");
  if (path.resolve(resultExcelPath) !== path.resolve(artifactResultExcelPath)) {
    await copyFile(resultExcelPath, artifactResultExcelPath);
  }

  return {
    downloadUrls: {
      resultExcelUrl: `/artifacts/${resultExcelName}`,
      resultJsonUrl: `/artifacts/${resultJsonName}`,
    },
    artifactResultExcelPath,
    resultExcelPath,
    resultJsonPath,
  };
}

export async function writeInspectionReportResultWorkbook(targetPath, result, exceljs) {
  if (!exceljs?.Workbook) {
    throw new Error("Inspection Report result workbook requires ExcelJS.");
  }

  await mkdir(path.dirname(targetPath), { recursive: true });
  const workbook = new exceljs.Workbook();
  workbook.creator = "TOS";
  workbook.company = "TOS Workstation";
  workbook.created = new Date();
  workbook.modified = new Date();

  writeSummaryWorksheet(workbook, result);
  writeDetailWorksheet(workbook, buildInspectionReportResultRows(result));

  const buffer = await workbook.xlsx.writeBuffer();
  await writeFile(targetPath, buffer);
  return targetPath;
}

export function buildInspectionReportResultRows(result = {}) {
  const rows = [];
  const generatedAt = String(result.generatedAt || new Date().toISOString());
  const groups = Array.isArray(result.groupResults) ? result.groupResults : [];

  for (const group of groups) {
    const poNumber = String(group?.poNumber || group?.successfulPoNumber || group?.poNumbers?.[0] || group?.no || "").trim();
    const fileResults = Array.isArray(group?.fileResults) ? group.fileResults : [];
    const failedReportResults = Array.isArray(group?.failedReportResults)
      ? group.failedReportResults
      : Array.isArray(group?.permanentFailedReportResults)
        ? group.permanentFailedReportResults
        : [];
    const resumed = Boolean(group?.resumedFromCheckpoint);

    for (const file of fileResults) {
      rows.push({
        poNumber,
        reportNo: String(file?.reportNo || "").trim(),
        version: normalizeVersion(file?.version),
        status: resumed ? "断点复用" : "已下载",
        statusKey: resumed ? "resumed" : "downloaded",
        fileName: String(file?.fileName || path.basename(String(file?.filePath || ""))).trim(),
        filePath: String(file?.filePath || "").trim(),
        fileSizeKb: normalizeFileSizeKb(file?.size),
        reportDate: String(file?.reportDate || "").trim(),
        inspectors: joinTextValues(file?.inspectors),
        factoryName: String(file?.factoryName || group?.factoryName || "").trim(),
        downloadSource: formatDownloadSource(file?.downloadSource || group?.downloadSource),
        error: "",
        completedAt: generatedAt,
      });
    }

    for (const failure of failedReportResults) {
      rows.push({
        poNumber,
        reportNo: String(failure?.reportNo || "").trim(),
        version: normalizeVersion(failure?.version),
        status: group?.retryPending ? "待重试" : "下载失败",
        statusKey: group?.retryPending ? "pending" : "failed",
        fileName: "",
        filePath: "",
        fileSizeKb: null,
        reportDate: String(failure?.reportDate || "").trim(),
        inspectors: joinTextValues(failure?.inspectors),
        factoryName: String(failure?.factoryName || group?.factoryName || "").trim(),
        downloadSource: "隐藏 Chromium 原页打印",
        error: String(failure?.error || group?.error || "验货报告下载失败。").trim(),
        completedAt: generatedAt,
      });
    }

    if (fileResults.length === 0 && failedReportResults.length === 0) {
      const missing = Boolean(group?.noResults);
      const pending = Boolean(group?.retryPending);
      rows.push({
        poNumber,
        reportNo: joinTextValues(group?.reportNumbers),
        version: null,
        status: pending ? "待重试" : missing ? "未找到" : group?.ok ? "已完成" : "下载失败",
        statusKey: pending ? "pending" : missing ? "missing" : group?.ok ? "downloaded" : "failed",
        fileName: "",
        filePath: "",
        fileSizeKb: null,
        reportDate: "",
        inspectors: "",
        factoryName: String(group?.factoryName || "").trim(),
        downloadSource: formatDownloadSource(group?.downloadSource),
        error: String(group?.error || "").trim(),
        completedAt: generatedAt,
      });
    }
  }

  return rows;
}

export function resultWorkbookFileName(value = new Date(), sequence = 0) {
  const date = value instanceof Date ? value : new Date(value);
  const safeDate = Number.isFinite(date.getTime()) ? date : new Date();
  const year = String(safeDate.getFullYear()).padStart(4, "0");
  const month = String(safeDate.getMonth() + 1).padStart(2, "0");
  const day = String(safeDate.getDate()).padStart(2, "0");
  const normalizedSequence = Number.isFinite(Number(sequence))
    ? Math.max(0, Math.trunc(Number(sequence)))
    : 0;
  const suffix = normalizedSequence > 0 ? `-${normalizedSequence}` : "";
  return `${year}-${month}-${day}-${RESULT_WORKBOOK_LABEL}${suffix}.xlsx`;
}

function writeSummaryWorksheet(workbook, result) {
  const worksheet = workbook.addWorksheet("执行摘要", {
    properties: { defaultRowHeight: 21 },
    views: [{ state: "frozen", ySplit: 1, activeCell: "A2", showGridLines: false }],
  });
  worksheet.columns = [
    { key: "label", width: 28 },
    { key: "value", width: 82 },
  ];
  worksheet.addRow(["项目", "结果"]);
  const summaryRows = [
    ["执行状态", formatRunStatus(result.status, result.ok)],
    ["执行说明", String(result.message || "")],
    ["输入方式", formatInputSourceMode(result.inputSourceMode)],
    ["Report Date", formatReportDateCriteria(result)],
    ["验货人", joinTextValues(result.inspectors)],
    ["工厂", joinFactoryValues(result.factories)],
    ["PO 总数", Number(result.totalPoCount || result.totalGroupCount || 0)],
    ["成功 PO", Number(result.downloadedPoCount || result.completedPoCount || 0)],
    ["失败 PO", Number(result.failedPoCount || result.failedInspectionReportCount || 0)],
    ["PDF 文件", Number(result.downloadedFileCount || 0)],
    ["并发数", Number(result.downloadConcurrency || 0)],
    ["保存目录", String(result.downloadDirectory || "")],
    ["完成时间", String(result.generatedAt || "")],
  ];
  for (const row of summaryRows) worksheet.addRow(row);

  styleHeaderRow(worksheet.getRow(1));
  worksheet.autoFilter = { from: "A1", to: "B1" };
  worksheet.getColumn(1).font = { name: "Aptos Narrow", size: 11, bold: true, color: { argb: "FF334155" } };
  worksheet.getColumn(2).font = { name: "Aptos Narrow", size: 11, color: { argb: "FF0F172A" } };
  worksheet.getColumn(2).alignment = { horizontal: "left", vertical: "top", wrapText: true };
  worksheet.getRow(2).getCell(2).fill = statusCellStyle(result.status === "success" ? "downloaded" : result.status === "partial" ? "pending" : "failed").fill;
  worksheet.getRow(2).getCell(2).font = statusCellStyle(result.status === "success" ? "downloaded" : result.status === "partial" ? "pending" : "failed").font;
  applyWorksheetBorders(worksheet, 1, worksheet.rowCount, 1, 2);
}

function writeDetailWorksheet(workbook, rows) {
  const worksheet = workbook.addWorksheet("下载明细", {
    properties: { defaultRowHeight: 21 },
    views: [{ state: "frozen", ySplit: 1, activeCell: "A2", showGridLines: false }],
  });
  worksheet.columns = [
    { key: "sequence", width: 8 },
    { key: "poNumber", width: 18 },
    { key: "reportNo", width: 22 },
    { key: "version", width: 12 },
    { key: "status", width: 14 },
    { key: "fileName", width: 28 },
    { key: "fileSizeKb", width: 15 },
    { key: "reportDate", width: 16 },
    { key: "inspectors", width: 30 },
    { key: "factoryName", width: 46 },
    { key: "downloadSource", width: 28 },
    { key: "error", width: 70 },
    { key: "completedAt", width: 24 },
    { key: "filePath", width: 72 },
  ];
  worksheet.addRow([
    "序号",
    "PO",
    "验货报告编号",
    "报告版本",
    "结果状态",
    "PDF 文件名",
    "文件大小（KB）",
    "Report Date",
    "Inspector(s)",
    "Factory Name",
    "下载方式",
    "失败原因",
    "完成时间",
    "本机文件路径",
  ]);
  styleHeaderRow(worksheet.getRow(1));

  rows.forEach((item, index) => {
    const row = worksheet.addRow([
      index + 1,
      item.poNumber,
      displayResultValue(item.reportNo),
      item.version,
      item.status,
      displayResultValue(item.fileName),
      item.fileSizeKb,
      displayResultValue(item.reportDate),
      displayResultValue(item.inspectors),
      displayResultValue(item.factoryName),
      displayResultValue(item.downloadSource),
      displayResultValue(item.error),
      item.completedAt,
      displayResultValue(item.filePath),
    ]);
    row.font = { name: "Aptos Narrow", size: 11, color: { argb: "FF0F172A" } };
    row.alignment = { horizontal: "left", vertical: "top", wrapText: false };
    row.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
    row.getCell(4).alignment = { horizontal: "center", vertical: "middle" };
    row.getCell(5).alignment = { horizontal: "center", vertical: "middle" };
    row.getCell(7).alignment = { horizontal: "right", vertical: "middle" };
    row.getCell(12).alignment = { horizontal: "left", vertical: "top", wrapText: true };
    row.getCell(14).alignment = { horizontal: "left", vertical: "top", wrapText: true };
    const style = statusCellStyle(item.statusKey);
    row.getCell(5).fill = style.fill;
    row.getCell(5).font = style.font;
    if (item.error) {
      row.getCell(12).fill = statusCellStyle("failed").fill;
      row.getCell(12).font = statusCellStyle("failed").font;
      row.height = Math.min(90, Math.max(22, Math.ceil(item.error.length / 54) * 18));
    }
  });

  worksheet.autoFilter = { from: "A1", to: "N1" };
  worksheet.getColumn(2).numFmt = "@";
  worksheet.getColumn(3).numFmt = "@";
  worksheet.getColumn(4).numFmt = "0";
  worksheet.getColumn(7).numFmt = "0.00";
  worksheet.getColumn(8).numFmt = "yyyy-mm-dd";
  applyWorksheetBorders(worksheet, 1, Math.max(1, worksheet.rowCount), 1, 14);
}

function styleHeaderRow(row) {
  row.height = 24;
  row.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEADER_FILL } };
    cell.font = { name: "Aptos Narrow", size: 11, bold: true, color: { argb: HEADER_FONT } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });
}

function applyWorksheetBorders(worksheet, startRow, endRow, startColumn, endColumn) {
  for (let rowIndex = startRow; rowIndex <= endRow; rowIndex += 1) {
    const row = worksheet.getRow(rowIndex);
    for (let columnIndex = startColumn; columnIndex <= endColumn; columnIndex += 1) {
      row.getCell(columnIndex).border = {
        bottom: { style: "thin", color: { argb: BORDER_COLOR } },
      };
    }
  }
}

function statusCellStyle(statusKey) {
  const palette = STATUS_STYLES[statusKey] || STATUS_STYLES.missing;
  return {
    fill: { type: "pattern", pattern: "solid", fgColor: { argb: palette.fill } },
    font: { name: "Aptos Narrow", size: 11, bold: true, color: { argb: palette.font } },
  };
}

function normalizeVersion(value) {
  const version = Number(value);
  return Number.isFinite(version) ? Math.max(0, Math.floor(version)) : null;
}

function normalizeFileSizeKb(value) {
  const bytes = Number(value);
  return Number.isFinite(bytes) && bytes >= 0 ? Math.round((bytes / 1024) * 100) / 100 : null;
}

function joinTextValues(values) {
  const source = Array.isArray(values) ? values : [values];
  return Array.from(new Set(source
    .map((value) => String(value || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)))
    .join("、");
}

function joinFactoryValues(values) {
  const source = Array.isArray(values) ? values : [values];
  return Array.from(new Set(source
    .map((value) => String(value?.name || value?.label || value || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)))
    .join("、");
}

function formatInputSourceMode(value) {
  return {
    "manual-po": "手动输入 PO",
    excel: "上传 Excel",
    "manual-and-excel": "手动 PO + Excel",
    "report-date": "筛选下载",
  }[String(value || "").trim()] || String(value || "").trim();
}

function formatReportDateCriteria(result) {
  const from = String(result.reportDateFrom || "").trim();
  const to = String(result.reportDateTo || "").trim();
  if (!from) return "未限制";
  return String(result.dateFilterMode || "after") === "range" && to
    ? `${from} 至 ${to}`
    : `${from} 之后`;
}

function formatRunStatus(status, ok) {
  return {
    success: "全部成功",
    partial: "部分完成",
    failed: "失败",
    interrupted: "已中断",
  }[String(status || "").trim().toLowerCase()] || (ok ? "全部成功" : "失败");
}

function formatDownloadSource(value) {
  const source = String(value || "").trim();
  if (source === "tradebeyond-original-preview-headless-pdf") {
    return "隐藏 Chromium 原页打印";
  }
  return source;
}

function displayResultValue(value) {
  const text = String(value ?? "").trim();
  return text || "—";
}

function sanitizeFileSegment(value) {
  return String(value || "inspection-report")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "inspection-report";
}
