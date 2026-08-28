import { createHash } from "node:crypto";
import { copyFile, mkdir, open, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const invoicePdfArtifactLocks = new Map();
const INVOICE_PDF_COPY_MARKER = ".__tos_copy__";

export function buildInvoicePdfFileName(invoiceNumber) {
  const rawInvoiceNumber = String(invoiceNumber || "").trim();
  const safeInvoiceNumber = sanitizeInvoiceFileName(rawInvoiceNumber).slice(0, 120) || "Invoice";
  const needsDisambiguator = safeInvoiceNumber !== rawInvoiceNumber || rawInvoiceNumber.length > 120;
  const disambiguator = needsDisambiguator
    ? `-${createHash("sha256").update(rawInvoiceNumber).digest("hex").slice(0, 10)}`
    : "";
  return sanitizeInvoiceFileName(`TC Invoice ${safeInvoiceNumber}${disambiguator}.pdf`) || "TC Invoice.pdf";
}

export async function reuseOrCreateInvoicePdf(options) {
  const downloadDirectory = path.resolve(String(options?.downloadDirectory || ""));
  const invoiceNumber = String(options?.invoiceNumber || "").trim();
  const create = options?.create;
  if (typeof create !== "function") {
    throw new TypeError("reuseOrCreateInvoicePdf requires a create function.");
  }

  const baseName = buildInvoicePdfFileName(invoiceNumber);
  const lockKey = `${downloadDirectory}\u0000${baseName}`;
  return withInvoicePdfArtifactLock(lockKey, async () => {
    const existingPdf = await findValidExistingInvoicePdf(downloadDirectory, invoiceNumber);
    if (existingPdf) {
      return {
        ...existingPdf,
        reusedExistingFile: true,
      };
    }
    return create();
  });
}

export async function findValidExistingInvoicePdf(downloadDirectory, invoiceNumber) {
  const resolvedDirectory = path.resolve(String(downloadDirectory || ""));
  const baseName = buildInvoicePdfFileName(invoiceNumber);
  let directoryEntries;
  try {
    directoryEntries = await readdir(resolvedDirectory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }

  const parsed = path.parse(baseName);
  const suffixPrefix = `${parsed.name}${INVOICE_PDF_COPY_MARKER}`;
  const candidates = [];
  for (const entry of directoryEntries) {
    if (!entry.isFile()) continue;
    if (entry.name === baseName) {
      candidates.push({ fileName: entry.name, suffixIndex: 0 });
      continue;
    }
    if (!entry.name.startsWith(suffixPrefix) || !entry.name.endsWith(parsed.ext)) continue;
    const suffixText = entry.name.slice(suffixPrefix.length, -parsed.ext.length);
    if (!/^[1-9]\d*$/.test(suffixText)) continue;
    const suffixIndex = Number(suffixText);
    if (!Number.isSafeInteger(suffixIndex)) continue;
    candidates.push({ fileName: entry.name, suffixIndex });
  }

  candidates.sort((left, right) => left.suffixIndex - right.suffixIndex);
  for (const candidate of candidates) {
    const existingPdf = await inspectValidInvoicePdf(
      path.join(resolvedDirectory, candidate.fileName),
      candidate.fileName,
    );
    if (existingPdf) return existingPdf;
  }
  return null;
}

export async function writeUniqueInvoicePdfFile(options) {
  const downloadDirectory = path.resolve(String(options?.downloadDirectory || ""));
  const baseName = buildInvoicePdfFileName(options?.invoiceNumber);
  const parsed = path.parse(baseName);
  await mkdir(downloadDirectory, { recursive: true });

  for (let index = 0; index < 10000; index += 1) {
    const fileName = index === 0
      ? baseName
      : `${parsed.name}${INVOICE_PDF_COPY_MARKER}${index}${parsed.ext}`;
    const filePath = path.join(downloadDirectory, fileName);
    let fileHandle = null;
    try {
      fileHandle = await open(filePath, "wx");
    } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }

    try {
      await fileHandle.writeFile(options?.content);
      return { fileName, filePath };
    } catch (error) {
      await fileHandle.close().catch(() => {});
      fileHandle = null;
      await rm(filePath, { force: true }).catch(() => {});
      throw error;
    } finally {
      await fileHandle?.close().catch(() => {});
    }
  }

  throw new Error(`Unable to reserve a unique file name for ${baseName}.`);
}

async function withInvoicePdfArtifactLock(lockKey, task) {
  const previous = invoicePdfArtifactLocks.get(lockKey) || Promise.resolve();
  let releaseLock;
  const current = new Promise((resolve) => {
    releaseLock = resolve;
  });
  invoicePdfArtifactLocks.set(lockKey, current);
  await previous;
  try {
    return await task();
  } finally {
    releaseLock();
    if (invoicePdfArtifactLocks.get(lockKey) === current) {
      invoicePdfArtifactLocks.delete(lockKey);
    }
  }
}

async function inspectValidInvoicePdf(filePath, fileName) {
  let fileHandle = null;
  try {
    fileHandle = await open(filePath, "r");
    const fileInfo = await fileHandle.stat();
    if (!fileInfo.isFile() || fileInfo.size < 8) return null;
    const header = Buffer.alloc(5);
    const { bytesRead } = await fileHandle.read(header, 0, header.length, 0);
    if (bytesRead !== header.length || header.toString("utf8") !== "%PDF-") return null;
    const tailLength = Math.min(fileInfo.size, 4096);
    const tail = Buffer.alloc(tailLength);
    const tailRead = await fileHandle.read(tail, 0, tailLength, fileInfo.size - tailLength);
    if (!tail.subarray(0, tailRead.bytesRead).includes(Buffer.from("%%EOF"))) return null;
    return {
      fileName,
      filePath,
      contentType: "application/pdf",
      size: fileInfo.size,
      downloadedAt: fileInfo.mtime.toISOString(),
      finalPdfUrl: "",
      pdfRedirectCount: 0,
    };
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  } finally {
    await fileHandle?.close().catch(() => {});
  }
}

export function buildPoAutoDownloadFailureDetails(result, rows = []) {
  const resultRows = Array.isArray(result?.invoiceResults)
    ? result.invoiceResults
    : Array.isArray(result?.poResults)
      ? result.poResults
      : [];
  const byRowIndex = new Map(resultRows.map((item) => [Number(item?.rowIndex || 0), item]));

  return (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const resultRow = byRowIndex.get(Number(row?.rowIndex || 0)) || null;
      if (resultRow?.ok || resultRow?.skipped) return null;
      const invoiceNumber = String(row?.invoiceNumber || row?.poNo || resultRow?.invoiceNumber || resultRow?.poNo || "").trim();
      const reason = String(resultRow?.error || resultRow?.step || result?.message || "Invoice row was not downloaded.").trim();
      return {
        rowIndex: Number(row?.rowIndex || resultRow?.rowIndex || 0),
        invoiceNumber,
        poNo: invoiceNumber,
        status: String(row?.status || resultRow?.status || "").trim(),
        result: resultRow?.skipped ? "skipped" : "failed",
        searchOk: Boolean(resultRow?.searchOk),
        error: reason,
        step: String(resultRow?.step || "").trim(),
        filePath: String(resultRow?.filePath || "").trim(),
        originalRow: row?.originalRow && typeof row.originalRow === "object" ? row.originalRow : {},
      };
    })
    .filter(Boolean);
}

