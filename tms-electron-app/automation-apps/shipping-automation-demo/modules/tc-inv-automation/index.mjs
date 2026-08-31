import { mkdirSync } from "node:fs";
import path from "node:path";
import { persistTcInvArtifacts } from "./artifacts.mjs";
import { formatTcInvAutomationError } from "./errors.mjs";
import { parseTcInvWorkbookPayload } from "./workbook.mjs";
import { runTcInvInvoiceSearchWorkflow } from "./workflow.mjs";
import { runTcInvRequestWorkflow } from "./request-workflow.mjs";

const REQUEST_ROUTE_PATHS = ["/run-tc-inv-request-file", "/api/run-tc-inv-request-file"];

export const moduleDefinition = {
  id: "tc-inv-automation",
  title: "TC INV 自动化",
  frontendEntryId: "tc-inv-automation",
  routePaths: ["/run-tc-inv-file", "/api/run-tc-inv-file", ...REQUEST_ROUTE_PATHS],
};

export function isTcInvAutomationRoute(requestPath) {
  return moduleDefinition.routePaths.includes(requestPath);
}

export function isTcInvRequestAutomationRoute(requestPath) {
  return REQUEST_ROUTE_PATHS.includes(requestPath);
}

export function createTcInvAutomation(deps) {
  const {
    attachActiveRunMetadata,
    config,
    log,
    normalizeUploadFileName,
    recordCompletedRun,
    registerActiveRun,
    resolveCredentials,
    unregisterActiveRun,
  } = deps;

  async function handleRequest(body) {
    const requestMode = body?.executionMode === "request";
    if (body?.preflightOnly === true) {
      const workbook = parseTcInvWorkbookPayload(body, deps);
      return {
        statusCode: 200,
        body: {
          ok: true,
          preflightOnly: true,
          message: `Excel 前置校验通过，共 ${workbook.validation.invoiceCount} 张发票、${workbook.validation.rowCount} 行数据。`,
          validation: workbook.validation,
        },
      };
    }
    const credentials = resolveCredentials(body);
    const workbook = parseTcInvWorkbookPayload(body, deps);
    const inputFileName = normalizeUploadFileName(body);
    const headless = resolveRunHeadless(body, config);
    const downloadPreviewPdf = resolveDownloadPreviewPdf(body);
    const previewPdfDownloadRootDirectory = downloadPreviewPdf
      ? resolveTcInvPreviewPdfDownloadRootDirectory(body)
      : "";
    const previewPdfDownloadDirectory = previewPdfDownloadRootDirectory
      ? createTcInvPreviewPdfRunDirectory(previewPdfDownloadRootDirectory)
      : "";
    const firstInvoiceAdjustments = workbook.adjustmentsByInvoice?.[workbook.firstInvoiceNumber] || null;
    const activeRun = registerActiveRun({
      action: requestMode ? "run-tc-inv-request-file" : "run-tc-inv-file",
      automationId: moduleDefinition.frontendEntryId,
      browser: config.browser,
      browserMode: body?.browserMode || body?.browser_mode,
      factories: workbook.factories,
      headless,
      inputFileName,
      inputMode: requestMode ? "tc-inv-invoice-request" : "tc-inv-invoice-search",
      requestBody: body,
      invoiceNumber: workbook.firstInvoiceNumber,
      poddDate: workbook.firstPoddDate,
      previewPdfDownloadRootDirectory,
      previewPdfDownloadDirectory,
      zaddPlusOtherCost: firstInvoiceAdjustments?.zaddPlusOtherCostInputValue || "",
      zdoc: firstInvoiceAdjustments?.zdocInputValue || "",
      zeqs: firstInvoiceAdjustments?.zeqsInputValue || "",
      totalInvoiceCount: workbook.invoiceNumbers.length,
      totalRowCount: workbook.rows.length,
    });

    try {
      const result = await (requestMode ? runTcInvRequestWorkflow : runTcInvInvoiceSearchWorkflow)({
        ...deps,
        activeRun,
        credentials,
        downloadPreviewPdf,
        headless,
        inputFileName,
        previewPdfDownloadDirectory,
        previewPdfDownloadRootDirectory,
        workbook,
      });
      result.artifacts = await persistTcInvArtifacts({
        ...deps,
        result,
        rows: workbook.rows,
        runId: activeRun.runId,
      });
      const responseBody = typeof attachActiveRunMetadata === "function"
        ? attachActiveRunMetadata(result, activeRun)
        : result;

      recordCompletedRun(typeof attachActiveRunMetadata === "function" ? attachActiveRunMetadata({
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: result.generatedAt,
        ok: result.ok,
        finalUrl: result.finalUrl,
        homeOpened: result.homeOpened,
        inputFileName,
        inputMode: "tc-inv-invoice-search",
        invoiceDetailOpened: result.invoiceDetailOpened,
        cargoHandoverDateFilled: result.cargoHandoverDateFilled,
        buildStepOpened: result.buildStepOpened,
        adjustmentChargeSelected: result.adjustmentChargeSelected,
        previewOpened: result.previewOpened,
        attemptedInvoiceCount: result.attemptedInvoiceCount,
        completedInvoiceCount: result.completedInvoiceCount,
        completedInvoiceNumbers: result.completedInvoiceNumbers,
        failedInvoiceCount: result.failedInvoiceCount,
        failedInvoiceNumbers: result.failedInvoiceNumbers,
        hasInvoiceFailures: result.hasInvoiceFailures,
        zaddPlusOtherCost: result.buildAdjustmentResult?.zadd?.actualAmount || firstInvoiceAdjustments?.zaddPlusOtherCostInputValue || "",
        zdoc: result.buildAdjustmentResult?.zdoc?.actualAmount || firstInvoiceAdjustments?.zdocInputValue || "",
        zeqs: result.buildAdjustmentResult?.zeqs?.actualAmount || firstInvoiceAdjustments?.zeqsInputValue || "",
        searchedInvoiceNumber: result.searchedInvoiceNumber,
        totalInvoiceCount: workbook.invoiceNumbers.length,
        totalRowCount: result.totalRowCount,
      }, activeRun) : {
        runId: activeRun.runId,
        startedAt: activeRun.startedAt,
        finishedAt: result.generatedAt,
        ok: result.ok,
        finalUrl: result.finalUrl,
        homeOpened: result.homeOpened,
        inputFileName,
        inputMode: "tc-inv-invoice-search",
        invoiceDetailOpened: result.invoiceDetailOpened,
        cargoHandoverDateFilled: result.cargoHandoverDateFilled,
        buildStepOpened: result.buildStepOpened,
        adjustmentChargeSelected: result.adjustmentChargeSelected,
        previewOpened: result.previewOpened,
        previewPdfDownloadEnabled: result.previewPdfDownloadEnabled,
        previewPdfDownloadRootDirectory: result.previewPdfDownloadRootDirectory || "",
        previewPdfDownloadDirectory: result.previewPdfDownloadDirectory || "",
        previewPdfDownloadedCount: result.previewPdfDownloadedCount || 0,
        previewPdfDownloadFailedCount: result.previewPdfDownloadFailedCount || 0,
        previewPdfSavedPaths: result.previewPdfSavedPaths || [],
        attemptedInvoiceCount: result.attemptedInvoiceCount,
        completedInvoiceCount: result.completedInvoiceCount,
        completedInvoiceNumbers: result.completedInvoiceNumbers,
        failedInvoiceCount: result.failedInvoiceCount,
        failedInvoiceNumbers: result.failedInvoiceNumbers,
        hasInvoiceFailures: result.hasInvoiceFailures,
        zaddPlusOtherCost: result.buildAdjustmentResult?.zadd?.actualAmount || firstInvoiceAdjustments?.zaddPlusOtherCostInputValue || "",
        zdoc: result.buildAdjustmentResult?.zdoc?.actualAmount || firstInvoiceAdjustments?.zdocInputValue || "",
        zeqs: result.buildAdjustmentResult?.zeqs?.actualAmount || firstInvoiceAdjustments?.zeqsInputValue || "",
        searchedInvoiceNumber: result.searchedInvoiceNumber,
        totalInvoiceCount: workbook.invoiceNumbers.length,
        totalRowCount: result.totalRowCount,
      });

      return {
        statusCode: result.ok ? 200 : 500,
        body: responseBody,
      };
    } catch (error) {
      const formatted = formatTcInvAutomationError(error);
      log("TC INV automation failed before response.", {
        runId: activeRun.runId,
        message: formatted.message,
        stage: formatted.stage,
      });
      const failureBody = {
        ok: false,
        runId: activeRun.runId,
        generatedAt: new Date().toISOString(),
        stage: formatted.stage,
        message: formatted.message,
        detail: formatted.detail,
        inputFileName,
        inputMode: "tc-inv-invoice-search",
        firstPoddDate: workbook.firstPoddDate,
        previewPdfDownloadRootDirectory,
        previewPdfDownloadDirectory,
        searchedInvoiceNumber: workbook.firstInvoiceNumber,
        totalInvoiceCount: workbook.invoiceNumbers.length,
        totalRowCount: workbook.rows.length,
      };
      return {
        statusCode: formatted.statusCode,
        body: typeof attachActiveRunMetadata === "function"
          ? attachActiveRunMetadata(failureBody, activeRun)
          : failureBody,
      };
    } finally {
      unregisterActiveRun(activeRun.runId);
    }
  }

  return {
    handleRequest,
    moduleDefinition,
  };
}

