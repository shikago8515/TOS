import {
  SAMPLE_AUTOMATION_ID,
  SAMPLE_AUTOMATION_INPUT_MODE,
} from "./module-definition.mjs";
import { normalizeSampleCheckpointConfig } from "./checkpoint.mjs";
import { assertValidSampleAutomationWorkbookRows } from "./workbook.mjs";

export function prepareSampleAutomationRequest(body, deps) {
  const credentials = deps.resolveCredentials(body);
  const headless = deps.resolveRunHeadless(body);
  const inputFileName = deps.normalizeUploadFileName(body);
  const poRows = normalizeSamplePdfPoRows(deps.extractPoRowsFromWorkbookPayload(body, {
    isXinlongtaiWorkbook: false,
  }));
  const downloadPreviewPdf = deps.shouldDownloadPreviewPdf(body);
  const previewPdfDownloadRootDirectory = downloadPreviewPdf
    ? deps.resolveShippingPreviewPdfDownloadDirectory(body, "VENT")
    : "";
  const previewPdfDownloadDirectory = previewPdfDownloadRootDirectory
    ? deps.createShippingPreviewPdfRunDirectory(previewPdfDownloadRootDirectory, "VENT")
    : "";

  return {
    automationId: SAMPLE_AUTOMATION_ID,
    checkpoint: normalizeSampleCheckpointConfig(body),
    credentials,
    downloadPreviewPdf,
    headless,
    inputFileName,
    inputMode: String(body?.inputMode || "").trim() === "pdf-summary"
      ? "pdf-summary"
      : SAMPLE_AUTOMATION_INPUT_MODE,
    poRows,
    previewPdfDownloadDirectory,
    previewPdfDownloadRootDirectory,
  };
}

export function prepareSampleAutomationWorkbook(body, deps) {
  const poRows = normalizeSamplePdfPoRows(deps.extractPoRowsFromWorkbookPayload(body, {
    includeIncompleteRows: true,
    isXinlongtaiWorkbook: false,
  }));
  const validation = assertValidSampleAutomationWorkbookRows(poRows);
  return { poRows, validation };
}

export function normalizeSamplePdfPoRows(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    cartons: readSampleCartons(row),
  }));
}

function readSampleCartons(row) {
  const existingValue = String(row?.cartons ?? "").trim();
  if (existingValue) return existingValue;
  const originalRow = row?.originalRow && typeof row.originalRow === "object"
    ? row.originalRow
    : {};
  const directValue = originalRow["No. of Carton"]
    ?? originalRow["No of Carton"]
    ?? originalRow["No. of Cartons"]
    ?? originalRow["No of Cartons"];
  if (directValue !== undefined && directValue !== null && String(directValue).trim()) {
    return String(directValue).trim();
  }
  const matchingKey = Object.keys(originalRow).find((key) => {
    const normalizedKey = String(key || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return normalizedKey === "noofcarton" || normalizedKey === "noofcartons";
  });
  return matchingKey ? String(originalRow[matchingKey] ?? "").trim() : "";
}