export async function persistPoAutoDownloadArtifacts(options) {
  const { artifactsDir, result, rows, runId, xlsx } = options;
  if (!artifactsDir || !xlsx?.utils || !xlsx?.write) {
    return null;
  }

  await mkdir(artifactsDir, { recursive: true });

  const safeRunId = sanitizeFileSegment(runId || result?.runId || "po-auto-download");
  const resultJsonName = `${safeRunId}-po-auto-download-result.json`;
  const resultExcelName = `${safeRunId}-po-auto-download-result.xlsx`;
  const failedJsonName = `${safeRunId}-po-auto-download-failed-rows.json`;
  const failedExcelName = `${safeRunId}-po-auto-download-failed-rows.xlsx`;
  const resultJsonPath = path.join(artifactsDir, resultJsonName);
  const resultExcelPath = path.join(artifactsDir, resultExcelName);
  const failedJsonPath = path.join(artifactsDir, failedJsonName);
  const failedExcelPath = path.join(artifactsDir, failedExcelName);
  const latestResultJsonPath = path.join(artifactsDir, "po-auto-download-last-result.json");
  const latestResultExcelPath = path.join(artifactsDir, "po-auto-download-last-result.xlsx");
  const latestFailedJsonPath = path.join(artifactsDir, "po-auto-download-last-failed-rows.json");
  const latestFailedExcelPath = path.join(artifactsDir, "po-auto-download-last-failed-rows.xlsx");
  const failedRows = buildPoAutoDownloadFailureDetails(result, rows);
  const invoicePdfFiles = await persistInvoicePdfArtifacts({ artifactsDir, result, safeRunId });

  const artifacts = {
    runId: safeRunId,
    resultJsonPath,
    resultExcelPath,
    failedJsonPath,
    failedExcelPath,
    latestResultJsonPath,
    latestResultExcelPath,
    latestFailedJsonPath,
    latestFailedExcelPath,
    failedRowCount: failedRows.length,
    downloadUrls: {
      resultJsonUrl: `/artifacts/${resultJsonName}`,
      resultExcelUrl: `/artifacts/${resultExcelName}`,
      failedPoJsonUrl: `/artifacts/${failedJsonName}`,
      failedPoExcelUrl: `/artifacts/${failedExcelName}`,
      latestResultJsonUrl: "/artifacts/po-auto-download-last-result.json",
      latestResultExcelUrl: "/artifacts/po-auto-download-last-result.xlsx",
      latestFailedPoJsonUrl: "/artifacts/po-auto-download-last-failed-rows.json",
      latestFailedPoExcelUrl: "/artifacts/po-auto-download-last-failed-rows.xlsx",
      invoicePdfFiles,
    },
  };

  result.failedInvoiceDetails = failedRows;
  result.artifacts = {
    ...(result.artifacts || {}),
    ...artifacts,
  };

  await writeFile(resultJsonPath, JSON.stringify(result, null, 2), "utf8");
  await writeFile(failedJsonPath, JSON.stringify(failedRows, null, 2), "utf8");
  await writePoAutoDownloadResultWorkbook(resultExcelPath, result, rows, failedRows, xlsx);
  await writePoAutoDownloadFailedWorkbook(failedExcelPath, failedRows, xlsx);

  await writeFile(latestResultJsonPath, JSON.stringify(result, null, 2), "utf8");
  await writeFile(latestFailedJsonPath, JSON.stringify(failedRows, null, 2), "utf8");
  await writePoAutoDownloadResultWorkbook(latestResultExcelPath, result, rows, failedRows, xlsx);
  await writePoAutoDownloadFailedWorkbook(latestFailedExcelPath, failedRows, xlsx);

  return artifacts;
}

