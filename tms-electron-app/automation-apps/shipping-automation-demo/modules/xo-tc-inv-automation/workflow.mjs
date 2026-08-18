import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { closeOwnedPage, fillLocatorAndVerify } from "../shared/idempotent-actions.mjs";
import { resolveTcInvPdfInvoiceNumber } from "../shared/tc-inv-pdf-name.mjs";
import {
  applyAdjustmentRow as applySharedTcInvAdjustmentRow,
  assertRequestedTcInvAdjustmentsApplied,
  ensureClassicInvoicesView,
  waitForInvoiceDetailReady,
} from "../tc-inv-automation/workflow.mjs";

export { resolveTcInvPdfInvoiceNumber } from "../shared/tc-inv-pdf-name.mjs";
export { assertRequestedTcInvAdjustmentsApplied };

const INVOICES_PAGE_PATH = "/en/trade/InvoicesView.jsp";
const INVOICES_NAV_SELECTOR = "#navmenu__inprogressinvoices";
const INVOICE_FILTER_SELECTOR = 'input[name="InProgressInvoicePageManagerinvoiceFilterInvoice"]';
const APPLY_BUTTON_SELECTOR = 'input[type="button"][value="Apply"], input.styledActionButton[value="Apply"]';
const INVOICE_RESULT_LINK_SELECTOR = 'td.listtablecell a[href*="InvoicePageResolver"], a[href*="InvoicePageResolver"][href*="CommercialInvoice"]';
const CARGO_HANDOVER_DATE_PREFIX = "CommercialInvoice_reference__27_propertyValue";
const CARGO_HANDOVER_DATE_TRIGGER_SELECTOR = `#${CARGO_HANDOVER_DATE_PREFIX}trigger`;
const CARGO_HANDOVER_DATE_LABEL_PATTERN = /Cargo\s*handover\s*\/\s*FCR\s*date/i;
const BUILD_STEP_SELECTOR = "span.stepoff";
const ZADD_ADJUSTMENT_ROW_INDEX = 2;
const ZDOC_ADJUSTMENT_ROW_INDEX = 3;
const ZEQS_ADJUSTMENT_ROW_INDEX = 4;
const PREVIEW_STEP_LINK_SELECTOR = 'a[href*="jumpToStep"][href*="Review"]';
const PREVIEW_VALIDATE_BUTTON_SELECTOR = 'input[type="button"][value="Validate"], input.styledActionButton[value="Validate"], input[onclick*="submitUserAction"][onclick*="validate"]';
const PREVIEW_APPROVE_BUTTON_SELECTOR = 'input[type="button"][value="Approve"], input[type="submit"][value="Approve"], input.styledActionButton[value="Approve"]';
const INVOICE_RESULT_WAIT_MS = 7000;
const TC_INV_DETAIL_PAGE_RESOLVER_MAX_RETRIES = 3;
const TC_INV_DETAIL_RETRY_DELAY_MS = 800;
const TC_INV_INVOICE_SEARCH_CONFIRM_RETRIES = 1;
const TC_INV_INVOICE_SEARCH_MISS_CODE = "TC_INV_INVOICE_SEARCH_MISS";
const PAGE_NETWORK_IDLE_WAIT_MS = 2500;
const PAGE_SETTLE_EXTRA_WAIT_MS = 250;
const LOGIN_PAGE_OPEN_RETRY_COUNT = 3;
const TC_INV_PREVIEW_PDF_WAIT_MS = 20000;
const PREVIEW_APPROVE_WAIT_MS = 12000;
const PREVIEW_APPROVE_POLL_INTERVAL_MS = 250;
const NO_INVOICE_RESULTS_PATTERN = /There are no invoices at this time with the specified filters/i;
const TC_INV_TRANSIENT_RETRY_COUNT = 4;
const TC_INV_TRANSIENT_RETRY_BASE_DELAY_MS = 5000;
const TC_INV_TRANSIENT_RETRY_MAX_DELAY_MS = 30000;
// Infor Nexus keeps classic Invoices filter/PageResolver state in the authenticated
// server session. Multiple tabs in one BrowserContext therefore overwrite each
// other's invoice state even though Playwright Page objects are independent.
// Keep one session-safe worker until workers own independent authenticated sessions.
const TC_INV_INVOICE_CONCURRENCY = 1;
let tcInvAdjustmentCatalogQueueTail = Promise.resolve();

