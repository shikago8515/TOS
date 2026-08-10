import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildInforNexusDocumentFeedback } from "../shared/infornexus-document-feedback.mjs";
import { createInforNexusRequestSession } from "../shared/infornexus-request-session.mjs";

const IN_PROGRESS_INVOICES_PATH = "/en/trade/InProgressInvoices";
const INVOICE_FILTER_FIELD = "InProgressInvoicePageManagerinvoiceFilterInvoice";
const FCR_DATE_PREFIX = "CommercialInvoice_reference__27_propertyValue";
const ADJUSTMENT_ROWS = Object.freeze([
  { key: "zadd", rowIndex: 2, reasonCode: "ZADD", amountKey: "zaddPlusOtherCostInputValue", enabledKey: "hasZaddPlusOtherCostAmount" },
  { key: "zdoc", rowIndex: 3, reasonCode: "ZDOC", amountKey: "zdocInputValue", enabledKey: "hasZdocAmount" },
  { key: "zeqs", rowIndex: 4, reasonCode: "ZEQS", amountKey: "zeqsInputValue", enabledKey: "hasZeqsAmount" },
]);

export async function runTcInvRequestWorkflow(options = {}) {
  const {
    activeRun,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    createBrowserSession,
    credentials,
    downloadPreviewPdf = false,
    ensureLoggedIn,
    headless = false,
    inputFileName = "",
    log = () => {},
    previewPdfDownloadDirectory = "",
    previewPdfDownloadRootDirectory = "",
    workbook,
  } = options;
  if (!config || typeof createBrowserSession !== "function" || typeof ensureLoggedIn !== "function") {
    throw new Error("TC INV request automation dependencies are incomplete.");
  }

  const runId = String(activeRun?.runId || `tc-inv-request-${Date.now()}`);
  const invoiceNumbers = Array.isArray(workbook?.invoiceNumbers) ? workbook.invoiceNumbers : [];
  const startedAt = new Date().toISOString();
  const processedInvoiceResults = [];
  let browserSession = null;
  let requestClient = null;
  let finalUrl = "";
  let finalTitle = "";

  try {
    browserSession = await createBrowserSession({
      browserEngines,
      buildVisibleBrowserLaunchOptions,
      config,
      contextOptions: { viewport: null },
      launchOptions: {
        slowMo: config.slowMo,
        ...config.launchOptions,
        headless,
      },
      log,
      purpose: "tc-inv-request-automation",
      runContext: activeRun?.browserRunContext || {
        automationId: "tc-inv-automation",
        browserMode: activeRun?.browserMode,
        headless,
        runId,
      },
    });
    const { context, page } = browserSession;
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);
    await page.goto(config.loginUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.navigationTimeoutMs,
    });
    await ensureLoggedIn(page, credentials);
    await page.waitForTimeout(Number(config.postLoginWaitMs || 0));

    requestClient = createInforNexusRequestSession({
      context,
      page,
      log,
      requestTimeoutMs: config.navigationTimeoutMs,
    });

    for (let invoiceIndex = 0; invoiceIndex < invoiceNumbers.length; invoiceIndex += 1) {
      const invoiceNumber = String(invoiceNumbers[invoiceIndex] || "").trim();
      const poddDate = String(workbook?.poddDatesByInvoice?.[invoiceNumber] || "").trim();
      const adjustments = workbook?.adjustmentsByInvoice?.[invoiceNumber] || null;
      try {
        const invoiceResult = await processTcInvRequestInvoice(requestClient, {
          adjustments,
          downloadPreviewPdf,
          invoiceIndex,
          invoiceNumber,
          poddDate,
          previewPdfDownloadDirectory,
        });
        processedInvoiceResults.push(invoiceResult);
        finalUrl = invoiceResult.finalUrl || finalUrl;
        finalTitle = invoiceResult.previewResult?.title || finalTitle;
      } catch (error) {
        const partialResult = error?.tcInvRequestResult || {};
        processedInvoiceResults.push({
          ok: false,
          invoiceIndex,
          invoiceNumber,
          clickedInvoiceText: invoiceNumber,
          poddDate,
          cargoHandoverDateResult: partialResult.cargoHandoverDateResult
            || buildRequestCargoHandoverResult(poddDate, false, "request-failed"),
          buildAdjustmentResult: partialResult.buildAdjustmentResult
            || buildRequestAdjustmentResult(adjustments, false, "request-failed"),
          previewResult: partialResult.previewResult || { opened: false, validateResult: null },
          errorStage: String(error?.failedStep || "TC INV Request"),
          errorMessage: error instanceof Error ? error.message : String(error || "TC INV request failed."),
          finalUrl: partialResult.finalUrl || "",
        });
      }
    }

    const completedInvoiceNumbers = processedInvoiceResults.filter((item) => item.ok).map((item) => item.invoiceNumber);
    const failedInvoiceNumbers = processedInvoiceResults.filter((item) => !item.ok).map((item) => item.invoiceNumber);
    const previewPdfDownloadResults = processedInvoiceResults
      .map((item) => item?.previewResult?.validateResult?.previewPdfDownloadResult)
      .filter(Boolean);
    const result = {
      ok: failedInvoiceNumbers.length === 0,
      runId,
      startedAt,
      generatedAt: new Date().toISOString(),
      executionMode: "request",
      requestModeExperimental: true,
      automationId: "tc-inv-automation",
      inputMode: "tc-inv-invoice-request",
      inputFileName,
      homeOpened: true,
      invoicesOpened: true,
      invoiceFilterApplied: processedInvoiceResults.length > 0,
      invoiceDetailOpened: processedInvoiceResults.some((item) => item.previewResult?.opened),
      searchedInvoiceNumber: invoiceNumbers[0] || "",
      currentInvoiceNumber: invoiceNumbers.at(-1) || "",
      attemptedInvoiceCount: processedInvoiceResults.length,
      completedInvoiceNumbers,
      completedInvoiceCount: completedInvoiceNumbers.length,
      failedInvoiceNumbers,
      failedInvoiceCount: failedInvoiceNumbers.length,
      hasInvoiceFailures: failedInvoiceNumbers.length > 0,
      allInvoicesAttempted: processedInvoiceResults.length === invoiceNumbers.length,
      processedInvoiceResults,
      previewPdfDownloadEnabled: Boolean(downloadPreviewPdf),
      previewPdfDownloadRootDirectory,
      previewPdfDownloadDirectory,
      previewPdfDownloadedCount: previewPdfDownloadResults.filter((item) => item.ok).length,
      previewPdfDownloadFailedCount: previewPdfDownloadResults.filter((item) => !item.ok).length,
      previewPdfSavedPaths: previewPdfDownloadResults.filter((item) => item.ok && item.filePath).map((item) => item.filePath),
      previewPdfDownloadResults,
      clickedInvoiceText: processedInvoiceResults[0]?.clickedInvoiceText || "",
      firstPoddDate: workbook?.firstPoddDate || "",
      cargoHandoverDateResult: processedInvoiceResults[0]?.cargoHandoverDateResult || null,
      cargoHandoverDateFilled: processedInvoiceResults.some((item) => item.cargoHandoverDateResult?.filled),
      buildAdjustmentResult: processedInvoiceResults[0]?.buildAdjustmentResult || null,
      buildStepOpened: processedInvoiceResults.some((item) => item.buildAdjustmentResult?.opened),
      adjustmentChargeSelected: processedInvoiceResults.some((item) => item.buildAdjustmentResult?.chargeSelected),
      previewResult: processedInvoiceResults[0]?.previewResult || null,
      previewOpened: processedInvoiceResults.some((item) => item.previewResult?.opened),
      invoiceNumbers,
      totalRowCount: Number(workbook?.rows?.length || 0),
      factories: workbook?.factories || [],
      workbookWarnings: workbook?.warnings || [],
      finalUrl,
      title: finalTitle,
      latestScreenshotPath: "",
      message: `TC INV 请求模式已尝试 ${processedInvoiceResults.length}/${invoiceNumbers.length} 张 Invoice，完成 ${completedInvoiceNumbers.length} 张。`,
      requestTrace: requestClient.trace,
    };
    requestClient.logTrace("TC INV pure request trace");
    return result;
  } finally {
    await browserSession?.close?.().catch(() => {});
  }
}