async function persistInvoicePdfArtifacts({ artifactsDir, result, safeRunId }) {
  const resultRows = Array.isArray(result?.invoiceResults)
    ? result.invoiceResults
    : Array.isArray(result?.poResults)
      ? result.poResults
      : [];
  const invoicePdfFiles = [];

  for (const [index, item] of resultRows.filter((row) => row?.ok && row?.filePath).entries()) {
    const sourcePath = path.resolve(String(item.filePath).trim());
    const originalFileName = String(item.fileName || path.basename(sourcePath) || `invoice-${index + 1}.pdf`).trim();
    const sourceBaseName = sanitizeFileSegment(path.parse(originalFileName).name || `invoice-${index + 1}`);
    const sequence = String(index + 1).padStart(2, "0");
    const artifactFileName = `${safeRunId}-invoice-pdf-${sequence}-${sourceBaseName}.pdf`;
    const artifactPath = path.resolve(artifactsDir, artifactFileName);

    try {
      if (sourcePath !== artifactPath) await copyFile(sourcePath, artifactPath);
      const fileStat = await stat(artifactPath);
      invoicePdfFiles.push({
        invoiceNumber: String(item.invoiceNumber || item.poNo || "").trim(),
        fileName: originalFileName,
        artifactFileName,
        url: `/artifacts/${artifactFileName}`,
        contentType: "application/pdf",
        size: fileStat.size,
      });
    } catch (error) {
      item.artifactError = error instanceof Error ? error.message : String(error || "Invoice PDF artifact persist failed.");
    }
  }

  result.invoicePdfArtifactFiles = invoicePdfFiles;
  return invoicePdfFiles;
}