export async function runWithTcInvAdjustmentCatalogLock(action) {
  const previous = tcInvAdjustmentCatalogQueueTail;
  let release = () => {};
  tcInvAdjustmentCatalogQueueTail = new Promise((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await action();
  } finally {
    release();
  }
}

export async function runTcInvInvoiceSearchWorkflow(options) {
  const {
    activeRun,
    artifactsDir,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    credentials,
    downloadPreviewPdf = false,
    ensureLoggedIn,
    headless,
    inputFileName,
    log,
    previewPdfDownloadDirectory = "",
    previewPdfDownloadRootDirectory = "",
    safePageTitle,
    safePageUrl,
    showAutomationBadge,
    workbook,
  } = options;

  const startedAt = new Date().toISOString();
  const invoiceNumbersToProcess = Array.isArray(workbook.invoiceNumbers) ? workbook.invoiceNumbers : [];
  const invoiceNumber = workbook.firstInvoiceNumber || invoiceNumbersToProcess[0] || "";
  const poddDate = workbook.firstPoddDate || (invoiceNumber ? workbook.poddDatesByInvoice?.[invoiceNumber] : "") || "";
  const invoiceAdjustments = invoiceNumber ? workbook.adjustmentsByInvoice?.[invoiceNumber] || null : null;
  const engine = browserEngines[config.browser] || browserEngines.chromium;
  const launchOptions = buildVisibleBrowserLaunchOptions({
    slowMo: config.slowMo,
    ...config.launchOptions,
    headless,
  }, config.browser);

  let browser = null;
  let context = null;
  let page = null;
  let latestScreenshotPath = "";
  let stage = "登录 Infor Nexus";
  let homeOpened = false;
  let invoicesOpened = false;
  let invoiceFilterApplied = false;
  let invoiceDetailOpened = false;
  let clickedInvoiceText = "";
  let cargoHandoverDateResult = createSkippedCargoHandoverDateResult(poddDate, "not-reached");
  let buildAdjustmentResult = createSkippedBuildAdjustmentResult("not-reached", invoiceAdjustments);
  let previewResult = createSkippedPreviewResult("not-reached");
  let currentInvoiceNumber = invoiceNumber;
  const processedInvoiceResults = [];
  const transientRetryEvents = [];
  const retryPolicy = resolveTcInvTransientRetryPolicy(config);
  const invoiceWorkQueue = createTcInvInvoiceWorkQueue(invoiceNumbersToProcess);
  let processingAttemptCount = 0;
  let effectiveInvoiceConcurrency = 1;
  const showTcInvBadge = async (message, details = {}, targetPage = page) => {
    if (typeof showAutomationBadge !== "function") return;
    await showAutomationBadge(targetPage, {
      title: "TC INV 自动化",
      message,
      details: {
        phase: "tc-inv",
        inputFileName,
        invoiceNumber: currentInvoiceNumber || invoiceNumber,
        totalCount: invoiceNumbersToProcess.length,
        ...details,
      },
    });
  };

  try {
    browser = await engine.launch(launchOptions);
    context = await browser.newContext({ viewport: null, acceptDownloads: true });
    page = await context.newPage();
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);

    await showTcInvBadge("正在打开 Infor Nexus 登录页", {
      phase: "open-login",
    });

    await openLoginPageWithRetry(page, config, log, activeRun.runId);
    await showTcInvBadge("正在确认 Infor Nexus 登录状态", {
      phase: "login",
    });
    await ensureLoggedIn(page, credentials);
    await page.waitForTimeout(config.postLoginWaitMs);
    homeOpened = true;
    await showTcInvBadge("登录完成，正在打开 Invoices 页面", {
      phase: "open-invoices",
    });
    latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, "home");

    stage = "打开 Invoices 页面";
    const navigationMode = await openInvoicesPageWithTransientRetry(
      page,
      config,
      log,
      activeRun.runId,
      retryPolicy,
    );
    invoicesOpened = true;
    await showTcInvBadge("Invoices 页面已打开", {
      phase: "invoices-ready",
    });
    latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, "invoices");

    if (retryPolicy.concurrency === 1) {
      while (invoiceWorkQueue.length > 0) {
      const selection = takeNextTcInvInvoiceWorkItem(invoiceWorkQueue);
      if (!selection.workItem) {
        await waitForTcInvRetryDelay(page, selection.waitMs);
        continue;
      }

      const workItem = selection.workItem;
      const invoiceIndex = workItem.invoiceIndex;
      const attemptNumber = workItem.attemptNumber;
      const retryHistory = Array.isArray(workItem.retryHistory) ? [...workItem.retryHistory] : [];
      currentInvoiceNumber = workItem.invoiceNumber;
      processingAttemptCount += 1;
      if (!page || page.isClosed?.()) {
        page = await context.newPage();
        page.setDefaultTimeout(config.navigationTimeoutMs);
        page.setDefaultNavigationTimeout(config.navigationTimeoutMs);
      }
      const invoiceOrdinal = invoiceIndex + 1;
      const currentPoddDate = workbook.poddDatesByInvoice?.[currentInvoiceNumber] || "";
      const currentInvoiceAdjustments = workbook.adjustmentsByInvoice?.[currentInvoiceNumber] || null;
      const noChargeInvoice = isNoChargeInvoiceAdjustment(currentInvoiceAdjustments);
      clickedInvoiceText = "";
      cargoHandoverDateResult = createSkippedCargoHandoverDateResult(currentPoddDate, "not-reached");
      buildAdjustmentResult = createSkippedBuildAdjustmentResult("not-reached", currentInvoiceAdjustments);
      previewResult = createSkippedPreviewResult("not-reached");

      try {
        if (processingAttemptCount > 1) {
          stage = `返回 Invoices 页面 (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
          await showTcInvBadge(`正在返回 Invoices 页面 (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`, {
            phase: "open-invoices",
            currentCount: invoiceOrdinal,
            invoiceNumber: currentInvoiceNumber,
          });
          await openInvoicesPage(page, config, log, activeRun.runId);
          latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `invoices-${invoiceOrdinal}`);
        }

        stage = `输入 Invoice# ${currentInvoiceNumber} 并点击 Apply (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
        await showTcInvBadge(`正在查询 Invoice ${currentInvoiceNumber}`, {
          phase: "invoice-search",
          currentCount: invoiceOrdinal,
          invoiceNumber: currentInvoiceNumber,
        });
        await applyInvoiceFilter(page, currentInvoiceNumber, config);
        invoiceFilterApplied = true;
        latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `applied-${invoiceOrdinal}`);

        stage = `打开 Invoice ${currentInvoiceNumber} 详情页 (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
        await showTcInvBadge(`正在打开 Invoice ${currentInvoiceNumber} 详情页`, {
          phase: "invoice-detail",
          currentCount: invoiceOrdinal,
          invoiceNumber: currentInvoiceNumber,
        });
        clickedInvoiceText = await openInvoiceDetail(
          page,
          currentInvoiceNumber,
          config,
          log,
          activeRun.runId,
        );
        invoiceDetailOpened = true;
        latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `detail-${invoiceOrdinal}`);

        if (await isInvoicePreviewPage(page)) {
          previewResult = await buildAlreadyOpenPreviewResult(page, currentInvoiceNumber);
          cargoHandoverDateResult = createSkippedCargoHandoverDateResult(currentPoddDate, "already-on-preview");
          buildAdjustmentResult = createSkippedBuildAdjustmentResult(
            noChargeInvoice ? "no-charge-already-on-validate-page" : "already-on-preview",
            currentInvoiceAdjustments,
          );

          stage = `点击 Validate 并下载 PDF (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
          await showTcInvBadge(`正在点击 Invoice ${currentInvoiceNumber} Validate 并下载 PDF`, {
            phase: "invoice-validate",
            currentCount: invoiceOrdinal,
            invoiceNumber: currentInvoiceNumber,
          });
          previewResult.validateResult = await clickPreviewValidateButton(page, config, log, activeRun.runId, currentInvoiceNumber, {
            downloadPreviewPdf,
            previewPdfDownloadDirectory,
          });
          latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `validated-preview-${invoiceOrdinal}`);

          // 保留既有 Preview/Validate/PDF 链路，但 Excel 要求加费时不能把跳过 Build 误报为成功。
          assertRequestedTcInvAdjustmentsApplied(currentInvoiceAdjustments, buildAdjustmentResult);

          processedInvoiceResults.push({
            ok: true,
            invoiceIndex,
            invoiceNumber: currentInvoiceNumber,
            attemptCount: attemptNumber,
            retryCount: Math.max(0, attemptNumber - 1),
            retryHistory,
            recoveredAfterRetry: attemptNumber > 1,
            clickedInvoiceText,
            poddDate: currentPoddDate,
            cargoHandoverDateResult,
            buildAdjustmentResult,
            previewResult,
            finalUrl: safePageUrl(page),
          });
          await showTcInvBadge(`Invoice ${currentInvoiceNumber} 已完成`, {
            phase: "invoice-complete",
            currentCount: invoiceOrdinal,
            completedCount: processedInvoiceResults.filter((item) => item.ok).length,
            failedCount: processedInvoiceResults.filter((item) => !item.ok).length,
            invoiceNumber: currentInvoiceNumber,
          });
          continue;
        }

        if (noChargeInvoice) {
          stage = `Fill Cargo handover/FCR date for date-only Invoice (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
          await showTcInvBadge(`正在填写空金额 Invoice ${currentInvoiceNumber} 的日期`, {
            phase: "invoice-date",
            currentCount: invoiceOrdinal,
            invoiceNumber: currentInvoiceNumber,
          });
          cargoHandoverDateResult = await fillOptionalCargoHandoverFcrDate(page, currentPoddDate, config, log, activeRun.runId);
          if (cargoHandoverDateResult.attempted) {
            latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `detail-podd-no-charge-${invoiceOrdinal}`);
          }
          buildAdjustmentResult = createSkippedBuildAdjustmentResult("no-charge-date-only-skip-build", currentInvoiceAdjustments);

          stage = `Open Preview for date-only Invoice (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
          await showTcInvBadge(`正在打开空金额 Invoice ${currentInvoiceNumber} Preview`, {
            phase: "invoice-preview",
            currentCount: invoiceOrdinal,
            invoiceNumber: currentInvoiceNumber,
          });
          previewResult = await openPreviewStep(page, config, log, activeRun.runId, currentInvoiceNumber);
          previewResult.noCharge = true;
          latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `preview-no-charge-${invoiceOrdinal}`);

          stage = `Click Validate and download PDF for date-only Invoice (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
          await showTcInvBadge(`正在点击空金额 Invoice ${currentInvoiceNumber} Validate 并下载 PDF`, {
            phase: "invoice-validate",
            currentCount: invoiceOrdinal,
            invoiceNumber: currentInvoiceNumber,
          });
          previewResult.validateResult = await clickPreviewValidateButton(page, config, log, activeRun.runId, currentInvoiceNumber, {
            downloadPreviewPdf,
            previewPdfDownloadDirectory,
          });
          latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `validated-no-charge-${invoiceOrdinal}`);

          processedInvoiceResults.push({
            ok: true,
            invoiceIndex,
            invoiceNumber: currentInvoiceNumber,
            attemptCount: attemptNumber,
            retryCount: Math.max(0, attemptNumber - 1),
            retryHistory,
            recoveredAfterRetry: attemptNumber > 1,
            clickedInvoiceText,
            poddDate: currentPoddDate,
            cargoHandoverDateResult,
            buildAdjustmentResult,
            previewResult,
            finalUrl: safePageUrl(page),
          });
          await showTcInvBadge(`空金额 Invoice ${currentInvoiceNumber} 已完成`, {
            phase: "invoice-complete",
            currentCount: invoiceOrdinal,
            completedCount: processedInvoiceResults.filter((item) => item.ok).length,
            failedCount: processedInvoiceResults.filter((item) => !item.ok).length,
            invoiceNumber: currentInvoiceNumber,
          });
          continue;
        }

        stage = `填 Cargo handover/FCR date (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
        await showTcInvBadge(`正在处理 Invoice ${currentInvoiceNumber} 的 Cargo handover/FCR date`, {
          phase: "invoice-date",
          currentCount: invoiceOrdinal,
          invoiceNumber: currentInvoiceNumber,
        });
        cargoHandoverDateResult = await fillOptionalCargoHandoverFcrDate(page, currentPoddDate, config, log, activeRun.runId);
        if (cargoHandoverDateResult.attempted) {
          latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `detail-podd-${invoiceOrdinal}`);
        }

        stage = `打开 Build 并录入费用 (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
        await showTcInvBadge(`正在处理 Invoice ${currentInvoiceNumber} 的 Build 费用`, {
          phase: "invoice-build",
          currentCount: invoiceOrdinal,
          invoiceNumber: currentInvoiceNumber,
        });
        buildAdjustmentResult = await runWithTcInvAdjustmentCatalogLock(
          () => openBuildStepAndApplyAdjustments(page, currentInvoiceAdjustments, config, log, activeRun.runId),
        );
        latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `build-charge-${invoiceOrdinal}`);

        stage = `打开 Preview (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
        await showTcInvBadge(`正在打开 Invoice ${currentInvoiceNumber} Preview`, {
          phase: "invoice-preview",
          currentCount: invoiceOrdinal,
          invoiceNumber: currentInvoiceNumber,
        });
        previewResult = await openPreviewStep(page, config, log, activeRun.runId, currentInvoiceNumber);
        latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `preview-${invoiceOrdinal}`);

        stage = `点击 Validate 并下载 PDF (${invoiceOrdinal}/${invoiceNumbersToProcess.length})`;
        await showTcInvBadge(`正在点击 Invoice ${currentInvoiceNumber} Validate 并下载 PDF`, {
          phase: "invoice-validate",
          currentCount: invoiceOrdinal,
          invoiceNumber: currentInvoiceNumber,
        });
        previewResult.validateResult = await clickPreviewValidateButton(page, config, log, activeRun.runId, currentInvoiceNumber, {
          downloadPreviewPdf,
          previewPdfDownloadDirectory,
        });
        latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `validated-${invoiceOrdinal}`);

        processedInvoiceResults.push({
          ok: true,
          invoiceIndex,
          invoiceNumber: currentInvoiceNumber,
          attemptCount: attemptNumber,
          retryCount: Math.max(0, attemptNumber - 1),
          retryHistory,
          recoveredAfterRetry: attemptNumber > 1,
          clickedInvoiceText,
          poddDate: currentPoddDate,
          cargoHandoverDateResult,
          buildAdjustmentResult,
          previewResult,
          finalUrl: safePageUrl(page),
        });
        await showTcInvBadge(`Invoice ${currentInvoiceNumber} 已完成`, {
          phase: "invoice-complete",
          currentCount: invoiceOrdinal,
          completedCount: processedInvoiceResults.filter((item) => item.ok).length,
          failedCount: processedInvoiceResults.filter((item) => !item.ok).length,
          invoiceNumber: currentInvoiceNumber,
        });
      } catch (invoiceError) {
        const invoiceErrorMessage = invoiceError instanceof Error ? invoiceError.message : String(invoiceError || "");
        const buildResultFromError = invoiceError && typeof invoiceError === "object"
          ? invoiceError.tcInvBuildAdjustmentResult
          : null;
        if (buildResultFromError) {
          buildAdjustmentResult = buildResultFromError;
        }
        const validateResultFromError = invoiceError && typeof invoiceError === "object"
          ? invoiceError.tcInvValidateResult
          : null;
        if (validateResultFromError) {
          previewResult = {
            ...previewResult,
            validateResult: validateResultFromError,
          };
        }
        if (
          downloadPreviewPdf
          && previewResult?.opened
          && /Validate|PDF/i.test(stage)
          && !previewResult?.validateResult?.previewPdfDownloadResult
        ) {
          previewResult = {
            ...previewResult,
            validateResult: {
              ...(previewResult.validateResult || {}),
              invoiceNumber: currentInvoiceNumber,
              previewPdfDownloadResult: {
                enabled: true,
                ok: false,
                invoiceNumber: currentInvoiceNumber,
                fileName: "",
                filePath: "",
                pdfUrl: "",
                downloadDirectory: previewPdfDownloadDirectory,
                downloadSource: "",
                error: invoiceErrorMessage,
                size: 0,
              },
            },
          };
        }
        latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, `invoice-error-${invoiceOrdinal}`).catch(() => latestScreenshotPath);
        const transientFailure = await detectTransientTcInvInvoiceFailure(page, invoiceError, stage);
        const requeueResult = requeueTransientTcInvInvoice(
          invoiceWorkQueue,
          workItem,
          transientFailure,
          retryPolicy,
        );
        if (requeueResult.requeued) {
          transientRetryEvents.push(requeueResult.event);
          await showTcInvBadge(
            `Invoice ${currentInvoiceNumber} 遇到 Infor Nexus 临时错误，已放回未完成队列`,
            {
              phase: "invoice-requeued",
              currentCount: processedInvoiceResults.length,
              completedCount: processedInvoiceResults.filter((item) => item.ok).length,
              failedCount: processedInvoiceResults.filter((item) => !item.ok).length,
              pendingCount: invoiceWorkQueue.length,
              invoiceNumber: currentInvoiceNumber,
              retryAttempt: requeueResult.nextAttemptNumber,
              retryDelayMs: requeueResult.retryDelayMs,
            },
          );
          log("TC INV transient invoice failure requeued behind unfinished invoices.", {
            runId: activeRun.runId,
            invoiceNumber: currentInvoiceNumber,
            stage,
            attemptNumber,
            nextAttemptNumber: requeueResult.nextAttemptNumber,
            retryDelayMs: requeueResult.retryDelayMs,
            pendingCount: invoiceWorkQueue.length,
            reason: transientFailure.reason,
            statusCode: transientFailure.statusCode,
            message: invoiceErrorMessage,
          });
          continue;
        }
        const finalRetryHistory = transientFailure.retryable
          ? [...retryHistory, requeueResult.event]
          : retryHistory;
        processedInvoiceResults.push({
          ok: false,
          invoiceIndex,
          invoiceNumber: currentInvoiceNumber,
          attemptCount: attemptNumber,
          retryCount: Math.max(0, attemptNumber - 1),
          retryHistory: finalRetryHistory,
          retryExhausted: Boolean(transientFailure.retryable),
          transientFailure,
          clickedInvoiceText,
          poddDate: currentPoddDate,
          cargoHandoverDateResult,
          buildAdjustmentResult,
          previewResult,
          errorStage: stage,
          errorMessage: invoiceErrorMessage,
          finalUrl: safePageUrl(page),
          latestScreenshotPath,
        });
        await showTcInvBadge(`Invoice ${currentInvoiceNumber} 处理失败，已记录`, {
          phase: "failed",
          currentCount: invoiceOrdinal,
          completedCount: processedInvoiceResults.filter((item) => item.ok).length,
          failedCount: processedInvoiceResults.filter((item) => !item.ok).length,
          invoiceNumber: currentInvoiceNumber,
        });
        log("TC INV invoice failed, continuing with next invoice.", {
          runId: activeRun.runId,
          invoiceNumber: currentInvoiceNumber,
          stage,
          message: invoiceErrorMessage,
        });
      }
      }
    } else {
      const concurrentResult = await runConcurrentTcInvInvoiceQueue({
        activeRun,
        artifactsDir,
        config,
        context,
        downloadPreviewPdf,
        invoiceWorkQueue,
        log,
        mainPage: page,
        previewPdfDownloadDirectory,
        processedInvoiceResults,
        retryPolicy,
        showTcInvBadge,
        transientRetryEvents,
        workbook,
      });
      processingAttemptCount = concurrentResult.processingAttemptCount;
      effectiveInvoiceConcurrency = concurrentResult.concurrency;
      const latestResult = concurrentResult.latestResult;
      if (latestResult) {
        currentInvoiceNumber = latestResult.invoiceNumber || currentInvoiceNumber;
        clickedInvoiceText = latestResult.clickedInvoiceText || "";
        cargoHandoverDateResult = latestResult.cargoHandoverDateResult || cargoHandoverDateResult;
        buildAdjustmentResult = latestResult.buildAdjustmentResult || buildAdjustmentResult;
        previewResult = latestResult.previewResult || previewResult;
        latestScreenshotPath = latestResult.latestScreenshotPath || latestScreenshotPath;
      }
    }

    processedInvoiceResults.sort(
      (left, right) => Number(left?.invoiceIndex || 0) - Number(right?.invoiceIndex || 0),
    );
    const invoiceSummary = summarizeInvoiceResults(processedInvoiceResults, invoiceNumbersToProcess.length);
    const previewPdfDownloadSummary = summarizeTcInvPreviewPdfDownloads(processedInvoiceResults, {
      downloadPreviewPdf,
      previewPdfDownloadDirectory,
      previewPdfDownloadRootDirectory,
    });
    await showTcInvBadge(
      invoiceSummary.failedInvoiceCount > 0
        ? "TC INV 自动化已完成，存在失败记录"
        : "TC INV 自动化已全部完成",
      {
        phase: invoiceSummary.failedInvoiceCount > 0 ? "failed" : "complete",
        completedCount: invoiceSummary.completedInvoiceCount,
        failedCount: invoiceSummary.failedInvoiceCount,
        currentCount: invoiceSummary.attemptedInvoiceCount,
        totalCount: invoiceSummary.attemptedInvoiceCount,
      },
    );
    const finalUrl = safePageUrl(page);
    const title = await safePageTitle(page);
    log("TC INV workflow opened invoice detail page.", {
      runId: activeRun.runId,
      finalUrl,
      invoiceNumber,
      attemptedInvoiceCount: invoiceSummary.attemptedInvoiceCount,
      completedInvoiceCount: invoiceSummary.completedInvoiceCount,
      failedInvoiceCount: invoiceSummary.failedInvoiceCount,
      totalInvoiceCount: invoiceNumbersToProcess.length,
      poddDate,
      cargoHandoverDateResult,
      buildAdjustmentResult,
      previewResult,
      navigationMode,
      title,
      totalRowCount: workbook.rows.length,
    });

    if (config.keepBrowserOpenOnSuccessMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnSuccessMs).catch(() => {});
    }

    return {
      ok: invoiceSummary.failedInvoiceCount === 0,
      runId: activeRun.runId,
      startedAt,
      generatedAt: new Date().toISOString(),
      automationId: "xo-tc-inv-automation",
      inputMode: "xo-tc-inv-invoice-search",
      inputFileName,
      homeOpened,
      invoicesOpened,
      invoiceFilterApplied,
      invoiceDetailOpened,
      searchedInvoiceNumber: invoiceNumber,
      currentInvoiceNumber,
      attemptedInvoiceCount: invoiceSummary.attemptedInvoiceCount,
      completedInvoiceNumbers: invoiceSummary.completedInvoiceNumbers,
      completedInvoiceCount: invoiceSummary.completedInvoiceCount,
      failedInvoiceNumbers: invoiceSummary.failedInvoiceNumbers,
      failedInvoiceCount: invoiceSummary.failedInvoiceCount,
      hasInvoiceFailures: invoiceSummary.hasInvoiceFailures,
      allInvoicesAttempted: invoiceSummary.allInvoicesAttempted,
      allInvoicesCompleted: invoiceSummary.failedInvoiceCount === 0
        && invoiceSummary.completedInvoiceCount === invoiceNumbersToProcess.length,
      processingAttemptCount,
      invoiceConcurrency: effectiveInvoiceConcurrency,
      transientRetryCount: transientRetryEvents.length,
      retriedInvoiceNumbers: invoiceSummary.retriedInvoiceNumbers,
      recoveredAfterRetryCount: invoiceSummary.recoveredAfterRetryCount,
      transientRetryEvents,
      processedInvoiceResults,
      previewPdfDownloadEnabled: previewPdfDownloadSummary.enabled,
      previewPdfDownloadRootDirectory,
      previewPdfDownloadDirectory,
      previewPdfDownloadedCount: previewPdfDownloadSummary.downloadedCount,
      previewPdfDownloadFailedCount: previewPdfDownloadSummary.failedCount,
      previewPdfSavedPaths: previewPdfDownloadSummary.savedPaths,
      previewPdfDownloadResults: previewPdfDownloadSummary.results,
      clickedInvoiceText,
      firstPoddDate: poddDate,
      cargoHandoverDateResult,
      cargoHandoverDateFilled: cargoHandoverDateResult.filled,
      buildAdjustmentResult,
      buildStepOpened: buildAdjustmentResult.opened,
      adjustmentChargeSelected: buildAdjustmentResult.chargeSelected,
      previewResult,
      previewOpened: invoiceSummary.completedInvoiceResults.some((item) => item.previewResult?.opened),
      invoiceNumbers: workbook.invoiceNumbers,
      sheetName: workbook.sheetName,
      headerRowIndex: workbook.headerRowIndex,
      totalRowCount: workbook.rows.length,
      factories: workbook.factories,
      workbookWarnings: workbook.warnings,
      finalUrl,
      title,
      latestScreenshotPath,
      message: buildTcInvCompletionMessage(invoiceSummary, previewPdfDownloadSummary),
    };
  } catch (error) {
    latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, "error").catch(() => "");
    const finalUrl = safePageUrl(page);
    const title = await safePageTitle(page);
    const invoiceSummary = summarizeInvoiceResults(processedInvoiceResults, invoiceNumbersToProcess.length);
    const previewPdfDownloadSummary = summarizeTcInvPreviewPdfDownloads(processedInvoiceResults, {
      downloadPreviewPdf,
      previewPdfDownloadDirectory,
      previewPdfDownloadRootDirectory,
    });
    await showTcInvBadge("TC INV 自动化失败，已记录错误信息", {
      phase: "failed",
      completedCount: invoiceSummary.completedInvoiceCount,
      failedCount: invoiceSummary.failedInvoiceCount,
      currentCount: invoiceSummary.attemptedInvoiceCount,
      totalCount: invoiceSummary.attemptedInvoiceCount,
    });

    if (page && config.keepBrowserOpenOnErrorMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnErrorMs).catch(() => {});
    }

    return {
      ok: false,
      runId: activeRun.runId,
      startedAt,
      generatedAt: new Date().toISOString(),
      automationId: "xo-tc-inv-automation",
      inputMode: "xo-tc-inv-invoice-search",
      inputFileName,
      stage,
      homeOpened,
      invoicesOpened,
      invoiceFilterApplied,
      invoiceDetailOpened,
      searchedInvoiceNumber: invoiceNumber,
      currentInvoiceNumber,
      attemptedInvoiceCount: invoiceSummary.attemptedInvoiceCount,
      completedInvoiceNumbers: invoiceSummary.completedInvoiceNumbers,
      completedInvoiceCount: invoiceSummary.completedInvoiceCount,
      failedInvoiceNumbers: invoiceSummary.failedInvoiceNumbers,
      failedInvoiceCount: invoiceSummary.failedInvoiceCount,
      hasInvoiceFailures: invoiceSummary.hasInvoiceFailures,
      allInvoicesAttempted: invoiceSummary.allInvoicesAttempted,
      allInvoicesCompleted: false,
      processingAttemptCount,
      invoiceConcurrency: effectiveInvoiceConcurrency,
      transientRetryCount: transientRetryEvents.length,
      retriedInvoiceNumbers: invoiceSummary.retriedInvoiceNumbers,
      recoveredAfterRetryCount: invoiceSummary.recoveredAfterRetryCount,
      pendingInvoiceNumbers: invoiceWorkQueue.map((item) => item.invoiceNumber),
      transientRetryEvents,
      processedInvoiceResults,
      previewPdfDownloadEnabled: previewPdfDownloadSummary.enabled,
      previewPdfDownloadRootDirectory,
      previewPdfDownloadDirectory,
      previewPdfDownloadedCount: previewPdfDownloadSummary.downloadedCount,
      previewPdfDownloadFailedCount: previewPdfDownloadSummary.failedCount,
      previewPdfSavedPaths: previewPdfDownloadSummary.savedPaths,
      previewPdfDownloadResults: previewPdfDownloadSummary.results,
      clickedInvoiceText,
      firstPoddDate: poddDate,
      cargoHandoverDateResult,
      cargoHandoverDateFilled: cargoHandoverDateResult.filled,
      buildAdjustmentResult,
      buildStepOpened: buildAdjustmentResult.opened,
      adjustmentChargeSelected: buildAdjustmentResult.chargeSelected,
      previewResult,
      previewOpened: previewResult.opened,
      invoiceNumbers: workbook.invoiceNumbers,
      sheetName: workbook.sheetName,
      headerRowIndex: workbook.headerRowIndex,
      totalRowCount: workbook.rows.length,
      factories: workbook.factories,
      workbookWarnings: workbook.warnings,
      finalUrl,
      title,
      latestScreenshotPath,
      message: buildTcInvFailureMessage(error, stage, currentInvoiceNumber || invoiceNumber),
    };
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