async function processTcInvRequestInvoice(requestClient, options) {
  const { adjustments, downloadPreviewPdf, invoiceIndex, invoiceNumber, poddDate, previewPdfDownloadDirectory } = options;
  const partial = {
    cargoHandoverDateResult: buildRequestCargoHandoverResult(poddDate, false, poddDate ? "pending" : "Excel PODD is empty or could not be parsed."),
    buildAdjustmentResult: buildRequestAdjustmentResult(adjustments, false, "pending"),
    previewResult: { opened: false, validateResult: null },
    finalUrl: "",
  };
  try {
    const listPage = await requestClient.get(IN_PROGRESS_INVOICES_PATH);
    const filteredPage = await requestClient.submitTradecardForm(listPage, {
      [INVOICE_FILTER_FIELD]: invoiceNumber,
      userAction: "",
    });
    const filtered = await requestClient.parseDocument(filteredPage.body, filteredPage.url);
    const invoiceLink = findTcInvInvoiceResolverLink(filtered.links, invoiceNumber);
    if (!invoiceLink) {
      const error = new Error(`Invoice ${invoiceNumber}: InProgressInvoices 请求结果中未找到发票链接。`);
      error.failedStep = "Invoice Search Request";
      throw error;
    }

    let detailPage = await requestClient.get(invoiceLink.href, { referer: filteredPage.url });
    let detail = await requestClient.parseDocument(detailPage.body, detailPage.url);
    let previewPage = detailPage;
    let preview = detail;
    if (!hasDocumentControl(detail.controls, "validate")) {
      const buildOverrides = {
        userAction: "",
        step: "Build",
        CURRENT_STEP_INDEX: "0",
        ...buildTcInvRequestDateOverrides(poddDate),
      };
      const buildPage = await requestClient.submitTradecardForm(detailPage, buildOverrides);
      partial.cargoHandoverDateResult = buildRequestCargoHandoverResult(poddDate, Boolean(poddDate), poddDate ? "" : "Excel PODD is empty or could not be parsed.");
      const build = await requestClient.parseDocument(buildPage.body, buildPage.url);
      const adjustmentOverrides = buildTcInvRequestAdjustmentOverrides(adjustments, build.form?.fields || []);
      previewPage = await requestClient.submitTradecardForm(buildPage, {
        ...adjustmentOverrides,
        userAction: "",
        step: "Review",
        CURRENT_STEP_INDEX: "5",
        LAST_DIFFERENT_STEP_INDEX: "0",
      });
      preview = await requestClient.parseDocument(previewPage.body, previewPage.url);
      if (Object.keys(adjustmentOverrides).length > 0) {
        // Reopen Build through the same form contract and verify the values
        // returned by Infor Nexus before Validate. This prevents a HTTP 200
        // response from being mistaken for a persisted fee update.
        const verifyBuildPage = await requestClient.submitTradecardForm(previewPage, {
          userAction: "",
          step: "Build",
          CURRENT_STEP_INDEX: "0",
          LAST_DIFFERENT_STEP_INDEX: "5",
        });
        const verifyBuild = await requestClient.parseDocument(verifyBuildPage.body, verifyBuildPage.url);
        verifyTcInvRequestAdjustmentFields(adjustments, verifyBuild.form?.fields || []);
        previewPage = await requestClient.submitTradecardForm(verifyBuildPage, {
          userAction: "",
          step: "Review",
          CURRENT_STEP_INDEX: "5",
          LAST_DIFFERENT_STEP_INDEX: "0",
        });
        preview = await requestClient.parseDocument(previewPage.body, previewPage.url);
      }
      partial.buildAdjustmentResult = buildRequestAdjustmentResult(adjustments, true, "");
    } else {
      partial.cargoHandoverDateResult = buildRequestCargoHandoverResult(poddDate, false, "already-on-preview");
      partial.buildAdjustmentResult = buildRequestAdjustmentResult(adjustments, false, "already-on-preview");
    }

    if (!hasDocumentControl(preview.controls, "validate")) {
      const error = new Error(`Invoice ${invoiceNumber}: 请求模式未进入包含 Validate 的 Preview 页面。`);
      error.failedStep = "Preview Request";
      throw error;
    }
    partial.previewResult = {
      opened: true,
      invoiceNumber,
      title: preview.htmlTitle,
      url: previewPage.url,
    };
    const validatedPage = await requestClient.submitTradecardForm(previewPage, {
      userAction: "validate",
      step: "",
      CURRENT_STEP_INDEX: "11",
      LAST_DIFFERENT_STEP_INDEX: "5",
      signingWarning: "",
    });
    const validated = await requestClient.parseDocument(validatedPage.body, validatedPage.url);
    const feedback = buildInforNexusDocumentFeedback(validated.feedback);
    const approveVisible = hasDocumentControl(validated.controls, "approve");
    const validateResult = {
      clicked: true,
      invoiceNumber,
      title: validated.htmlTitle,
      url: validatedPage.url,
      feedback,
      approveResult: {
        becameApprove: approveVisible,
        visible: approveVisible,
        source: approveVisible ? "approve-request-control" : "approve-action-not-visible",
      },
    };
    // Preserve the customer-page feedback even when the optional PDF request
    // fails afterwards; result Excel must still contain the Validate errors.
    partial.previewResult.validateResult = validateResult;
    if (downloadPreviewPdf) {
      validateResult.previewPdfDownloadResult = await downloadTcInvRequestPdf(requestClient, validatedPage, validated, {
        invoiceNumber,
        previewPdfDownloadDirectory,
      });
    }
    partial.previewResult.title = validated.htmlTitle;
    partial.previewResult.url = validatedPage.url;
    partial.finalUrl = validatedPage.url;
    return {
      ok: true,
      invoiceIndex,
      invoiceNumber,
      clickedInvoiceText: invoiceNumber,
      poddDate,
      cargoHandoverDateResult: partial.cargoHandoverDateResult,
      buildAdjustmentResult: partial.buildAdjustmentResult,
      previewResult: partial.previewResult,
      finalUrl: partial.finalUrl,
    };
  } catch (error) {
    if (error && typeof error === "object") error.tcInvRequestResult = partial;
    throw error;
  }
}