function resolveRunHeadless(body, config) {
  const value = body?.headless;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  }
  return Boolean(config.headless);
}

function resolveDownloadPreviewPdf(body) {
  const value = body?.downloadPreviewPdf ?? body?.downloadTcInvPreviewPdf ?? true;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
    if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
  }
  return true;
}

function resolveTcInvPreviewPdfDownloadRootDirectory(body) {
  const value = String(
    body?.previewPdfDownloadDirectory
      || body?.previewPdfSaveDirectory
      || body?.tcInvPreviewPdfDownloadDirectory
      || body?.pdfSaveDirectory
      || "",
  ).trim();
  if (!value) {
    const error = new Error("请先选择 TC INV Preview PDF 保存目录。");
    error.statusCode = 400;
    throw error;
  }
  return path.resolve(value);
}

function createTcInvPreviewPdfRunDirectory(rootDirectory) {
  const rootPath = path.resolve(String(rootDirectory || "").trim());
  if (!rootPath) {
    const error = new Error("请先选择 TC INV Preview PDF 保存目录。");
    error.statusCode = 400;
    throw error;
  }

  mkdirSync(rootPath, { recursive: true });
  const baseName = sanitizeWindowsDirectoryName(`${formatBeijingDateForDirectory()} TC INV`, "TC INV");
  return createUniqueChildDirectorySync(rootPath, baseName);
}

function formatBeijingDateForDirectory(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  const year = get("year") || date.getFullYear();
  const month = get("month") || date.getMonth() + 1;
  const day = get("day") || date.getDate();
  return `${year}-${month}-${day}`;
}

function sanitizeWindowsDirectoryName(value, fallback = "folder") {
  return String(value || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[ .]+$/g, "")
    .trim()
    .slice(0, 120) || fallback;
}

function createUniqueChildDirectorySync(parentDirectory, baseName) {
  let index = 0;
  while (index < 1000) {
    const suffix = index === 0 ? "" : `-${index}`;
    const candidate = path.join(parentDirectory, `${baseName}${suffix}`);
    try {
      mkdirSync(candidate);
      return candidate;
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw error;
      }
      index += 1;
    }
  }

  const error = new Error(`无法创建唯一的 TC INV Preview PDF 保存子目录：${parentDirectory}`);
  error.statusCode = 500;
  throw error;
}