export async function runConcurrentTcInvInvoiceQueue(options) {
  const {
    activeRun,
    artifactsDir,
    config,
    context,
    downloadPreviewPdf,
    invoiceWorkQueue,
    log,
    mainPage,
    previewPdfDownloadDirectory,
    processInvoiceWorkItem = processTcInvInvoiceWorkItem,
    processedInvoiceResults,
    retryPolicy,
    showTcInvBadge,
    transientRetryEvents,
    workbook,
  } = options;
  const workerCount = Math.min(
    Math.max(1, Number(retryPolicy?.concurrency || TC_INV_INVOICE_CONCURRENCY)),
    Math.max(1, invoiceWorkQueue.length),
  );
  const workerPages = [mainPage];
  let processingAttemptCount = 0;
  let latestResult = null;

  for (let workerIndex = 1; workerIndex < workerCount; workerIndex += 1) {
    const workerPage = await context.newPage();
    workerPage.setDefaultTimeout(config.navigationTimeoutMs);
    workerPage.setDefaultNavigationTimeout(config.navigationTimeoutMs);
    workerPages.push(workerPage);
  }

  const runWorker = async (initialPage, workerIndex) => {
    let workerPage = initialPage;
    while (true) {
      const selection = takeNextTcInvInvoiceWorkItem(invoiceWorkQueue);
      if (!selection.workItem) {
        if (invoiceWorkQueue.length === 0) return;
        await waitForTcInvRetryDelay(workerPage, selection.waitMs);
        continue;
      }

      const workItem = selection.workItem;
      processingAttemptCount += 1;
      if (!workerPage || workerPage.isClosed?.()) {
        workerPage = await context.newPage();
        workerPage.setDefaultTimeout(config.navigationTimeoutMs);
        workerPage.setDefaultNavigationTimeout(config.navigationTimeoutMs);
      }

      try {
        const invoiceResult = await processInvoiceWorkItem({
          activeRun,
          artifactsDir,
          config,
          downloadPreviewPdf,
          log,
          page: workerPage,
          previewPdfDownloadDirectory,
          showTcInvBadge,
          workItem,
          workbook,
          workerIndex,
        });
        processedInvoiceResults.push(invoiceResult);
        latestResult = invoiceResult;
        await showTcInvBadge(`Invoice ${invoiceResult.invoiceNumber} 已完成`, {
          phase: "invoice-complete",
          currentCount: processedInvoiceResults.length,
          completedCount: processedInvoiceResults.filter((item) => item.ok).length,
          failedCount: processedInvoiceResults.filter((item) => !item.ok).length,
          pendingCount: invoiceWorkQueue.length,
          invoiceNumber: invoiceResult.invoiceNumber,
          workerIndex: workerIndex + 1,
          workerCount,
        }, workerPage);
      } catch (invoiceError) {
        const state = invoiceError && typeof invoiceError === "object"
          ? invoiceError.tcInvInvoiceState || {}
          : {};
        const invoiceErrorMessage = invoiceError instanceof Error
          ? invoiceError.message
          : String(invoiceError || "");
        const transientFailure = await detectTransientTcInvInvoiceFailure(
          workerPage,
          invoiceError,
          state.stage || "process Invoice",
        );
        const requeueResult = requeueTransientTcInvInvoice(
          invoiceWorkQueue,
          workItem,
          transientFailure,
          retryPolicy,
        );

        if (requeueResult.requeued) {
          transientRetryEvents.push(requeueResult.event);
          await showTcInvBadge(
            `Invoice ${workItem.invoiceNumber} 遇到临时错误，已放回未完成队列`,
            {
              phase: "invoice-requeued",
              currentCount: processedInvoiceResults.length,
              completedCount: processedInvoiceResults.filter((item) => item.ok).length,
              failedCount: processedInvoiceResults.filter((item) => !item.ok).length,
              pendingCount: invoiceWorkQueue.length,
              invoiceNumber: workItem.invoiceNumber,
              retryAttempt: requeueResult.nextAttemptNumber,
              retryDelayMs: requeueResult.retryDelayMs,
              workerIndex: workerIndex + 1,
              workerCount,
            },
            workerPage,
          );
          log("XO TC INV transient invoice failure requeued behind unfinished invoices.", {
            runId: activeRun.runId,
            invoiceNumber: workItem.invoiceNumber,
            stage: state.stage || "",
            attemptNumber: workItem.attemptNumber,
            nextAttemptNumber: requeueResult.nextAttemptNumber,
            retryDelayMs: requeueResult.retryDelayMs,
            pendingCount: invoiceWorkQueue.length,
            reason: transientFailure.reason,
            statusCode: transientFailure.statusCode,
            message: invoiceErrorMessage.slice(0, 1000),
            workerIndex: workerIndex + 1,
            workerCount,
          });
          continue;
        }

        const retryHistory = Array.isArray(workItem.retryHistory) ? [...workItem.retryHistory] : [];
        if (transientFailure.retryable) retryHistory.push(requeueResult.event);
        const failedResult = {
          ok: false,
          invoiceIndex: workItem.invoiceIndex,
          invoiceNumber: workItem.invoiceNumber,
          attemptCount: Math.max(1, Number(workItem.attemptNumber || 1)),
          retryCount: Math.max(0, Number(workItem.attemptNumber || 1) - 1),
          retryHistory,
          retryExhausted: Boolean(transientFailure.retryable),
          transientFailure,
          clickedInvoiceText: String(state.clickedInvoiceText || ""),
          poddDate: String(state.poddDate || workbook.poddDatesByInvoice?.[workItem.invoiceNumber] || ""),
          cargoHandoverDateResult: state.cargoHandoverDateResult
            || createSkippedCargoHandoverDateResult("", "failed-before-date"),
          buildAdjustmentResult: state.buildAdjustmentResult
            || createSkippedBuildAdjustmentResult("failed-before-build"),
          previewResult: state.previewResult || createSkippedPreviewResult("failed-before-preview"),
          errorStage: String(state.stage || "process Invoice"),
          errorMessage: invoiceErrorMessage,
          finalUrl: safeTcInvPageUrl(workerPage),
          latestScreenshotPath: String(state.latestScreenshotPath || ""),
          workerIndex,
        };
        processedInvoiceResults.push(failedResult);
        latestResult = failedResult;
        await showTcInvBadge(`Invoice ${workItem.invoiceNumber} 重试后仍失败，已记录并继续`, {
          phase: "failed",
          currentCount: processedInvoiceResults.length,
          completedCount: processedInvoiceResults.filter((item) => item.ok).length,
          failedCount: processedInvoiceResults.filter((item) => !item.ok).length,
          pendingCount: invoiceWorkQueue.length,
          invoiceNumber: workItem.invoiceNumber,
          workerIndex: workerIndex + 1,
          workerCount,
        }, workerPage);
        log("XO TC INV invoice failed after retries; continuing the batch.", {
          runId: activeRun.runId,
          invoiceNumber: workItem.invoiceNumber,
          stage: failedResult.errorStage,
          attemptNumber: failedResult.attemptCount,
          retryExhausted: failedResult.retryExhausted,
          message: invoiceErrorMessage,
          workerIndex: workerIndex + 1,
          workerCount,
        });
      }
    }
  };

  try {
    await Promise.all(workerPages.map((workerPage, workerIndex) => runWorker(workerPage, workerIndex)));
  } finally {
    await Promise.all(workerPages.slice(1).map((workerPage) => closeOwnedPage(workerPage, mainPage)));
  }

  processedInvoiceResults.sort(
    (left, right) => Number(left?.invoiceIndex || 0) - Number(right?.invoiceIndex || 0),
  );

  return {
    concurrency: workerCount,
    latestResult,
    processingAttemptCount,
  };
}