export function findTcInvInvoiceResolverLink(links, invoiceNumber) {
  const target = String(invoiceNumber || "").trim().toLowerCase();
  const candidates = (Array.isArray(links) ? links : []).filter((item) => (
    /InvoicePageResolver/i.test(String(item?.href || item?.rawHref || ""))
      && /CommercialInvoice/i.test(String(item?.href || item?.rawHref || ""))
  ));
  return candidates.find((item) => String(item?.text || "").trim().toLowerCase() === target)
    || candidates.find((item) => String(item?.text || "").toLowerCase().includes(target))
    || (candidates.length === 1 ? candidates[0] : null);
}

export function buildTcInvRequestDateOverrides(value) {
  const match = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return {};
  const [, year, monthText, dayText] = match;
  const month = String(Number(monthText));
  const day = String(Number(dayText));
  return {
    [`${FCR_DATE_PREFIX}_month`]: month,
    [`${FCR_DATE_PREFIX}_day`]: day,
    [`${FCR_DATE_PREFIX}_year`]: year,
    [`${FCR_DATE_PREFIX}fullString`]: `${month}/${day}/${year}`,
    [FCR_DATE_PREFIX]: `${year}-${monthText}-${dayText}`,
  };
}

export function buildTcInvRequestAdjustmentOverrides(adjustments, formFields = []) {
  const rows = collectTcInvRequestAdjustmentRows(formFields);
  const usedRowIndexes = new Set();
  const result = {};
  for (const row of ADJUSTMENT_ROWS) {
    if (!adjustments?.[row.enabledKey]) continue;
    const target = chooseTcInvRequestAdjustmentRow(rows, row, usedRowIndexes);
    const prefix = `CommercialInvoice_adjustment__${target.rowIndex}`;
    usedRowIndexes.add(target.rowIndex);
    result[`${prefix}_applyAs`] = "Fee";
    result[`${prefix}_adjustmentReference`] = row.reasonCode;
    result[`${prefix}_reason_code`] = row.reasonCode;
    result[`${prefix}_reason_description`] = row.reasonCode;
    result[`${prefix}_amount_value`] = String(adjustments[row.amountKey] || "");
  }
  return result;
}