async function writePoAutoDownloadResultWorkbook(targetPath, result, rows, failedRows, xlsx) {
  const workbook = xlsx.utils.book_new();
  const resultRows = Array.isArray(result?.invoiceResults)
    ? result.invoiceResults
    : Array.isArray(result?.poResults)
      ? result.poResults
      : [];
  const resultByRowIndex = new Map(resultRows.map((item) => [Number(item?.rowIndex || 0), item]));
  const failedRowIndexSet = new Set(failedRows.map((item) => Number(item.rowIndex || 0)));

  const summaryRows = [
    { 字段: "模块", 值: "Invoice 自动下载" },
    { 字段: "执行结果", 值: resolvePoAutoDownloadResultLabel(result, failedRows) },
    { 字段: "消息", 值: result?.message || "" },
    { 字段: "文件", 值: result?.inputFileName || "" },
    { 字段: "Invoice 总数", 值: Number(result?.totalInvoiceCount ?? result?.totalPoCount ?? rows.length) },
    { 字段: "已下载", 值: Number(result?.downloadedInvoiceCount ?? result?.downloadedPoCount ?? 0) },
    { 字段: "失败", 值: Number(result?.failedInvoiceCount ?? result?.failedPoCount ?? failedRows.length) },
    { 字段: "跳过", 值: Number(result?.skippedInvoiceCount ?? 0) },
    { 字段: "并发", 值: Number(result?.downloadConcurrency ?? result?.requestConcurrency ?? 0) },
    { 字段: "保存目录", 值: result?.downloadDirectory || "" },
    { 字段: "生成时间", 值: result?.generatedAt || "" },
  ];
  const summarySheet = xlsx.utils.json_to_sheet(summaryRows);
  applySheetBasics(summarySheet, summaryRows.length + 1, 2);
  xlsx.utils.book_append_sheet(workbook, summarySheet, "执行摘要");

  const detailRows = (Array.isArray(rows) ? rows : []).map((row) => {
    const resultRow = resultByRowIndex.get(Number(row?.rowIndex || 0)) || {};
    const ok = Boolean(resultRow.ok);
    const original = row?.originalRow && typeof row.originalRow === "object" ? row.originalRow : {};
    return {
      ...original,
      Excel行号: row?.rowIndex || "",
      识别Invoice: row?.invoiceNumber || row?.poNo || "",
      识别STATUS: row?.status || "",
      下载结果: ok ? "成功" : (resultRow.skipped ? "跳过" : "失败"),
      失败原因: ok ? "" : String(resultRow.error || resultRow.step || result?.message || "").trim(),
      保存文件: resultRow.filePath || "",
    };
  });
  const detailSheet = xlsx.utils.json_to_sheet(detailRows);
  applySheetBasics(detailSheet, detailRows.length + 1, inferColumnCount(detailRows));
  applyFailedRowStyles(detailSheet, detailRows, failedRowIndexSet, xlsx);
  xlsx.utils.book_append_sheet(workbook, detailSheet, "上传明细");

  const fileRows = resultRows
    .filter((item) => item?.ok)
    .map((item) => ({
      Invoice: item.invoiceNumber || item.poNo || "",
      文件名: item.fileName || "",
      保存路径: item.filePath || "",
      大小: item.size || "",
      PDF地址: item.pdfUrl || "",
    }));
  const fileSheet = xlsx.utils.json_to_sheet(fileRows);
  applySheetBasics(fileSheet, fileRows.length + 1, 5);
  xlsx.utils.book_append_sheet(workbook, fileSheet, "已下载文件");

  const buffer = xlsx.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
    cellStyles: true,
  });
  await writeFile(targetPath, buffer);
}

async function writePoAutoDownloadFailedWorkbook(targetPath, failedRows, xlsx) {
  const exportRows = failedRows.map((row) => ({
    ...(row.originalRow || {}),
    Excel行号: row.rowIndex || "",
    识别Invoice: row.invoiceNumber || "",
    识别STATUS: row.status || "",
    下载结果: row.result === "skipped" ? "跳过" : "失败",
    失败阶段: row.step || "",
    失败原因: row.error || "",
  }));
  const worksheet = xlsx.utils.json_to_sheet(exportRows, {
    header: exportRows.length > 0
      ? undefined
      : ["Excel行号", "识别Invoice", "识别STATUS", "下载结果", "失败阶段", "失败原因"],
  });
  applySheetBasics(worksheet, exportRows.length + 1, inferColumnCount(exportRows));
  applyAllDataRowStyle(worksheet, exportRows.length, xlsx, failureCellStyle());
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, worksheet, "失败明细");

  const buffer = xlsx.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
    cellStyles: true,
  });
  await writeFile(targetPath, buffer);
}