async function processTcInvInvoiceWorkItem(options) {
  const {
    activeRun,
    artifactsDir,
    config,
    downloadPreviewPdf,
    log,
    page,
    previewPdfDownloadDirectory,
    showTcInvBadge,
    workItem,
    workbook,
    workerIndex,
  } = options;
  const invoiceIndex = workItem.invoiceIndex;
  const invoiceNumber = workItem.invoiceNumber;
  const attemptNumber = Math.max(1, Number(workItem.attemptNumber || 1));
  const retryHistory = Array.isArray(workItem.retryHistory) ? [...workItem.retryHistory] : [];
  const invoiceOrdinal = invoiceIndex + 1;
  const currentPoddDate = workbook.poddDatesByInvoice?.[invoiceNumber] || "";
  const currentInvoiceAdjustments = workbook.adjustmentsByInvoice?.[invoiceNumber] || null;
  const noChargeInvoice = isNoChargeInvoiceAdjustment(currentInvoiceAdjustments);
  const screenshotLabel = (label) => `worker-${workerIndex + 1}-${label}-${invoiceOrdinal}-attempt-${attemptNumber}`;
  let stage = `open Invoices page (${invoiceOrdinal}/${workbook.invoiceNumbers.length})`;
  let latestScreenshotPath = "";
  let clickedInvoiceText = "";
  let cargoHandoverDateResult = createSkippedCargoHandoverDateResult(currentPoddDate, "not-reached");
  let buildAdjustmentResult = createSkippedBuildAdjustmentResult("not-reached", currentInvoiceAdjustments);
  let previewResult = createSkippedPreviewResult("not-reached");
  const show = (message, details = {}) => showTcInvBadge(message, {
    ...details,
    currentCount: invoiceOrdinal,
    invoiceNumber,
    retryAttempt: attemptNumber,
    workerIndex: workerIndex + 1,
  }, page);

  // 单票状态机分为三条互斥路径：已在 Preview 的恢复路径、空金额票的仅日期路径，
  // 以及填写日期和 Build 费用的常规路径。所有路径最终都需要进入 Preview/Validate，
  // 而 catch 会保留已完成阶段和产物，供队列重试与人工排查使用。
  try {
    await show(`工作位 ${workerIndex + 1} 正在打开 Invoice ${invoiceNumber}`, {
      phase: "open-invoices",
    });
    await openInvoicesPage(page, config, log, activeRun.runId);
    latestScreenshotPath = await captureTcInvScreenshot(
      page,
      artifactsDir,
      activeRun.runId,
      screenshotLabel("invoices"),
    );

    stage = `search Invoice ${invoiceNumber} (${invoiceOrdinal}/${workbook.invoiceNumbers.length})`;
    await show(`正在查询 Invoice ${invoiceNumber}`, { phase: "invoice-search" });
    await applyInvoiceFilter(page, invoiceNumber, config);
    latestScreenshotPath = await captureTcInvScreenshot(
      page,
      artifactsDir,
      activeRun.runId,
      screenshotLabel("applied"),
    );

    stage = `open Invoice ${invoiceNumber} detail (${invoiceOrdinal}/${workbook.invoiceNumbers.length})`;
    await show(`正在打开 Invoice ${invoiceNumber} 详情页`, { phase: "invoice-detail" });
    clickedInvoiceText = await openInvoiceDetail(
      page,
      invoiceNumber,
      config,
      log,
      activeRun.runId,
    );
    latestScreenshotPath = await captureTcInvScreenshot(
      page,
      artifactsDir,
      activeRun.runId,
      screenshotLabel("detail"),
    );

    if (await isInvoicePreviewPage(page)) {
      previewResult = await buildAlreadyOpenPreviewResult(page, invoiceNumber);
      cargoHandoverDateResult = createSkippedCargoHandoverDateResult(currentPoddDate, "already-on-preview");
      buildAdjustmentResult = createSkippedBuildAdjustmentResult(
        noChargeInvoice ? "no-charge-already-on-validate-page" : "already-on-preview",
        currentInvoiceAdjustments,
      );
      const approveResult = await readPreviewApproveAction(page);
      if (approveResult.visible) {
        stage = `recover already validated Invoice ${invoiceNumber}`;
        previewResult.validateResult = await recoverAlreadyValidatedTcInvPreview({
          page,
          config,
          downloadPreviewPdf,
          downloadDirectory: previewPdfDownloadDirectory,
          invoiceNumber,
          log,
          runId: activeRun.runId,
          approveResult,
        });
      } else {
        stage = `validate Invoice ${invoiceNumber} (${invoiceOrdinal}/${workbook.invoiceNumbers.length})`;
        await show(`正在点击 Invoice ${invoiceNumber} Validate 并下载 PDF`, {
          phase: "invoice-validate",
        });
        previewResult.validateResult = await clickPreviewValidateButton(
          page,
          config,
          log,
          activeRun.runId,
          invoiceNumber,
          { downloadPreviewPdf, previewPdfDownloadDirectory },
        );
      }
      // 已经停留在 Preview 的票无法补录费用；下载完成后将该票明确记为失败。
      assertRequestedTcInvAdjustmentsApplied(currentInvoiceAdjustments, buildAdjustmentResult);
    } else if (noChargeInvoice) {
      stage = `fill date-only Invoice ${invoiceNumber}`;
      await show(`正在填写空金额 Invoice ${invoiceNumber} 的日期`, { phase: "invoice-date" });
      cargoHandoverDateResult = await fillOptionalCargoHandoverFcrDate(
        page,
        currentPoddDate,
        config,
        log,
        activeRun.runId,
      );
      buildAdjustmentResult = createSkippedBuildAdjustmentResult(
        "no-charge-date-only-skip-build",
        currentInvoiceAdjustments,
      );
      stage = `open date-only Invoice ${invoiceNumber} Preview`;
      previewResult = await openPreviewStep(page, config, log, activeRun.runId, invoiceNumber);
      previewResult.noCharge = true;
      stage = `validate date-only Invoice ${invoiceNumber}`;
      previewResult.validateResult = await clickPreviewValidateButton(
        page,
        config,
        log,
        activeRun.runId,
        invoiceNumber,
        { downloadPreviewPdf, previewPdfDownloadDirectory },
      );
    } else {
      stage = `fill Cargo handover/FCR date for Invoice ${invoiceNumber}`;
      await show(`正在处理 Invoice ${invoiceNumber} 的 Cargo handover/FCR date`, {
        phase: "invoice-date",
      });
      cargoHandoverDateResult = await fillOptionalCargoHandoverFcrDate(
        page,
        currentPoddDate,
        config,
        log,
        activeRun.runId,
      );
      stage = `apply Build charge for Invoice ${invoiceNumber}`;
      await show(`正在处理 Invoice ${invoiceNumber} 的 Build 费用`, { phase: "invoice-build" });
      buildAdjustmentResult = await runWithTcInvAdjustmentCatalogLock(
        () => openBuildStepAndApplyAdjustments(
          page,
          currentInvoiceAdjustments,
          config,
          log,
          activeRun.runId,
        ),
      );
      stage = `open Invoice ${invoiceNumber} Preview`;
      previewResult = await openPreviewStep(page, config, log, activeRun.runId, invoiceNumber);
      stage = `validate Invoice ${invoiceNumber}`;
      previewResult.validateResult = await clickPreviewValidateButton(
        page,
        config,
        log,
        activeRun.runId,
        invoiceNumber,
        { downloadPreviewPdf, previewPdfDownloadDirectory },
      );
    }

    latestScreenshotPath = await captureTcInvScreenshot(
      page,
      artifactsDir,
      activeRun.runId,
      screenshotLabel("completed"),
    );
    return {
      ok: true,
      invoiceIndex,
      invoiceNumber,
      attemptCount: attemptNumber,
      retryCount: Math.max(0, attemptNumber - 1),
      retryHistory,
      recoveredAfterRetry: attemptNumber > 1,
      clickedInvoiceText,
      poddDate: currentPoddDate,
      cargoHandoverDateResult,
      buildAdjustmentResult,
      previewResult,
      finalUrl: safeTcInvPageUrl(page),
      latestScreenshotPath,
      workerIndex,
    };
  } catch (error) {
    const wrapped = error instanceof Error ? error : new Error(String(error || "Unknown TC INV error"));
    if (wrapped.tcInvBuildAdjustmentResult) {
      buildAdjustmentResult = wrapped.tcInvBuildAdjustmentResult;
    }
    const validateResultFromError = wrapped.tcInvValidateResult;
    if (validateResultFromError) {
      previewResult = {
        ...previewResult,
        validateResult: validateResultFromError,
      };
    }
    latestScreenshotPath = await captureTcInvScreenshot(
      page,
      artifactsDir,
      activeRun.runId,
      screenshotLabel("error"),
    ).catch(() => latestScreenshotPath);
    wrapped.tcInvInvoiceState = {
      stage,
      clickedInvoiceText,
      poddDate: currentPoddDate,
      cargoHandoverDateResult,
      buildAdjustmentResult,
      previewResult,
      latestScreenshotPath,
    };
    throw wrapped;
  }
}

async function recoverAlreadyValidatedTcInvPreview(options) {
  const result = {
    clicked: true,
    alreadyValidated: true,
    invoiceNumber: options.invoiceNumber,
    title: await options.page.title().catch(() => ""),
    url: safeTcInvPageUrl(options.page),
    approveResult: options.approveResult,
  };
  if (options.downloadPreviewPdf) {
    result.previewPdfDownloadResult = await downloadTcInvPreviewPdfAfterValidate({
      page: options.page,
      popupPage: null,
      config: options.config,
      directDownload: null,
      downloadDirectory: options.downloadDirectory,
      invoiceNumber: options.invoiceNumber,
      log: options.log,
      runId: options.runId,
    });
  }
  return result;
}

function safeTcInvPageUrl(page) {
  try {
    return String(page?.url?.() || "");
  } catch {
    return "";
  }
}

export function createTcInvInvoiceWorkQueue(invoiceNumbers = []) {
  return (Array.isArray(invoiceNumbers) ? invoiceNumbers : [])
    .map((invoiceNumber, invoiceIndex) => ({
      invoiceIndex,
      invoiceNumber: String(invoiceNumber || "").trim(),
      attemptNumber: 1,
      readyAt: 0,
      retryHistory: [],
    }))
    .filter((item) => item.invoiceNumber);
}

export function takeNextTcInvInvoiceWorkItem(workQueue, now = Date.now()) {
  if (!Array.isArray(workQueue) || workQueue.length === 0) {
    return { workItem: null, waitMs: 0 };
  }

  const readyIndex = workQueue.findIndex((item) => Number(item?.readyAt || 0) <= now);
  if (readyIndex >= 0) {
    const [workItem] = workQueue.splice(readyIndex, 1);
    return { workItem, waitMs: 0 };
  }

  const nextReadyAt = Math.min(...workQueue.map((item) => Number(item?.readyAt || now)));
  return {
    workItem: null,
    waitMs: Math.max(0, nextReadyAt - now),
  };
}

export function requeueTransientTcInvInvoice(workQueue, workItem, failure, policy = {}, now = Date.now()) {
  const retryPolicy = resolveTcInvTransientRetryPolicy(policy);
  const attemptNumber = Math.max(1, Number(workItem?.attemptNumber || 1));
  const retryCount = Math.max(0, attemptNumber - 1);
  const retryDelayMs = Math.min(
    retryPolicy.maxDelayMs,
    retryPolicy.baseDelayMs * (2 ** retryCount),
  );
  const event = {
    invoiceNumber: String(workItem?.invoiceNumber || ""),
    invoiceIndex: Number(workItem?.invoiceIndex || 0),
    attemptNumber,
    failedAt: new Date(now).toISOString(),
    retryDelayMs,
    reason: String(failure?.reason || ""),
    statusCode: Number(failure?.statusCode || 0),
    stage: String(failure?.stage || ""),
    message: String(failure?.message || "").slice(0, 500),
    pageUrl: String(failure?.pageUrl || "").slice(0, 1000),
    pageTitle: String(failure?.pageTitle || "").slice(0, 240),
  };

  if (!failure?.retryable || retryCount >= retryPolicy.maxRetries || !Array.isArray(workQueue)) {
    return {
      requeued: false,
      event,
      retryDelayMs: 0,
      nextAttemptNumber: attemptNumber,
    };
  }

  workQueue.push({
    ...workItem,
    attemptNumber: attemptNumber + 1,
    readyAt: now + retryDelayMs,
    retryHistory: [
      ...(Array.isArray(workItem?.retryHistory) ? workItem.retryHistory : []),
      event,
    ],
  });

  return {
    requeued: true,
    event,
    retryDelayMs,
    nextAttemptNumber: attemptNumber + 1,
  };
}