export function verifyTcInvRequestAdjustmentFields(adjustments, formFields = []) {
  const rows = collectTcInvRequestAdjustmentRows(formFields);
  for (const row of ADJUSTMENT_ROWS) {
    if (!adjustments?.[row.enabledKey]) continue;
    const matchingRow = rows.find((candidate) => (
      normalizeRequestReasonCode(candidate.reasonCode) === row.reasonCode
        || normalizeRequestReasonCode(candidate.adjustmentReference) === row.reasonCode
    ));
    const expectedAmount = normalizeRequestAmount(adjustments[row.amountKey]);
    const actualAmount = normalizeRequestAmount(matchingRow?.amountValue);
    const applyAs = matchingRow?.applyAs || "";
    const reasonCode = normalizeRequestReasonCode(
      matchingRow?.reasonCode || matchingRow?.adjustmentReference,
    );
    if (applyAs !== "Fee" || reasonCode !== row.reasonCode || actualAmount !== expectedAmount) {
      throw new Error(
        `TC INV request Adjustment ${row.reasonCode} readback mismatch: `
        + `Apply As=${applyAs || "empty"}, Reason=${reasonCode || "empty"}, Amount=${actualAmount || "empty"}.`,
      );
    }
  }
  return true;
}

function collectTcInvRequestAdjustmentRows(formFields = []) {
  const rows = new Map();
  for (const field of Array.isArray(formFields) ? formFields : []) {
    const name = String(field?.name || "");
    const match = name.match(/^CommercialInvoice_adjustment__(\d+)_(applyAs|adjustmentReference|reason_code|reason_description|amount_value)$/);
    if (!match) continue;
    const rowIndex = Number(match[1]);
    if (!Number.isInteger(rowIndex) || rowIndex < 0) continue;
    const row = rows.get(rowIndex) || {
      rowIndex,
      applyAs: "",
      adjustmentReference: "",
      reasonCode: "",
      reasonDescription: "",
      amountValue: "",
    };
    const value = String(field?.value ?? "").trim();
    if (match[2] === "applyAs") row.applyAs = value;
    if (match[2] === "adjustmentReference") row.adjustmentReference = value;
    if (match[2] === "reason_code") row.reasonCode = value;
    if (match[2] === "reason_description") row.reasonDescription = value;
    if (match[2] === "amount_value") row.amountValue = value;
    rows.set(rowIndex, row);
  }
  return Array.from(rows.values()).sort((left, right) => left.rowIndex - right.rowIndex);
}