function resolvePoAutoDownloadResultLabel(result, failedRows) {
  const downloadedCount = Number(result?.downloadedInvoiceCount ?? result?.downloadedPoCount ?? 0);
  const failedCount = Number(result?.failedInvoiceCount ?? result?.failedPoCount ?? failedRows.length);
  if (result?.ok && failedCount === 0) return "成功";
  if (downloadedCount > 0) return "部分成功";
  return "失败";
}

function applySheetBasics(worksheet, rowCount, columnCount) {
  if (!worksheet || columnCount <= 0) return;
  worksheet["!cols"] = Array.from({ length: columnCount }, () => ({ wch: 22 }));
  const range = worksheet["!ref"];
  if (!range) return;
  const decoded = decodeRange(range);
  for (let col = decoded.s.c; col <= decoded.e.c; col += 1) {
    const address = encodeCell(0, col);
    if (worksheet[address]) {
      worksheet[address].s = headerCellStyle();
    }
  }
  worksheet["!autofilter"] = { ref: range };
  worksheet["!freeze"] = { xSplit: 0, ySplit: rowCount > 1 ? 1 : 0 };
}

function applyFailedRowStyles(worksheet, rows, failedRowIndexSet, xlsx) {
  if (!worksheet || !Array.isArray(rows) || failedRowIndexSet.size === 0) return;
  const range = worksheet["!ref"];
  if (!range) return;
  const decoded = decodeRange(range);
  rows.forEach((row, index) => {
    if (!failedRowIndexSet.has(Number(row.Excel行号 || 0))) return;
    for (let col = decoded.s.c; col <= decoded.e.c; col += 1) {
      const address = encodeCell(index + 1, col);
      if (worksheet[address]) worksheet[address].s = failureCellStyle();
    }
  });
}

function applyAllDataRowStyle(worksheet, rowCount, xlsx, style) {
  if (!worksheet || rowCount <= 0) return;
  const range = worksheet["!ref"];
  if (!range) return;
  const decoded = decodeRange(range);
  for (let row = 1; row <= rowCount; row += 1) {
    for (let col = decoded.s.c; col <= decoded.e.c; col += 1) {
      const address = encodeCell(row, col);
      if (worksheet[address]) worksheet[address].s = style;
    }
  }
}

function headerCellStyle() {
  return {
    font: { bold: true, color: { rgb: "FFFFFF" } },
    fill: { fgColor: { rgb: "0F766E" } },
    alignment: { vertical: "center", wrapText: true },
  };
}

function failureCellStyle() {
  return {
    font: { color: { rgb: "991B1B" } },
    fill: { fgColor: { rgb: "FEE2E2" } },
    alignment: { vertical: "center", wrapText: true },
  };
}

function inferColumnCount(rows) {
  const first = Array.isArray(rows) ? rows.find((row) => row && typeof row === "object") : null;
  return first ? Object.keys(first).length : 6;
}

function decodeRange(ref) {
  const [start, end] = String(ref || "A1:A1").split(":");
  return { s: decodeCell(start), e: decodeCell(end || start) };
}

function decodeCell(address) {
  const match = String(address || "A1").match(/^([A-Z]+)(\d+)$/i);
  if (!match) return { r: 0, c: 0 };
  let col = 0;
  for (const char of match[1].toUpperCase()) {
    col = col * 26 + (char.charCodeAt(0) - 64);
  }
  return { r: Number(match[2]) - 1, c: col - 1 };
}

function encodeCell(row, col) {
  let column = "";
  let value = col + 1;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    column = String.fromCharCode(65 + remainder) + column;
    value = Math.floor((value - 1) / 26);
  }
  return `${column}${row + 1}`;
}

function sanitizeFileSegment(value) {
  return String(value || "po-auto-download")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96) || "po-auto-download";
}

function sanitizeInvoiceFileName(value) {
  return String(value || "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
    .replace(/\.__tos_copy__/gi, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}