export async function detectTransientTcInvInvoiceFailure(page, error, stage = "") {
  const attached = error && typeof error === "object" ? error.tcInvTransientFailure : null;
  if (attached?.retryable) {
    return {
      ...attached,
      stage: String(attached.stage || stage || ""),
    };
  }

  const message = error instanceof Error ? error.message : String(error || "");
  const pageState = await readTcInvPageFailureState(page);
  const combined = [message, pageState.title, pageState.bodyText, pageState.url, stage]
    .filter(Boolean)
    .join("\n");
  const nonRetryableBusinessFailure = /no invoices|specified filters|exact match|Excel|Access Code|invalid|incorrect|authentication failed|login failed|Apply.*(?:not found|未找到).*Invoice/i.test(message);
  const statusMatch = combined.match(/(?:HTTP|status|error\s*code)\s*[:#-]?\s*\b(500|502|503|504|520|521|522|523|524)\b/i)
    || combined.match(/\b(500|502|503|504|520|521|522|523|524)\b\s*(?:bad\s*gateway|gateway\s*timeout|service\s*unavailable|host\s*error)/i);
  const statusCode = Number(statusMatch?.[1] || 0);
  const gatewayFailure = /bad\s*gateway|gateway\s*(?:error|timeout)|cloudflare|host\s*error|web\s*server\s*reported|service\s*unavailable|temporarily\s*unavailable/i.test(combined)
    || statusCode >= 500;
  const networkFailure = /ERR_[A-Z0-9_]+|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket\s*hang\s*up|connection\s*(?:reset|closed)|network\s*error|fetch\s*failed/i.test(combined);
  const pageClosedFailure = /target\s*page.*closed|page.*has\s*been\s*closed|browser.*closed|context.*closed/i.test(message);
  const timeoutFailure = /timeout|timed\s*out|waiting\s*for|navigation/i.test(message);
  const retryable = !nonRetryableBusinessFailure
    && (gatewayFailure || networkFailure || pageClosedFailure || timeoutFailure);
  const reason = gatewayFailure
    ? "infor-nexus-gateway"
    : networkFailure
      ? "browser-network"
      : pageClosedFailure
        ? "browser-page-closed"
        : timeoutFailure
          ? "browser-timeout"
          : "non-retryable";

  return {
    retryable,
    reason,
    statusCode,
    stage: String(stage || ""),
    message: message || (gatewayFailure ? `Infor Nexus temporary gateway error${statusCode ? ` HTTP ${statusCode}` : ""}.` : ""),
    pageUrl: pageState.url,
    pageTitle: pageState.title,
  };
}

async function readTcInvPageFailureState(page) {
  if (!page) return { url: "", title: "", bodyText: "" };
  const url = (() => {
    try {
      return String(page.url?.() || "");
    } catch {
      return "";
    }
  })();
  const title = typeof page.title === "function"
    ? await page.title().catch(() => "")
    : "";
  const bodyText = typeof page.evaluate === "function"
    ? await page.evaluate(() => document.body?.innerText || "").catch(() => "")
    : "";
  return {
    url,
    title: String(title).slice(0, 240),
    bodyText: String(bodyText).slice(0, 2000),
  };
}

async function throwIfTransientTcInvPageFailure(page, stage) {
  const failure = await detectTransientTcInvInvoiceFailure(page, null, stage);
  if (!failure.retryable) return;
  const error = new Error(
    `Infor Nexus temporary page failure${failure.statusCode ? ` HTTP ${failure.statusCode}` : ""} at ${stage}.`,
  );
  error.tcInvTransientFailure = failure;
  throw error;
}

export function resolveTcInvTransientRetryPolicy(value = {}) {
  return {
    concurrency: resolveBoundedInteger(
      value?.concurrency ?? value?.tcInvConcurrency,
      TC_INV_INVOICE_CONCURRENCY,
      1,
      TC_INV_INVOICE_CONCURRENCY,
    ),
    maxRetries: resolveBoundedInteger(
      value?.maxRetries ?? value?.tcInvTransientRetryCount,
      TC_INV_TRANSIENT_RETRY_COUNT,
      0,
      8,
    ),
    baseDelayMs: resolveBoundedInteger(
      value?.baseDelayMs ?? value?.tcInvTransientRetryBaseDelayMs,
      TC_INV_TRANSIENT_RETRY_BASE_DELAY_MS,
      0,
      60000,
    ),
    maxDelayMs: resolveBoundedInteger(
      value?.maxDelayMs ?? value?.tcInvTransientRetryMaxDelayMs,
      TC_INV_TRANSIENT_RETRY_MAX_DELAY_MS,
      0,
      120000,
    ),
  };
}

function resolveBoundedInteger(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

async function waitForTcInvRetryDelay(page, waitMs) {
  const delayMs = Math.max(0, Number(waitMs || 0));
  if (delayMs <= 0) return;
  if (page && typeof page.waitForTimeout === "function") {
    await page.waitForTimeout(delayMs).catch(() => {});
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function openInvoicesPageWithTransientRetry(page, config, log, runId, policy) {
  const retryPolicy = resolveTcInvTransientRetryPolicy(policy);
  let lastError = null;
  for (let attemptNumber = 1; attemptNumber <= retryPolicy.maxRetries + 1; attemptNumber += 1) {
    try {
      return await openInvoicesPage(page, config, log, runId);
    } catch (error) {
      lastError = error;
      const failure = await detectTransientTcInvInvoiceFailure(page, error, "open Invoices page");
      if (!failure.retryable || attemptNumber > retryPolicy.maxRetries) {
        throw error;
      }
      const retryDelayMs = Math.min(
        retryPolicy.maxDelayMs,
        retryPolicy.baseDelayMs * (2 ** (attemptNumber - 1)),
      );
      log("TC INV Invoices page temporarily unavailable; retrying before the batch starts.", {
        runId,
        attemptNumber,
        nextAttemptNumber: attemptNumber + 1,
        retryDelayMs,
        reason: failure.reason,
        statusCode: failure.statusCode,
      });
      await waitForTcInvRetryDelay(page, retryDelayMs);
    }
  }
  throw lastError || new Error("Infor Nexus Invoices page could not be opened.");
}

async function openLoginPageWithRetry(page, config, log, runId) {
  let lastErrorMessage = "";
  for (let attempt = 1; attempt <= LOGIN_PAGE_OPEN_RETRY_COUNT; attempt += 1) {
    try {
      await page.goto(config.loginUrl, {
        waitUntil: "domcontentloaded",
        timeout: config.navigationTimeoutMs,
      });
      await waitForPageSettled(page, config);
      await throwIfTransientTcInvPageFailure(page, "open login page");
      const browserError = await readBrowserNetworkError(page);
      if (browserError) {
        throw new Error(browserError);
      }
      return;
    } catch (error) {
      lastErrorMessage = error instanceof Error ? error.message : String(error || "");
      log("TC INV login page open failed, retrying.", {
        runId,
        attempt,
        maxAttempts: LOGIN_PAGE_OPEN_RETRY_COUNT,
        message: lastErrorMessage,
      });
      if (attempt < LOGIN_PAGE_OPEN_RETRY_COUNT) {
        await page.waitForTimeout(1000 * attempt).catch(() => {});
      }
    }
  }

  throw new Error(`打开 Infor Nexus 登录页失败，已重试 ${LOGIN_PAGE_OPEN_RETRY_COUNT} 次：${lastErrorMessage || "未知网络错误"}`);
}

async function readBrowserNetworkError(page) {
  const url = page.url();
  const bodyText = await page.evaluate(() => document.body?.innerText || "").catch(() => "");
  if (/chrome-error:\/\//i.test(url) || /ERR_CONNECTION_RESET|无法访问此页面|This site can.?t be reached/i.test(bodyText)) {
    const code = bodyText.match(/ERR_[A-Z0-9_]+/)?.[0] || "browser network error";
    return `浏览器网络错误页：${code}`;
  }
  return "";
}

async function openInvoicesPage(page, config, log, runId) {
  const input = page.locator(INVOICE_FILTER_SELECTOR).first();
  if (await isLocatorVisible(input, 1000)) {
    return "already-on-invoices";
  }

  if (isAnyInvoicesPageUrl(safeTcInvPageUrl(page))) {
    const classicViewResult = await ensureClassicInvoicesView(page, config, log, runId);
    if (classicViewResult.switched || await isLocatorVisible(input, 1000)) {
      return classicViewResult.switched ? "existing-modern-to-classic" : "already-on-invoices";
    }
  }

  const applicationsNav = page.locator("#navmenu__applications").first();
  if (await isLocatorVisible(applicationsNav, 3000)) {
    try {
      await applicationsNav.click({ timeout: Math.min(config.navigationTimeoutMs, 5000) });
      const invoicesNavFromApplications = page.locator(INVOICES_NAV_SELECTOR).first();
      if (await isLocatorVisible(invoicesNavFromApplications, Math.min(config.navigationTimeoutMs, 8000))) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
          invoicesNavFromApplications.click({ timeout: config.navigationTimeoutMs }),
        ]);
        await throwIfTransientTcInvPageFailure(page, "open Invoices page from Applications");
        const classicViewResult = await ensureClassicInvoicesView(page, config, log, runId);
        await input.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
        await waitForPageSettled(page, config);
        return classicViewResult.switched
          ? "applications-invoices-nav-classic-view"
          : "applications-invoices-nav";
      }
    } catch (error) {
      log("TC INV Applications -> Invoices nav failed, trying direct Invoices nav.", {
        runId,
        message: error instanceof Error ? error.message : String(error || ""),
      });
    }
  }

  const nav = page.locator(INVOICES_NAV_SELECTOR).first();
  if (await isLocatorVisible(nav, Math.min(config.navigationTimeoutMs, 8000))) {
    try {
      await Promise.all([
        page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
        nav.click({ timeout: config.navigationTimeoutMs }),
      ]);
      await throwIfTransientTcInvPageFailure(page, "open Invoices page from navigation");
      const classicViewResult = await ensureClassicInvoicesView(page, config, log, runId);
      await input.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
      await waitForPageSettled(page, config);
      return classicViewResult.switched ? "nav-click-classic-view" : "nav-click";
    } catch (error) {
      log("TC INV Invoices nav click failed, falling back to direct URL.", {
        runId,
        message: error instanceof Error ? error.message : String(error || ""),
      });
    }
  }

  await page.goto(buildInforNexusUrl(config, INVOICES_PAGE_PATH), {
    waitUntil: "domcontentloaded",
    timeout: config.navigationTimeoutMs,
  });
  await throwIfTransientTcInvPageFailure(page, "open Invoices page directly");
  const classicViewResult = await ensureClassicInvoicesView(page, config, log, runId);
  await input.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await waitForPageSettled(page, config);
  return classicViewResult.switched ? "direct-url-classic-view" : "direct-url";
}

function isAnyInvoicesPageUrl(value) {
  try {
    return /^\/(?:en\/trade\/)?(?:InvoicesView\.jsp|InProgressInvoices)$/i.test(new URL(String(value || "")).pathname);
  } catch {
    return /\/(?:InvoicesView\.jsp|InProgressInvoices)(?:[?#]|$)/i.test(String(value || ""));
  }
}

async function applyInvoiceFilter(page, invoiceNumber, config) {
  if (!invoiceNumber) {
    throw new Error("Excel 中没有可用于查询的 Invoice#。");
  }

  const input = page.locator(INVOICE_FILTER_SELECTOR).first();
  const inputFill = await fillLocatorAndVerify(input, invoiceNumber, {
    label: `Invoice# filter ${invoiceNumber}`,
    timeoutMs: config.navigationTimeoutMs,
  });
  const actualValue = inputFill.actual;
  if (actualValue.trim() !== invoiceNumber) {
    throw new Error(`Invoice# 输入框填入失败：期望 ${invoiceNumber}，当前为 ${actualValue || "空值"}。`);
  }

  const applyButton = page.locator(APPLY_BUTTON_SELECTOR).first();
  await applyButton.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
    applyButton.click({ timeout: config.navigationTimeoutMs }),
  ]);
  await waitForPageSettled(page, config);
  await throwIfTransientTcInvPageFailure(page, `apply Invoice filter ${invoiceNumber}`);
}

async function openInvoiceDetail(page, invoiceNumber, config, log, runId) {
  let searchMissRetryCount = 0;
  let pageResolverRetryCount = 0;
  let clickedInvoiceText = "";
  let lastReadiness = null;

  while (true) {
    try {
      clickedInvoiceText = await openInvoiceDetailOnce(page, invoiceNumber, config);
    } catch (error) {
      if (!isInvoiceSearchMissError(error)) throw error;

      if (searchMissRetryCount >= TC_INV_INVOICE_SEARCH_CONFIRM_RETRIES) {
        throw createConfirmedInvoiceSearchMissError(
          invoiceNumber,
          searchMissRetryCount + 1,
          error,
        );
      }

      searchMissRetryCount += 1;
      if (typeof log === "function") {
        log("XO TC INV invoice search returned no result; confirming with a fresh query.", {
          runId,
          invoiceNumber,
          searchMissRetryCount,
          maxSearchMissRetries: TC_INV_INVOICE_SEARCH_CONFIRM_RETRIES,
          url: safeTcInvPageUrl(page),
        });
      }
      await page.waitForTimeout(TC_INV_DETAIL_RETRY_DELAY_MS).catch(() => {});
      await openInvoicesPage(page, config, log, runId);
      await applyInvoiceFilter(page, invoiceNumber, config);
      continue;
    }

    lastReadiness = await waitForInvoiceDetailReady(page, config);
    if (lastReadiness.ready) {
      if (pageResolverRetryCount > 0 && typeof log === "function") {
        log("XO TC INV Invoice detail recovered after PageResolver retry.", {
          runId,
          invoiceNumber,
          retryCount: pageResolverRetryCount,
          readiness: lastReadiness.readiness,
          url: lastReadiness.url,
        });
      }
      return clickedInvoiceText;
    }

    const retriesExhausted = pageResolverRetryCount >= TC_INV_DETAIL_PAGE_RESOLVER_MAX_RETRIES;
    if (typeof log === "function") {
      log("XO TC INV Invoice detail is not ready after opening the PageResolver link.", {
        runId,
        invoiceNumber,
        retryCount: pageResolverRetryCount,
        retriesExhausted,
        pageResolver: lastReadiness.pageResolver,
        title: lastReadiness.title,
        url: lastReadiness.url,
      });
    }

    if (!lastReadiness.pageResolver || retriesExhausted) break;

    pageResolverRetryCount += 1;
    await page.waitForTimeout(TC_INV_DETAIL_RETRY_DELAY_MS).catch(() => {});
    await openInvoicesPage(page, config, log, runId);
    await applyInvoiceFilter(page, invoiceNumber, config);
  }

  const attempts = pageResolverRetryCount + 1;
  if (lastReadiness?.pageResolver) {
    throw new Error(
      `Invoice# ${invoiceNumber} remained on PageResolver after ${attempts} attempts `
      + `(${pageResolverRetryCount} retries); CommercialInvoice/Build/Preview did not become ready.`,
    );
  }

  throw new Error(
    `Invoice# ${invoiceNumber} did not reach CommercialInvoice or a visible Build/Preview page. `
    + `Current URL: ${lastReadiness?.url || "unknown"}`,
  );
}

async function openInvoiceDetailOnce(page, invoiceNumber, config) {
  const resultLinks = page.locator(INVOICE_RESULT_LINK_SELECTOR);
  const exactLink = resultLinks.filter({ hasText: invoiceNumber }).first();
  let targetLink = exactLink;
  const resultState = await waitForInvoiceSearchResult(page, exactLink, resultLinks, config);
  let matchedExactInvoice = resultState === "exact";

  if (resultState === "none") {
    throw createInvoiceSearchMissError(invoiceNumber);
  }

  if (resultState === "timeout") {
    throw new Error(`Apply 后等待 Invoice# ${invoiceNumber} 查询结果超时，已记录并继续下一张。`);
  }

  if (!matchedExactInvoice) {
    targetLink = resultLinks.first();
    if (!await isLocatorVisible(targetLink, 800)) {
      throw new Error(`Apply 后未找到 Invoice# ${invoiceNumber} 的结果链接，已记录并继续下一张。`);
    }
  }

  const linkText = normalizeVisibleText(await targetLink.innerText().catch(() => ""));
  if (!matchedExactInvoice && linkText && linkText !== invoiceNumber) {
    throw new Error(`Apply 后没有找到精确匹配的 Invoice# ${invoiceNumber}，页面第一条结果为 ${linkText}。请确认 Excel 发票号是否正确。`);
  }

  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
    targetLink.click({ timeout: config.navigationTimeoutMs }),
  ]);
  await waitForPageSettled(page, config);
  await throwIfTransientTcInvPageFailure(page, `open Invoice detail ${invoiceNumber}`);
  return linkText || invoiceNumber;
}

function createInvoiceSearchMissError(invoiceNumber) {
  const error = new Error(
    `Apply 后未找到 Invoice# ${invoiceNumber}。页面提示没有符合筛选条件的发票。`,
  );
  error.code = TC_INV_INVOICE_SEARCH_MISS_CODE;
  return error;
}

function createConfirmedInvoiceSearchMissError(invoiceNumber, queryCount, cause) {
  const error = new Error(
    `Apply 后连续 ${queryCount} 次未找到 Invoice# ${invoiceNumber}。`
    + "已重新打开 Invoices 页面并重复查询，确认页面仍提示没有符合筛选条件的发票，已记录并继续下一张。",
  );
  error.code = TC_INV_INVOICE_SEARCH_MISS_CODE;
  error.cause = cause;
  error.tcInvInvoiceSearchConfirmed = true;
  return error;
}

function isInvoiceSearchMissError(error) {
  return error?.code === TC_INV_INVOICE_SEARCH_MISS_CODE;
}

async function waitForInvoiceSearchResult(page, exactLink, resultLinks, config) {
  const timeout = Math.min(config.navigationTimeoutMs, INVOICE_RESULT_WAIT_MS);
  const noResults = page.getByText(NO_INVOICE_RESULTS_PATTERN).first();
  const exactPromise = exactLink.waitFor({ state: "visible", timeout }).then(() => "exact").catch(() => "");
  const anyPromise = resultLinks.first().waitFor({ state: "visible", timeout }).then(() => "any").catch(() => "");
  const nonePromise = noResults.waitFor({ state: "visible", timeout }).then(() => "none").catch(() => "");
  const firstResult = await Promise.race([exactPromise, anyPromise, nonePromise]);
  if (firstResult) {
    return firstResult;
  }

  if (await isLocatorVisible(noResults, 300)) return "none";
  if (await isLocatorVisible(exactLink, 300)) return "exact";
  if (await isLocatorVisible(resultLinks.first(), 300)) return "any";
  return "timeout";
}

async function isInvoicePreviewPage(page) {
  const title = await page.title().catch(() => "");
  if (/Invoice\s*-\s*Preview/i.test(title)) {
    return true;
  }

  const heading = page.locator("text=/Invoice\\s*-\\s*Preview/i").first();
  if (await isLocatorVisible(heading, 1000)) {
    return true;
  }

  const reopenButton = page.locator("button, a").filter({ hasText: /^Reopen$/i }).first();
  if (await isLocatorVisible(reopenButton, 1000)) {
    return true;
  }

  return isPreviewValidateButtonVisible(page, { navigationTimeoutMs: 1000 });
}