function chooseTcInvRequestAdjustmentRow(rows, requestedRow, usedRowIndexes) {
  const existing = rows.find((candidate) => (
    !usedRowIndexes.has(candidate.rowIndex)
      && (
        normalizeRequestReasonCode(candidate.reasonCode) === requestedRow.reasonCode
          || normalizeRequestReasonCode(candidate.adjustmentReference) === requestedRow.reasonCode
      )
  ));
  if (existing) return existing;

  const preferred = rows.find((candidate) => (
    candidate.rowIndex === requestedRow.rowIndex
      && !usedRowIndexes.has(candidate.rowIndex)
      && !normalizeRequestReasonCode(candidate.reasonCode || candidate.adjustmentReference)
  ));
  if (preferred) return preferred;

  const empty = rows.find((candidate) => (
    !usedRowIndexes.has(candidate.rowIndex)
      && !normalizeRequestReasonCode(candidate.reasonCode || candidate.adjustmentReference)
  ));
  if (empty) return empty;

  throw new Error(`TC INV request Build form has no available Adjustment row for ${requestedRow.reasonCode}.`);
}

function normalizeRequestReasonCode(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeRequestAmount(value) {
  const normalized = String(value ?? "").replace(/[$,\s]/g, "");
  const numeric = Number(normalized);
  return normalized && Number.isFinite(numeric) ? numeric.toFixed(6) : normalized;
}

function hasDocumentControl(controls, value) {
  const target = String(value || "").trim().toLowerCase();
  return (Array.isArray(controls) ? controls : []).some((item) => (
    String(item?.value || item?.text || "").trim().toLowerCase() === target
  ));
}

function buildRequestCargoHandoverResult(requestedDate, filled, skippedReason) {
  return {
    attempted: Boolean(requestedDate),
    filled: Boolean(filled),
    requestedDate: String(requestedDate || ""),
    skippedReason: String(skippedReason || ""),
  };
}

function buildRequestAdjustmentResult(adjustments, opened, skippedReason) {
  const requested = ADJUSTMENT_ROWS.filter((row) => adjustments?.[row.enabledKey]);
  const result = {
    opened: Boolean(opened),
    chargeSelected: requested.length > 0 && Boolean(opened),
    selectedLabel: requested.length > 0 && opened ? "Charge" : "",
    selectedValue: requested.length > 0 && opened ? "Fee" : "",
    zadd: null,
    zdoc: null,
    zeqs: null,
    adjustments: adjustments || null,
    skippedReason: String(skippedReason || ""),
  };
  for (const row of requested) {
    result[row.key] = {
      actualAmount: String(adjustments[row.amountKey] || ""),
      amountInputValue: String(adjustments[row.amountKey] || ""),
      chargeSelected: Boolean(opened),
      reason: { code: row.reasonCode, description: row.reasonCode },
      reasonCode: row.reasonCode,
      requestedRowIndex: row.rowIndex,
      rowIndex: row.rowIndex,
      selectedLabel: opened ? "Charge" : "",
      selectedValue: opened ? "Fee" : "",
    };
  }
  return result;
}

async function downloadTcInvRequestPdf(requestClient, validatedPage, parsed, options) {
  const invoiceNumber = String(options?.invoiceNumber || "").trim();
  const directory = String(options?.previewPdfDownloadDirectory || "").trim();
  if (!directory) throw new Error(`Invoice ${invoiceNumber}: TC INV Preview PDF 保存目录为空。`);
  const pdfUrl = findTcInvRequestPdfUrl(validatedPage.body, parsed.links);
  if (!pdfUrl) {
    return {
      enabled: true,
      ok: false,
      invoiceNumber,
      fileName: "",
      filePath: "",
      pdfUrl: "",
      downloadDirectory: directory,
      downloadSource: "request-validate-response",
      error: "Validate 响应中没有找到 TC INV PDF 地址。",
      size: 0,
    };
  }
  await mkdir(directory, { recursive: true });
  const fileName = await nextAvailableFileName(directory, `TC INV ${sanitizeFileNamePart(invoiceNumber, "invoice")}.pdf`);
  const filePath = path.join(directory, fileName);
  const response = await requestClient.getBinary(pdfUrl, {
    accept: "application/pdf,application/octet-stream,*/*",
    referer: validatedPage.url,
  });
  const buffer = Buffer.from(response.body || []);
  if (buffer.length < 5 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error(`Invoice ${invoiceNumber}: TC INV PDF 请求返回内容不是有效 PDF。`);
  }
  await writeFile(filePath, buffer);
  return {
    enabled: true,
    ok: true,
    invoiceNumber,
    resolvedInvoiceNumber: invoiceNumber,
    fileName,
    filePath,
    pdfUrl,
    downloadSource: "request-validate-response",
    size: buffer.length,
    savedAt: new Date().toISOString(),
  };
}

export function findTcInvRequestPdfUrl(html, links) {
  const candidates = (Array.isArray(links) ? links : []).map((item) => String(item?.href || ""));
  const htmlText = String(html || "").replace(/&amp;/gi, "&").replace(/\\u0026/gi, "&");
  const patterns = [
    /["']([^"']*\/dyncon\/\?[^"']*(?:renderType=pdf|type=CommercialInvoice)[^"']*)["']/gi,
    /["']([^"']*CommercialInvoice[^"']*\.pdf[^"']*)["']/gi,
  ];
  for (const pattern of patterns) {
    for (const match of htmlText.matchAll(pattern)) candidates.push(match[1]);
  }
  const orderedCandidates = [
    ...candidates.filter((candidate) => /ADIDAS_FINANCIAL_INVOICE_PDF/i.test(candidate)),
    ...candidates.filter((candidate) => !/ADIDAS_FINANCIAL_INVOICE_PDF/i.test(candidate)),
  ];
  for (const candidate of orderedCandidates) {
    const decoded = String(candidate || "")
      .replace(/&amp;/gi, "&")
      .replace(/%27/gi, "'")
      .replace(/%22/gi, '"');
    const dyncon = decoded.match(/(\/dyncon\/\?[^'"\s)]+)/i)?.[1] || "";
    if (dyncon && /(?:renderType=pdf|type=CommercialInvoice)/i.test(dyncon)) return dyncon;
    if (/^https?:\/\/[^\s]+\.pdf(?:[?#].*)?$/i.test(decoded)) return decoded;
  }
  return "";
}

async function nextAvailableFileName(directory, preferredName) {
  const parsed = path.parse(preferredName);
  for (let index = 0; index < 1000; index += 1) {
    const fileName = index === 0 ? preferredName : `${parsed.name} (${index})${parsed.ext}`;
    const filePath = path.join(directory, fileName);
    try {
      await stat(filePath);
    } catch (error) {
      if (error?.code === "ENOENT") return fileName;
      throw error;
    }
  }
  throw new Error(`无法创建唯一的 TC INV PDF 文件名：${directory}`);
}

function sanitizeFileNamePart(value, fallback) {
  return String(value || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || fallback;
}