async function isPreviewValidateButtonVisible(page, config) {
  const timeout = Math.min(Number(config?.navigationTimeoutMs || 1000), 1500);
  const candidates = [
    page.locator(PREVIEW_VALIDATE_BUTTON_SELECTOR).first(),
    page.getByRole("button", { name: /^Validate$/i }).first(),
    page.locator("button, input, a").filter({ hasText: /^Validate$/i }).first(),
  ];
  for (const candidate of candidates) {
    if (await isLocatorVisible(candidate, timeout)) {
      return true;
    }
  }
  return false;
}

async function buildAlreadyOpenPreviewResult(page, invoiceNumber) {
  return {
    opened: true,
    alreadyOpen: true,
    invoiceNumber,
    title: await page.title().catch(() => ""),
    url: page.url(),
  };
}

async function fillOptionalCargoHandoverFcrDate(page, poddDate, config, log, runId) {
  const resultBase = {
    attempted: false,
    filled: false,
    requestedDate: poddDate || "",
    skippedReason: "",
  };

  if (!poddDate) {
    return {
      ...resultBase,
      skippedReason: "Excel PODD is empty or could not be parsed.",
    };
  }

  const targetDate = parseIsoDateParts(poddDate);
  if (!targetDate) {
    return {
      ...resultBase,
      skippedReason: `PODD date is not a valid YYYY-MM-DD value: ${poddDate}`,
    };
  }

  try {
    if (!await hasCargoHandoverFcrDateLabel(page)) {
      return {
        ...resultBase,
        skippedReason: "Cargo handover/FCR date field is not present on this invoice page.",
      };
    }

    const monthSelect = page.locator(`#${CARGO_HANDOVER_DATE_PREFIX}_month`).first();
    const daySelect = page.locator(`#${CARGO_HANDOVER_DATE_PREFIX}_day`).first();
    const yearSelect = page.locator(`#${CARGO_HANDOVER_DATE_PREFIX}_year`).first();
    const trigger = page.locator(CARGO_HANDOVER_DATE_TRIGGER_SELECTOR).first();
    const controlsVisible = await isLocatorVisible(monthSelect, 1000) &&
      await isLocatorVisible(daySelect, 1000) &&
      await isLocatorVisible(yearSelect, 1000);
    const triggerVisible = await isLocatorVisible(trigger, 1000);

    if (!controlsVisible && !triggerVisible) {
      return {
        ...resultBase,
        skippedReason: "Cargo handover/FCR date label exists, but the date controls were not found.",
      };
    }

    let selectionMethod = "";
    let calendarWarning = "";
    if (triggerVisible) {
      try {
        await trigger.click({ timeout: Math.min(config.navigationTimeoutMs, 5000) });
        const calendarSelected = await selectCargoHandoverDateFromCalendar(page, targetDate, config);
        if (calendarSelected) {
          selectionMethod = "calendar";
        }
      } catch (error) {
        calendarWarning = error instanceof Error ? error.message : String(error || "");
      }
    }

    if (!selectionMethod) {
      await setCargoHandoverDateByDropdowns(page, targetDate);
      selectionMethod = "dropdown";
    }

    const currentValue = await readCargoHandoverDateValue(page);
    const filled = isCargoHandoverDateSelected(currentValue, targetDate, poddDate);
    const result = {
      ...resultBase,
      attempted: true,
      filled,
      selectionMethod,
      currentValue,
      calendarWarning,
      skippedReason: filled ? "" : "Cargo handover/FCR date controls were found, but the selected value did not match PODD.",
    };

    log("TC INV optional Cargo handover/FCR date step finished.", {
      runId,
      ...result,
    });
    return result;
  } catch (error) {
    const result = {
      ...resultBase,
      attempted: true,
      filled: false,
      skippedReason: error instanceof Error ? error.message : String(error || ""),
    };
    log("TC INV optional Cargo handover/FCR date step skipped after error.", {
      runId,
      ...result,
    });
    return result;
  }
}

async function openBuildStepAndApplyAdjustments(page, invoiceAdjustments, config, log, runId) {
  if (isNoChargeInvoiceAdjustment(invoiceAdjustments)) {
    return createSkippedBuildAdjustmentResult("no-charge-skip-build", invoiceAdjustments);
  }

  const buildStep = page.locator(BUILD_STEP_SELECTOR).filter({ hasText: /^[\s\u00a0]*Build[\s\u00a0]*$/i }).first();
  if (!await isLocatorVisible(buildStep, Math.min(config.navigationTimeoutMs, 8000))) {
    throw new Error("Build step is not visible on the invoice detail page.");
  }

  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
    buildStep.click({ timeout: config.navigationTimeoutMs }),
  ]);
  await waitForPageSettled(page, config);
  await throwIfTransientTcInvPageFailure(page, "open Invoice Build");

  const result = {
    opened: true,
    chargeSelected: false,
    noCharge: isNoChargeInvoiceAdjustment(invoiceAdjustments),
    selectedLabel: "",
    selectedValue: "",
    zeqs: null,
    zadd: null,
    zdoc: null,
    adjustments: invoiceAdjustments || null,
  };

  if (!invoiceAdjustments) {
    throw new Error("Excel did not provide adjustment values for the current Invoice#.");
  }

  const recordSelectedAdjustment = (adjustment) => {
    if (!adjustment || result.chargeSelected) return;
    result.chargeSelected = adjustment.chargeSelected;
    result.selectedLabel = adjustment.selectedLabel;
    result.selectedValue = adjustment.selectedValue;
  };
  const usedAdjustmentRowIndexes = new Set();

  try {
    if (invoiceAdjustments.hasZaddPlusOtherCostAmount) {
      result.zadd = await applySharedTcInvAdjustmentRow(page, {
        amountInputValue: invoiceAdjustments.zaddPlusOtherCostInputValue,
        reasonCode: "ZADD",
        rowIndex: ZADD_ADJUSTMENT_ROW_INDEX,
        usedRowIndexes: usedAdjustmentRowIndexes,
      }, config);
      recordSelectedAdjustment(result.zadd);
    }

    if (invoiceAdjustments.hasZdocAmount) {
      result.zdoc = await applySharedTcInvAdjustmentRow(page, {
        amountInputValue: invoiceAdjustments.zdocInputValue,
        reasonCode: "ZDOC",
        rowIndex: ZDOC_ADJUSTMENT_ROW_INDEX,
        usedRowIndexes: usedAdjustmentRowIndexes,
      }, config);
      recordSelectedAdjustment(result.zdoc);
    }

    if (invoiceAdjustments.hasZeqsAmount) {
      result.zeqs = await applySharedTcInvAdjustmentRow(page, {
        amountInputValue: invoiceAdjustments.zeqsInputValue,
        reasonCode: "ZEQS",
        rowIndex: ZEQS_ADJUSTMENT_ROW_INDEX,
        usedRowIndexes: usedAdjustmentRowIndexes,
      }, config);
      recordSelectedAdjustment(result.zeqs);
    }

    // 每种费用都必须同时满足 Charge/Fee、Reason 和金额回读后才允许进入 Preview。
    assertRequestedTcInvAdjustmentsApplied(invoiceAdjustments, result);
  } catch (error) {
    const partialAdjustment = error && typeof error === "object"
      ? error.tcInvAdjustmentRowResult
      : null;
    const partialReasonKey = String(partialAdjustment?.reasonCode || "").trim().toLowerCase();
    if (partialAdjustment && ["zadd", "zdoc", "zeqs"].includes(partialReasonKey)) {
      result[partialReasonKey] = partialAdjustment;
      recordSelectedAdjustment(partialAdjustment);
    }
    if (error && typeof error === "object") {
      error.tcInvBuildAdjustmentResult = result;
    }
    throw error;
  }

  log("TC INV Build step adjustment rows applied.", {
    runId,
    ...result,
  });
  return result;
}

function createSkippedBuildAdjustmentResult(skippedReason, invoiceAdjustments = null) {
  return {
    adjustments: invoiceAdjustments,
    opened: false,
    chargeSelected: false,
    noCharge: isNoChargeInvoiceAdjustment(invoiceAdjustments),
    selectedLabel: "",
    selectedValue: "",
    zeqs: null,
    zadd: null,
    zdoc: null,
    skippedReason,
  };
}

function isNoChargeInvoiceAdjustment(invoiceAdjustments) {
  return Boolean(invoiceAdjustments?.noCharge || invoiceAdjustments?.skipBuild)
    && !invoiceAdjustments?.hasZaddPlusOtherCostAmount
    && !invoiceAdjustments?.hasZdocAmount
    && !invoiceAdjustments?.hasZeqsAmount
    && !String(
      invoiceAdjustments?.zaddPlusOtherCostInputValue
      || invoiceAdjustments?.zdocInputValue
      || invoiceAdjustments?.zeqsInputValue
      || invoiceAdjustments?.upchargeInputValue
      || "",
    ).trim();
}

async function openPreviewStep(page, config, log, runId, invoiceNumber) {
  const previewLink = await resolvePreviewStepLocator(page, config);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
    previewLink.click({ timeout: Math.min(config.navigationTimeoutMs, 8000) }),
  ]);
  await waitForPageSettled(page, config);
  await throwIfTransientTcInvPageFailure(page, `validate Invoice ${invoiceNumber}`);

  const result = {
    opened: true,
    invoiceNumber,
    title: await page.title().catch(() => ""),
    url: page.url(),
  };
  log("TC INV Preview step opened.", {
    runId,
    ...result,
  });
  return result;
}

async function clickPreviewValidateButton(page, config, log, runId, invoiceNumber, options = {}) {
  const validateAction = await resolvePreviewValidateButton(page, config);
  const validateButton = validateAction.locator;
  const validateElement = await describeTcInvActionLocator(validateButton);
  const shouldDownloadPreviewPdf = Boolean(options?.downloadPreviewPdf);
  const previewPdfDownloadDirectory = String(options?.previewPdfDownloadDirectory || "").trim();
  const downloadEventWaitMs = Math.min(config.navigationTimeoutMs, 8000);
  const popupWaitMs = Math.min(config.navigationTimeoutMs, 5000);
  const downloadPromise = shouldDownloadPreviewPdf
    ? page.waitForEvent("download", { timeout: downloadEventWaitMs }).catch(() => null)
    : Promise.resolve(null);
  const popupPromise = shouldDownloadPreviewPdf
    ? page.context().waitForEvent("page", { timeout: popupWaitMs }).catch(() => null)
    : Promise.resolve(null);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: Math.min(config.navigationTimeoutMs, 8000) }).catch(() => null),
    validateButton.click({ timeout: Math.min(config.navigationTimeoutMs, 8000) }),
  ]);
  await waitForPageSettled(page, config);

  const directDownload = await downloadPromise;
  const popupPage = await popupPromise;
  if (popupPage && popupPage !== page && !popupPage.isClosed?.()) {
    await popupPage.waitForLoadState("domcontentloaded", { timeout: Math.min(config.navigationTimeoutMs, 8000) }).catch(() => {});
    await waitForPageSettled(popupPage, config).catch(() => {});
  }

  const result = {
    clicked: true,
    invoiceNumber,
    title: await page.title().catch(() => ""),
    url: page.url(),
    validateAction: {
      source: validateAction.source,
      ...validateElement,
    },
  };

  try {
    if (shouldDownloadPreviewPdf) {
      result.previewPdfDownloadResult = await downloadTcInvPreviewPdfAfterValidate({
        page,
        popupPage,
        config,
        directDownload,
        downloadDirectory: previewPdfDownloadDirectory,
        invoiceNumber,
        log,
        runId,
      });
    }

    // Approve 只用于结果 Excel；必须在原 PDF 下载完成后读取，且不参与流程成败判断。
    result.approveResult = await waitForPreviewApproveAction(page);

    log("TC INV Preview Validate clicked.", {
      runId,
      ...result,
    });
    return result;
  } catch (error) {
    result.approveResult = await readPreviewApproveAction(page);
    if (error && typeof error === "object") {
      error.tcInvValidateResult = result;
    }
    throw error;
  } finally {
    await closeOwnedPage(popupPage, page);
  }
}

// 单次只读页面元素；任何读取异常都按“未出现”返回，避免影响既有自动化链路。
export async function readPreviewApproveAction(page) {
  try {
    const candidates = [
      {
        source: "approve-input",
        locator: page.locator(PREVIEW_APPROVE_BUTTON_SELECTOR).first(),
      },
      {
        source: "approve-role-button",
        locator: page.getByRole("button", { name: /^Approve$/i }).first(),
      },
      {
        source: "approve-role-link",
        locator: page.getByRole("link", { name: /^Approve$/i }).first(),
      },
    ];

    for (const candidate of candidates) {
      if (!await candidate.locator.isVisible().catch(() => false)) {
        continue;
      }
      const element = await describeTcInvActionLocator(candidate.locator);
      return {
        becameApprove: true,
        visible: true,
        source: candidate.source,
        ...element,
      };
    }

    return {
      becameApprove: false,
      visible: false,
      source: "approve-action-not-visible",
    };
  } catch {
    return {
      becameApprove: false,
      visible: false,
      source: "approve-action-read-failed",
    };
  }
}

export async function waitForPreviewApproveAction(page, options = {}) {
  const timeoutMs = Math.max(
    0,
    Number(options?.timeoutMs ?? PREVIEW_APPROVE_WAIT_MS) || 0,
  );
  const pollIntervalMs = Math.max(
    20,
    Number(options?.pollIntervalMs ?? PREVIEW_APPROVE_POLL_INTERVAL_MS) || PREVIEW_APPROVE_POLL_INTERVAL_MS,
  );
  const deadline = Date.now() + timeoutMs;
  let result = await readPreviewApproveAction(page);

  while (
    !result.visible
    && result.source !== "approve-action-read-failed"
    && Date.now() < deadline
  ) {
    const remainingMs = deadline - Date.now();
    await page.waitForTimeout(Math.min(pollIntervalMs, remainingMs)).catch(() => {});
    result = await readPreviewApproveAction(page);
  }

  return result;
}

async function downloadTcInvPreviewPdfAfterValidate(options) {
  const {
    page,
    popupPage,
    config,
    directDownload,
    downloadDirectory,
    invoiceNumber,
    log,
    runId,
  } = options;
  const normalizedDirectory = String(downloadDirectory || "").trim();
  if (!normalizedDirectory) {
    throw new Error(`Invoice ${invoiceNumber}: TC INV Preview PDF 保存目录为空。`);
  }

  await mkdir(normalizedDirectory, { recursive: true });

  if (directDownload) {
    const target = await prepareTcInvPlaywrightDownloadTarget(directDownload, normalizedDirectory, invoiceNumber);
    return saveTcInvPlaywrightDownload(directDownload, {
      downloadSource: "validate-download-event",
      ...target,
      invoiceNumber,
      log,
      runId,
    });
  }

  const candidatePages = uniqueOpenPages([popupPage, page]);
  for (const candidatePage of candidatePages) {
    const pdfInfo = await waitForTcInvPreviewPdfInfo(candidatePage, config, invoiceNumber);
    if (!pdfInfo?.pdfUrl) {
      continue;
    }

    const invoiceNumberSources = [
      ...(Array.isArray(pdfInfo.invoiceNumberCandidates) ? pdfInfo.invoiceNumberCandidates : []),
      pdfInfo.context,
      pdfInfo.pdfUrl,
      candidatePage.url(),
    ];
    const invoiceResolution = resolveTcInvPdfInvoiceNumber({
      fallbackInvoiceNumber: invoiceNumber,
      sources: invoiceNumberSources,
    });
    const fileName = await nextAvailableTcInvPdfFileName(
      normalizedDirectory,
      buildTcInvPreviewPdfFileName(invoiceResolution.invoiceNumber || invoiceNumber),
    );
    const filePath = path.join(normalizedDirectory, fileName);
    return fetchAndSaveTcInvPreviewPdf({
      context: candidatePage.context(),
      downloadSource: pdfInfo.source || "preview-pdf-url",
      fileName,
      filePath,
      invoiceNumber,
      invoiceNumberSources,
      log,
      pdfUrl: pdfInfo.pdfUrl,
      referer: candidatePage.url(),
      resolvedInvoiceNumber: invoiceResolution.invoiceNumber || invoiceNumber,
      runId,
    });
  }

  for (const candidatePage of candidatePages) {
    const clickedDownload = await triggerTcInvPreviewPdfDownloadClick(candidatePage, config);
    if (!clickedDownload) {
      continue;
    }

    const target = await prepareTcInvPlaywrightDownloadTarget(clickedDownload, normalizedDirectory, invoiceNumber);
    return saveTcInvPlaywrightDownload(clickedDownload, {
      downloadSource: "preview-download-control",
      ...target,
      invoiceNumber,
      log,
      runId,
    });
  }

  throw new Error(`Invoice ${invoiceNumber}: Validate 后没有找到可下载的 TC INV PDF。请确认 Preview 页面是否生成了商业发票 PDF。`);
}

async function prepareTcInvPlaywrightDownloadTarget(download, downloadDirectory, invoiceNumber) {
  const suggestedFileName = await readTcInvSuggestedFileName(download);
  const pdfUrl = typeof download.url === "function" ? String(download.url() || "") : "";
  const invoiceResolution = resolveTcInvPdfInvoiceNumber({
    fallbackInvoiceNumber: invoiceNumber,
    sources: [suggestedFileName, pdfUrl],
  });
  const resolvedInvoiceNumber = invoiceResolution.invoiceNumber || invoiceNumber;
  const fileName = await nextAvailableTcInvPdfFileName(
    downloadDirectory,
    buildTcInvPreviewPdfFileName(resolvedInvoiceNumber),
  );
  return {
    fileName,
    filePath: path.join(downloadDirectory, fileName),
    invoiceNumberCorrected: invoiceResolution.corrected,
    pdfUrl,
    resolvedInvoiceNumber,
    suggestedFileName,
  };
}

async function readTcInvSuggestedFileName(download) {
  try {
    return String(await download?.suggestedFilename?.() || "");
  } catch {
    return "";
  }
}

function uniqueOpenPages(pages) {
  const seen = new Set();
  const result = [];
  for (const page of pages) {
    if (!page || page.isClosed?.()) {
      continue;
    }
    if (seen.has(page)) {
      continue;
    }
    seen.add(page);
    result.push(page);
  }
  return result;
}

async function saveTcInvPlaywrightDownload(download, options) {
  const {
    downloadSource,
    fileName,
    filePath,
    invoiceNumber,
    invoiceNumberCorrected = false,
    log,
    pdfUrl = "",
    resolvedInvoiceNumber = invoiceNumber,
    runId,
    suggestedFileName: preparedSuggestedFileName = "",
  } = options;
  const suggestedFileName = preparedSuggestedFileName || await readTcInvSuggestedFileName(download);
  const failure = await download.failure().catch(() => null);
  if (failure) {
    throw new Error(`Invoice ${invoiceNumber}: TC INV PDF 下载失败：${failure}`);
  }

  await download.saveAs(filePath);
  const buffer = await readFile(filePath);
  if (!isPdfBuffer(buffer)) {
    await unlink(filePath).catch(() => {});
    throw new Error(`Invoice ${invoiceNumber}: Validate 下载返回内容不是有效 PDF。`);
  }

  const result = {
    enabled: true,
    ok: true,
    invoiceNumber,
    invoiceNumberCorrected,
    resolvedInvoiceNumber,
    fileName,
    filePath,
    suggestedFileName,
    pdfUrl: pdfUrl || (typeof download.url === "function" ? download.url() : ""),
    downloadSource,
    size: buffer.length,
    savedAt: new Date().toISOString(),
  };
  log("Downloaded TC INV Preview PDF.", {
    runId,
    ...result,
  });
  return result;
}

async function waitForTcInvPreviewPdfInfo(page, config, invoiceNumber) {
  const timeoutMs = Math.min(config.navigationTimeoutMs, TC_INV_PREVIEW_PDF_WAIT_MS);
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const info = await findTcInvPreviewPdfInfo(page, invoiceNumber);
    if (info?.pdfUrl) {
      return info;
    }
    await page.waitForTimeout(250).catch(() => {});
  }

  return null;
}

async function findTcInvPreviewPdfInfo(page, invoiceNumber) {
  return page.evaluate((invoiceValue) => {
    const invoiceNumberText = String(invoiceValue || "").trim().toLowerCase();
    const decode = (value) => {
      const text = String(value || "")
        .replace(/\\u0026/g, "&")
        .replace(/\\\//g, "/")
        .replace(/&amp;/g, "&")
        .trim();
      if (!text) return "";
      const textarea = document.createElement("textarea");
      textarea.innerHTML = text;
      return textarea.value.trim();
    };
    const toAbsoluteUrl = (value) => {
      const cleaned = decode(value).replace(/^["']|["']$/g, "");
      if (!cleaned || cleaned.startsWith("javascript:") || cleaned.startsWith("#")) {
        return "";
      }
      try {
        return new URL(cleaned, window.location.href).toString();
      } catch {
        return "";
      }
    };
    const scorePdfUrl = (url, context = "") => {
      const lowerUrl = String(url || "").toLowerCase();
      const lowerContext = String(context || "").toLowerCase();
      if (!lowerUrl) return 0;

      let score = 0;
      if (lowerUrl.includes("/dyncon/") && lowerUrl.includes("rendertype=pdf") && lowerUrl.includes("type=commercialinvoice")) score += 120;
      if (lowerUrl.includes("topicname=adidas_financial_invoice_pdf")) score += 80;
      if (lowerUrl.includes("commercialinvoice") && lowerUrl.includes("pdf")) score += 70;
      if (/\.pdf(?:[?#]|$)/i.test(url)) score += 50;
      if (lowerUrl.includes("pdf")) score += 25;
      if (invoiceNumberText && (lowerUrl.includes(invoiceNumberText) || lowerContext.includes(invoiceNumberText))) score += 15;
      if (lowerUrl.includes("validate")) score -= 40;
      return score;
    };
    const candidates = [];
    const addCandidate = (rawUrl, source, context = "") => {
      const url = toAbsoluteUrl(rawUrl);
      const score = scorePdfUrl(url, context);
      if (score <= 0) return;
      candidates.push({ pdfUrl: url, source, context: String(context || "").slice(0, 180), score });
    };

    addCandidate(window.location.href, "current-page", document.title || "");

    const selector = [
      "iframe",
      "embed",
      "object",
      "a",
      "form",
      "link",
      "script",
      "input",
      "button",
    ].join(",");
    const attrs = ["src", "href", "data", "data-url", "data-href", "action", "value", "onclick"];
    for (const element of Array.from(document.querySelectorAll(selector))) {
      const context = `${element.textContent || ""} ${element.getAttribute("title") || ""} ${element.getAttribute("aria-label") || ""}`;
      for (const attr of attrs) {
        const value = element.getAttribute(attr) || "";
        if (value) addCandidate(value, `${element.tagName.toLowerCase()}-${attr}`, context);
      }
    }

    const html = document.documentElement?.innerHTML || "";
    const patterns = [
      /(?:href|src|data-url|data-href|action)\s*=\s*["']([^"']+)["']/gi,
      /["']([^"']*(?:\/dyncon\/\?|CommercialInvoice|commercialinvoice|renderType=pdf|rendertype=pdf)[^"']*)["']/gi,
      /(\/dyncon\/\?[^"'<>\\\s]+)/gi,
    ];
    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(html)) !== null) {
        const rawUrl = match[1] || match[0] || "";
        const start = Math.max(0, match.index - 500);
        const end = Math.min(html.length, match.index + rawUrl.length + 500);
        addCandidate(rawUrl, "html-url", html.slice(start, end));
      }
    }

    candidates.sort((left, right) => right.score - left.score);
    const seen = new Set();
    const bestCandidate = candidates.find((candidate) => {
      if (seen.has(candidate.pdfUrl)) return false;
      seen.add(candidate.pdfUrl);
      return true;
    }) || null;
    if (!bestCandidate) return null;

    const invoiceCandidateText = [
      document.title || "",
      document.body?.innerText?.slice(0, 200000) || "",
      window.location.href,
      bestCandidate.context,
      bestCandidate.pdfUrl,
    ]
      .join("\n")
      .normalize("NFKC")
      .replace(/[‐‑‒–—−_]+/g, "-");
    const invoiceNumberCandidates = [...new Set(
      invoiceCandidateText.match(/\b\d{1,4}(?:-\d{1,8}){3,5}\b/g) || [],
    )].slice(0, 30);
    return {
      ...bestCandidate,
      invoiceNumberCandidates,
    };
  }, invoiceNumber).catch(() => null);
}

async function triggerTcInvPreviewPdfDownloadClick(page, config) {
  const candidates = [
    page.getByRole("link", { name: /download|pdf|print|view/i }).first(),
    page.getByRole("button", { name: /download|pdf|print|view/i }).first(),
    page.locator('input[type="button"][value*="PDF" i], input[type="button"][value*="Download" i], input[type="button"][value*="Print" i]').first(),
    page.locator('a[href*="renderType=pdf" i], a[href*="type=CommercialInvoice" i], a[href*=".pdf" i], a[href*="/dyncon/" i]').first(),
  ];

  for (const candidate of candidates) {
    if (!await isLocatorVisible(candidate, Math.min(config.navigationTimeoutMs, 1500))) {
      continue;
    }

    const downloadPromise = page.waitForEvent("download", {
      timeout: Math.min(config.navigationTimeoutMs, TC_INV_PREVIEW_PDF_WAIT_MS),
    }).catch(() => null);
    await candidate.click({ timeout: Math.min(config.navigationTimeoutMs, 5000) }).catch(async () => {
      await candidate.evaluate((element) => element.click()).catch(() => {});
    });
    const download = await downloadPromise;
    if (download) {
      return download;
    }
    await waitForPageSettled(page, config).catch(() => {});
  }

  return null;
}

async function fetchAndSaveTcInvPreviewPdf(options) {
  const {
    context,
    downloadSource,
    fileName,
    filePath,
    invoiceNumber,
    invoiceNumberSources = [],
    log,
    pdfUrl,
    referer = "",
    resolvedInvoiceNumber = invoiceNumber,
    runId,
  } = options;
  const response = await context.request.get(pdfUrl, {
    headers: {
      Accept: "application/pdf,application/octet-stream,*/*",
      ...(referer ? { Referer: referer } : {}),
    },
    timeout: TC_INV_PREVIEW_PDF_WAIT_MS,
  });
  const buffer = await response.body();
  const contentDisposition = readTcInvResponseHeader(response, "content-disposition");
  if (!response.ok() || !isPdfBuffer(buffer)) {
    const preview = Buffer.from(buffer || []).toString("utf8", 0, Math.min(Buffer.from(buffer || []).length, 180));
    throw new Error(`Invoice ${invoiceNumber}: TC INV PDF 下载失败：HTTP ${response.status()}，返回内容不是有效 PDF。${preview}`);
  }

  const invoiceResolution = resolveTcInvPdfInvoiceNumber({
    fallbackInvoiceNumber: invoiceNumber,
    sources: [contentDisposition, ...invoiceNumberSources, pdfUrl, referer],
  });
  const finalInvoiceNumber = invoiceResolution.invoiceNumber || resolvedInvoiceNumber || invoiceNumber;
  let finalFileName = fileName;
  let finalFilePath = filePath;
  if (finalInvoiceNumber !== resolvedInvoiceNumber) {
    finalFileName = await nextAvailableTcInvPdfFileName(
      path.dirname(filePath),
      buildTcInvPreviewPdfFileName(finalInvoiceNumber),
    );
    finalFilePath = path.join(path.dirname(filePath), finalFileName);
  }
  await writeFile(finalFilePath, buffer);
  const result = {
    enabled: true,
    ok: true,
    invoiceNumber,
    invoiceNumberCorrected: finalInvoiceNumber !== invoiceNumber,
    resolvedInvoiceNumber: finalInvoiceNumber,
    fileName: finalFileName,
    filePath: finalFilePath,
    pdfUrl,
    downloadSource,
    size: buffer.length,
    savedAt: new Date().toISOString(),
  };
  log("Downloaded TC INV Preview PDF.", {
    runId,
    ...result,
  });
  return result;
}

function readTcInvResponseHeader(response, headerName) {
  try {
    const headers = typeof response?.headers === "function" ? response.headers() : {};
    const target = String(headerName || "").toLowerCase();
    const entry = Object.entries(headers || {}).find(([name]) => String(name).toLowerCase() === target);
    return String(entry?.[1] || "");
  } catch {
    return "";
  }
}

function buildTcInvPreviewPdfFileName(invoiceNumber) {
  const invoicePart = sanitizeTcInvFileNameSegment(invoiceNumber, "invoice");
  return sanitizeTcInvFileName(`TC INV ${invoicePart}.pdf`, "TC INV.pdf");
}

function sanitizeTcInvFileNameSegment(value, fallback = "file") {
  return String(value || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[ .]+$/g, "")
    .trim()
    .slice(0, 130) || fallback;
}

function sanitizeTcInvFileName(value, fallback = "TC INV.pdf") {
  return String(value || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[ .]+$/g, "")
    .trim()
    .slice(0, 170) || fallback;
}

async function nextAvailableTcInvPdfFileName(directory, fileName) {
  const parsed = path.parse(fileName || "TC INV.pdf");
  const baseName = parsed.name || "TC INV";
  const extension = parsed.ext || ".pdf";
  for (let index = 0; index < 1000; index += 1) {
    const suffix = index === 0 ? "" : `-${index}`;
    const candidate = `${baseName}${suffix}${extension}`;
    if (!await pathExists(path.join(directory, candidate))) {
      return candidate;
    }
  }
  throw new Error(`无法创建唯一的 TC INV PDF 文件名：${directory}`);
}

async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function isPdfBuffer(buffer) {
  return Buffer.from(buffer || []).subarray(0, 4).toString("utf8") === "%PDF";
}

async function resolvePreviewValidateButton(page, config) {
  const candidates = [
    {
      source: "validate-input",
      locator: page.locator(PREVIEW_VALIDATE_BUTTON_SELECTOR).first(),
    },
    {
      source: "validate-role-button",
      locator: page.getByRole("button", { name: /^Validate$/i }).first(),
    },
  ];

  for (const candidate of candidates) {
    if (await isLocatorVisible(candidate.locator, Math.min(config.navigationTimeoutMs, 5000))) {
      return candidate;
    }
  }

  throw new Error("Validate button was not found on the Preview page.");
}

async function describeTcInvActionLocator(locator) {
  return locator.evaluate((node) => ({
    tagName: String(node.tagName || "").toLowerCase(),
    id: String(node.id || ""),
    className: String(node.className || ""),
    name: String(node.getAttribute?.("name") || ""),
    type: String(node.getAttribute?.("type") || ""),
    value: String(node.getAttribute?.("value") || ""),
    text: String(node.textContent || "").replace(/\s+/g, " ").trim(),
    outerHTML: String(node.outerHTML || "").replace(/\s+/g, " ").slice(0, 240),
  })).catch(() => ({}));
}

async function resolvePreviewStepLocator(page, config) {
  const link = page.locator(PREVIEW_STEP_LINK_SELECTOR).filter({ hasText: /Preview/i }).first();
  if (await isLocatorVisible(link, Math.min(config.navigationTimeoutMs, 5000))) {
    return link;
  }

  const textFallback = page.locator("a").filter({ hasText: /^[\s\u00a0]*Preview[\s\u00a0]*$/i }).first();
  if (await isLocatorVisible(textFallback, Math.min(config.navigationTimeoutMs, 5000))) {
    return textFallback;
  }

  const spanFallback = page.locator(BUILD_STEP_SELECTOR).filter({ hasText: /^[\s\u00a0]*Preview[\s\u00a0]*$/i }).first();
  if (await isLocatorVisible(spanFallback, Math.min(config.navigationTimeoutMs, 5000))) {
    return spanFallback;
  }

  throw new Error("Preview step link was not found after applying adjustment rows.");
}

function createSkippedPreviewResult(skippedReason) {
  return {
    opened: false,
    invoiceNumber: "",
    title: "",
    url: "",
    skippedReason,
  };
}

function summarizeInvoiceResults(processedInvoiceResults, totalInvoiceCount) {
  const completedInvoiceResults = processedInvoiceResults.filter((item) => item?.ok !== false);
  const failedInvoiceResults = processedInvoiceResults.filter((item) => item?.ok === false);
  const completedInvoiceNumbers = completedInvoiceResults.map((item) => item.invoiceNumber).filter(Boolean);
  const failedInvoiceNumbers = failedInvoiceResults.map((item) => item.invoiceNumber).filter(Boolean);
  const retriedInvoiceResults = processedInvoiceResults.filter((item) => Number(item?.retryCount || 0) > 0);
  const retriedInvoiceNumbers = retriedInvoiceResults.map((item) => item.invoiceNumber).filter(Boolean);
  const recoveredAfterRetryResults = completedInvoiceResults.filter((item) => item?.recoveredAfterRetry);
  return {
    allInvoicesAttempted: processedInvoiceResults.length === totalInvoiceCount,
    attemptedInvoiceCount: processedInvoiceResults.length,
    completedInvoiceCount: completedInvoiceResults.length,
    completedInvoiceNumbers,
    completedInvoiceResults,
    failedInvoiceCount: failedInvoiceResults.length,
    failedInvoiceNumbers,
    failedInvoiceResults,
    hasInvoiceFailures: failedInvoiceResults.length > 0,
    processingAttemptCount: processedInvoiceResults.reduce(
      (total, item) => total + Math.max(1, Number(item?.attemptCount || 1)),
      0,
    ),
    retriedInvoiceCount: retriedInvoiceResults.length,
    retriedInvoiceNumbers,
    recoveredAfterRetryCount: recoveredAfterRetryResults.length,
    recoveredAfterRetryNumbers: recoveredAfterRetryResults.map((item) => item.invoiceNumber).filter(Boolean),
    totalInvoiceCount,
  };
}

function summarizeTcInvPreviewPdfDownloads(processedInvoiceResults, options = {}) {
  const results = processedInvoiceResults
    .map((item) => item?.previewResult?.validateResult?.previewPdfDownloadResult)
    .filter(Boolean);
  const downloadedResults = results.filter((item) => item?.ok);
  const failedResults = results.filter((item) => item?.ok === false);
  return {
    enabled: Boolean(options.downloadPreviewPdf),
    rootDirectory: String(options.previewPdfDownloadRootDirectory || ""),
    downloadDirectory: String(options.previewPdfDownloadDirectory || ""),
    results,
    downloadedCount: downloadedResults.length,
    failedCount: failedResults.length,
    savedPaths: downloadedResults.map((item) => String(item.filePath || "")).filter(Boolean),
    failedResults,
  };
}

function buildTcInvCompletionMessage(summary, previewPdfDownloadSummary = null) {
  const base = `TC INV 自动化已尝试 ${summary.attemptedInvoiceCount}/${summary.totalInvoiceCount} 张 Invoice，完成 ${summary.completedInvoiceCount} 张`;
  const retryText = summary.recoveredAfterRetryCount > 0
    ? `，其中 ${summary.recoveredAfterRetryCount} 张由临时错误重试恢复`
    : "";
  if (summary.failedInvoiceCount > 0) {
    const failedList = summary.failedInvoiceNumbers.join(", ");
    return `${base}${retryText}，记录失败 ${summary.failedInvoiceCount} 张${failedList ? `：${failedList}` : ""}。`;
  }
  if (previewPdfDownloadSummary?.enabled) {
    const directory = previewPdfDownloadSummary.downloadDirectory
      ? `，保存目录：${previewPdfDownloadSummary.downloadDirectory}`
      : "";
    return `${base}${retryText}，并已进入 Preview、点击 Validate，下载 TC INV PDF ${previewPdfDownloadSummary.downloadedCount} 份${directory}。`;
  }
  return `${base}${retryText}，并已进入 Preview、点击 Validate。`;
}

async function hasCargoHandoverFcrDateLabel(page) {
  const label = page.locator("font.inputfieldlabel").filter({ hasText: CARGO_HANDOVER_DATE_LABEL_PATTERN }).first();
  if (await isLocatorVisible(label, 1500)) {
    return true;
  }

  return page.evaluate((patternSource) => {
    const pattern = new RegExp(patternSource, "i");
    return pattern.test(document.body?.innerText || "");
  }, CARGO_HANDOVER_DATE_LABEL_PATTERN.source).catch(() => false);
}

async function selectCargoHandoverDateFromCalendar(page, targetDate, config) {
  const calendar = page.locator("table").filter({ has: page.locator("td.title") }).last();
  await calendar.waitFor({ state: "visible", timeout: Math.min(config.navigationTimeoutMs, 3000) });

  for (let attempt = 0; attempt < 240; attempt += 1) {
    const title = normalizeVisibleText(await calendar.locator("td.title").first().innerText().catch(() => ""));
    const visibleDate = parseCalendarTitle(title);
    if (!visibleDate) break;

    const monthDelta = (targetDate.year - visibleDate.year) * 12 + (targetDate.month - visibleDate.month);
    if (monthDelta === 0) {
      const dayCell = calendar.locator("tbody td.day:not(.wn)").filter({
        hasText: new RegExp(`^${targetDate.day}$`),
      }).first();
      await dayCell.click({ timeout: Math.min(config.navigationTimeoutMs, 5000) });
      await page.waitForTimeout(250).catch(() => {});
      return true;
    }

    const navButtonIndex = monthDelta > 0 ? 2 : 1;
    const navButton = calendar.locator("thead tr.headrow td.button.nav div").nth(navButtonIndex);
    await navButton.click({ timeout: Math.min(config.navigationTimeoutMs, 5000) });
    await page.waitForTimeout(120).catch(() => {});
  }

  return false;
}

async function setCargoHandoverDateByDropdowns(page, targetDate) {
  const updateResult = await page.evaluate(({ prefix, target }) => {
    const monthEl = document.getElementById(`${prefix}_month`);
    const dayEl = document.getElementById(`${prefix}_day`);
    const yearEl = document.getElementById(`${prefix}_year`);
    if (!monthEl || !dayEl || !yearEl) {
      return { ok: false, reason: "date dropdowns not found" };
    }

    const fireChange = (element) => {
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const pad = (value) => String(value).padStart(2, "0");

    monthEl.value = String(target.month);
    dayEl.value = String(target.day);
    yearEl.value = String(target.year);
    fireChange(monthEl);
    fireChange(dayEl);
    fireChange(yearEl);

    const fullString = document.getElementById(`${prefix}fullString`);
    if (fullString) {
      fullString.value = `${target.month}/${target.day}/${target.year}`;
      fireChange(fullString);
    }

    const hiddenValue = document.getElementById(prefix);
    if (hiddenValue) {
      hiddenValue.value = `${target.year}-${pad(target.month)}-${pad(target.day)}`;
      fireChange(hiddenValue);
    }

    return {
      ok: true,
      month: monthEl.value,
      day: dayEl.value,
      year: yearEl.value,
      hidden: hiddenValue?.value || "",
      fullString: fullString?.value || "",
    };
  }, {
    prefix: CARGO_HANDOVER_DATE_PREFIX,
    target: targetDate,
  });

  if (!updateResult?.ok) {
    throw new Error(updateResult?.reason || "Cargo handover/FCR date dropdown update failed.");
  }
}

async function readCargoHandoverDateValue(page) {
  return page.evaluate((prefix) => {
    const monthEl = document.getElementById(`${prefix}_month`);
    const dayEl = document.getElementById(`${prefix}_day`);
    const yearEl = document.getElementById(`${prefix}_year`);
    const hiddenValue = document.getElementById(prefix);
    const fullString = document.getElementById(`${prefix}fullString`);
    return {
      month: monthEl?.value || "",
      day: dayEl?.value || "",
      year: yearEl?.value || "",
      hidden: hiddenValue?.value || "",
      fullString: fullString?.value || "",
    };
  }, CARGO_HANDOVER_DATE_PREFIX).catch(() => ({
    month: "",
    day: "",
    year: "",
    hidden: "",
    fullString: "",
  }));
}

function isCargoHandoverDateSelected(currentValue, targetDate, isoDate) {
  if (!currentValue) return false;
  if (currentValue.hidden === isoDate) return true;
  return (
    Number(currentValue.month) === targetDate.month &&
    Number(currentValue.day) === targetDate.day &&
    Number(currentValue.year) === targetDate.year
  );
}

function createSkippedCargoHandoverDateResult(poddDate, skippedReason) {
  return {
    attempted: false,
    filled: false,
    requestedDate: poddDate || "",
    skippedReason,
  };
}

function parseIsoDateParts(value) {
  const match = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function parseCalendarTitle(value) {
  const match = String(value || "").trim().match(/^([A-Za-z]+),\s*(\d{4})$/);
  if (!match) return null;
  const month = parseCalendarMonthName(match[1]);
  const year = Number(match[2]);
  if (!month || !year) return null;
  return { month, year };
}

function parseCalendarMonthName(value) {
  const months = {
    january: 1,
    february: 2,
    march: 3,
    april: 4,
    may: 5,
    june: 6,
    july: 7,
    august: 8,
    september: 9,
    october: 10,
    november: 11,
    december: 12,
  };
  return months[String(value || "").trim().toLowerCase()] || 0;
}

async function isLocatorVisible(locator, timeoutMs) {
  try {
    await locator.waitFor({ state: "visible", timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

async function waitForPageSettled(page, config) {
  await page.waitForLoadState("domcontentloaded", { timeout: config.navigationTimeoutMs }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: Math.min(config.navigationTimeoutMs, PAGE_NETWORK_IDLE_WAIT_MS) }).catch(() => {});
  await page.waitForTimeout(Math.min(config.postLoginWaitMs || 0, PAGE_SETTLE_EXTRA_WAIT_MS)).catch(() => {});
}

async function captureTcInvScreenshot(page, artifactsDir, runId, label) {
  if (!page || page.isClosed()) {
    return "";
  }
  const filePath = path.join(artifactsDir, `tc-inv-${runId}-${label}-${Date.now()}.png`);
  await page.screenshot({ path: filePath, fullPage: true }).catch(() => {});
  return filePath;
}

function buildInforNexusUrl(config, pathname) {
  const fallbackOrigin = "https://network.infornexus.com";
  try {
    return new URL(pathname, String(config?.loginUrl || fallbackOrigin)).toString();
  } catch {
    return `${fallbackOrigin}${pathname}`;
  }
}

function normalizeVisibleText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function buildTcInvFailureMessage(error, stage, invoiceNumber) {
  const rawMessage = error instanceof Error ? error.message : String(error || "");
  if (/Access Code|e-Identity|without providing an Access Code|required to log in/i.test(rawMessage)) {
    return "TC INV 自动化登录失败：Infor Nexus 要求 Access Code 验证。请先在可视浏览器中完成验证后重试。";
  }
  if (/invalid|incorrect|not recognized|authentication failed|login failed/i.test(rawMessage)) {
    return "TC INV 自动化登录失败：Infor Nexus 账号或密码不正确，请检查账号档案后重试。";
  }
  if (/timeout|waiting|navigation|Timeout/i.test(rawMessage)) {
    return `TC INV 自动化在【${stage}】阶段超时：${invoiceNumber ? `当前 Invoice# 为 ${invoiceNumber}。` : ""}请检查 Infor Nexus 页面是否加载完成、网络是否正常，或手动确认该入口是否可打开。`;
  }
  return `TC INV 自动化在【${stage}】阶段失败：${rawMessage || "未知错误"}`;
}
