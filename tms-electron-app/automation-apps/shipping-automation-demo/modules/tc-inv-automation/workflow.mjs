import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { attachActiveRunBrowserSession } from "../../shared/active-run-browser-session.mjs";
import { closeOwnedPage, fillLocatorAndVerify } from "../shared/idempotent-actions.mjs";
import { readInforNexusDocumentFeedback } from "../shared/infornexus-document-feedback.mjs";
import {
  createInforNexusRequestContractRecorder,
  isInforNexusRequestContractCaptureEnabled,
} from "../shared/infornexus-request-contract-recorder.mjs";
import { resolveTcInvPdfInvoiceNumber } from "../shared/tc-inv-pdf-name.mjs";

export { resolveTcInvPdfInvoiceNumber } from "../shared/tc-inv-pdf-name.mjs";

const INVOICES_PAGE_PATH = "/en/trade/InvoicesView.jsp";
const INVOICES_NAV_SELECTOR = "#navmenu__inprogressinvoices";
const MODERN_INVOICES_DROPDOWN_SELECTOR = [
  'svg.icon.primary-icon:has(use[href="#icon-dropdown"])',
  'svg.icon.primary-icon:has(use[href*="icon-dropdown"])',
  '[aria-haspopup="menu"][aria-label*="Invoices" i]',
  '[aria-haspopup="listbox"][aria-label*="Invoices" i]',
].join(", ");
const CLASSIC_VIEW_LABEL = "Go to Classic View";
const MODERN_INVOICES_DETECTION_WAIT_MS = 8000;
const CLASSIC_VIEW_SWITCH_WAIT_MS = 30000;
const CLASSIC_VIEW_CLICKABLE_SELECTOR = "a, button, li, [role='menuitem'], [role='link'], [role='option'], [role='button'], [onclick], [tabindex]";
const CLASSIC_VIEW_SWITCH_ERROR_CODE = "TC_INV_CLASSIC_VIEW_SWITCH_FAILED";
const INVOICE_FILTER_SELECTOR = 'input[name="InProgressInvoicePageManagerinvoiceFilterInvoice"]';
const APPLY_BUTTON_SELECTOR = 'input[type="button"][value="Apply"], input.styledActionButton[value="Apply"]';
const INVOICE_RESULT_LINK_SELECTOR = 'td.listtablecell a[href*="InvoicePageResolver"], a[href*="InvoicePageResolver"][href*="CommercialInvoice"]';
const CARGO_HANDOVER_DATE_PREFIX = "CommercialInvoice_reference__27_propertyValue";
const CARGO_HANDOVER_DATE_TRIGGER_SELECTOR = `#${CARGO_HANDOVER_DATE_PREFIX}trigger`;
const CARGO_HANDOVER_DATE_LABEL_PATTERN = /Cargo\s*handover\s*\/\s*FCR\s*date/i;
const BUILD_STEP_SELECTOR = "span.stepoff";
const ANY_ADJUSTMENT_APPLY_AS_SELECTOR = 'select[name^="CommercialInvoice_adjustment__"][name$="_applyAs"]';
const VISIBLE_ADJUSTMENT_APPLY_AS_SELECTOR = `${ANY_ADJUSTMENT_APPLY_AS_SELECTOR}:visible`;
const ADJUSTMENT_APPLY_AS_NAME_PATTERN = /^CommercialInvoice_adjustment__(\d+)_applyAs$/;
const ADJUSTMENT_APPLY_AS_CHARGE_VALUE = "Fee";
const ZADD_ADJUSTMENT_ROW_INDEX = 2;
const ZDOC_ADJUSTMENT_ROW_INDEX = 3;
const ZEQS_ADJUSTMENT_ROW_INDEX = 4;
const PREVIEW_STEP_LINK_SELECTOR = 'a[href*="jumpToStep"][href*="Review"]';
const PREVIEW_VALIDATE_BUTTON_SELECTOR = 'input[type="button"][value="Validate"], input.styledActionButton[value="Validate"], input[onclick*="submitUserAction"][onclick*="validate"]';
const PREVIEW_APPROVE_BUTTON_SELECTOR = 'input[type="button"][value="Approve"], input[type="submit"][value="Approve"], input.styledActionButton[value="Approve"]';
const INVOICE_RESULT_WAIT_MS = 7000;
const TC_INV_DETAIL_PAGE_RESOLVER_MAX_RETRIES = 3;
const TC_INV_DETAIL_RESOLVE_WAIT_MS = 12000;
const TC_INV_DETAIL_RETRY_DELAY_MS = 800;
const TC_INV_INVOICE_SEARCH_CONFIRM_RETRIES = 1;
const TC_INV_INVOICE_SEARCH_MISS_CODE = "TC_INV_INVOICE_SEARCH_MISS";
const PAGE_NETWORK_IDLE_WAIT_MS = 2500;
const PAGE_SETTLE_EXTRA_WAIT_MS = 250;
const LOGIN_PAGE_OPEN_RETRY_COUNT = 3;
const TC_INV_PREVIEW_PDF_WAIT_MS = 20000;
const TC_INV_PREVIEW_PDF_FETCH_ATTEMPTS = 5;
const TC_INV_PREVIEW_PDF_RETRY_DELAY_MS = 1000;
const INLINE_REASON_OPTION_WAIT_MS = 1200;
const REASON_POPUP_WAIT_MS = 15000;
const REASON_OPTION_WAIT_MS = 15000;
const NO_INVOICE_RESULTS_PATTERN = /There are no invoices at this time with the specified filters/i;

export async function runTcInvInvoiceSearchWorkflow(options) {
  const {
    activeRun,
    artifactsDir,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
    createBrowserSession,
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
  const rawLaunchOptions = {
    slowMo: config.slowMo,
    ...config.launchOptions,
    headless,
  };

  let browser = null;
  let browserSession = null;
  let context = null;
  let page = null;
  let requestContractRecorder = null;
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
  const showTcInvBadge = async (message, details = {}) => {
    if (typeof showAutomationBadge !== "function") return;
    await showAutomationBadge(page, {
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
    if (typeof createBrowserSession === "function") {
      browserSession = await createBrowserSession({
        browserEngines,
        buildVisibleBrowserLaunchOptions,
        config,
        contextOptions: {
          viewport: null,
        },
        launchOptions: rawLaunchOptions,
        log,
        purpose: "tc-inv-automation",
        runContext: activeRun?.browserRunContext || {
          automationId: "tc-inv-automation",
          browserMode: activeRun?.browserMode,
          headless,
          runId: activeRun?.runId,
        },
      });
      browser = browserSession.browser;
      context = browserSession.context;
      page = browserSession.page;
      attachActiveRunBrowserSession(activeRun, {
        browser,
        browserSession,
        context,
        page,
      });
    } else {
      throw new Error("Shared browser session factory is required for TC INV automation.");
    }
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);
    requestContractRecorder = createInforNexusRequestContractRecorder({
      artifactsDir,
      enabled: isInforNexusRequestContractCaptureEnabled(
        activeRun?.requestBody?.captureRequestContract
          ?? activeRun?.requestBody?.capture_request_contract,
      ),
      log,
      page,
      runId: activeRun?.runId,
      scope: "tc-inv-click",
    });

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
    const navigationMode = await openInvoicesPage(page, config, log, activeRun.runId);
    invoicesOpened = true;
    await showTcInvBadge("Invoices 页面已打开", {
      phase: "invoices-ready",
    });
    latestScreenshotPath = await captureTcInvScreenshot(page, artifactsDir, activeRun.runId, "invoices");

    for (let invoiceIndex = 0; invoiceIndex < invoiceNumbersToProcess.length; invoiceIndex += 1) {
      currentInvoiceNumber = invoiceNumbersToProcess[invoiceIndex];
      const invoiceOrdinal = invoiceIndex + 1;
      const currentPoddDate = workbook.poddDatesByInvoice?.[currentInvoiceNumber] || "";
      const currentInvoiceAdjustments = workbook.adjustmentsByInvoice?.[currentInvoiceNumber] || null;
      clickedInvoiceText = "";
      cargoHandoverDateResult = createSkippedCargoHandoverDateResult(currentPoddDate, "not-reached");
      buildAdjustmentResult = createSkippedBuildAdjustmentResult("not-reached", currentInvoiceAdjustments);
      previewResult = createSkippedPreviewResult("not-reached");

      try {
        if (invoiceIndex > 0) {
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
          buildAdjustmentResult = createSkippedBuildAdjustmentResult("already-on-preview", currentInvoiceAdjustments);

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

          // Keep the existing Preview/PDF chain intact, but never report a
          // requested fee as successful when this retry could not enter Build.
          // The check intentionally runs after Validate/PDF handling.
          assertRequestedTcInvAdjustmentsApplied(currentInvoiceAdjustments, buildAdjustmentResult);

          processedInvoiceResults.push({
            ok: true,
            invoiceIndex,
            invoiceNumber: currentInvoiceNumber,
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
        buildAdjustmentResult = await openBuildStepAndApplyAdjustments(page, currentInvoiceAdjustments, config, log, activeRun.runId);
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
        processedInvoiceResults.push({
          ok: false,
          invoiceIndex,
          invoiceNumber: currentInvoiceNumber,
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
      ok: true,
      runId: activeRun.runId,
      startedAt,
      generatedAt: new Date().toISOString(),
      automationId: "tc-inv-automation",
      inputMode: "tc-inv-invoice-search",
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
      totalRowCount: workbook.rows.length,
      factories: workbook.factories,
      workbookWarnings: workbook.warnings,
      requestContractCaptureEnabled: Boolean(requestContractRecorder?.enabled),
      requestContractArtifactPath: requestContractRecorder?.artifactPath || "",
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
      automationId: "tc-inv-automation",
      inputMode: "tc-inv-invoice-search",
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
      totalRowCount: workbook.rows.length,
      factories: workbook.factories,
      workbookWarnings: workbook.warnings,
      requestContractCaptureEnabled: Boolean(requestContractRecorder?.enabled),
      requestContractArtifactPath: requestContractRecorder?.artifactPath || "",
      finalUrl,
      title,
      latestScreenshotPath,
      message: buildTcInvFailureMessage(error, stage, currentInvoiceNumber || invoiceNumber),
    };
  } finally {
    await requestContractRecorder?.stop().catch((error) => {
      log("TC INV request contract artifact persist failed.", {
        runId: activeRun?.runId,
        error: error instanceof Error ? error.message : String(error || ""),
      });
    });
    if (browserSession && typeof browserSession.close === "function") {
      await browserSession.close();
    } else {
      await context?.close().catch(() => {});
      await browser?.close().catch(() => {});
    }
  }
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

  if (isInvoicesPageUrl(page.url())) {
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
        const classicViewResult = await ensureClassicInvoicesView(page, config, log, runId);
        await input.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
        await waitForPageSettled(page, config);
        return classicViewResult.switched
          ? "applications-invoices-nav-classic-view"
          : "applications-invoices-nav";
      }
    } catch (error) {
      if (isClassicViewSwitchError(error)) throw error;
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
      const classicViewResult = await ensureClassicInvoicesView(page, config, log, runId);
      await input.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
      await waitForPageSettled(page, config);
      return classicViewResult.switched ? "nav-click-classic-view" : "nav-click";
    } catch (error) {
      if (isClassicViewSwitchError(error)) throw error;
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
  const classicViewResult = await ensureClassicInvoicesView(page, config, log, runId);
  await input.waitFor({ state: "visible", timeout: config.navigationTimeoutMs });
  await waitForPageSettled(page, config);
  return classicViewResult.switched ? "direct-url-classic-view" : "direct-url";
}

export async function ensureClassicInvoicesView(page, config, log = () => {}, runId = "") {
  const classicInput = page.locator(INVOICE_FILTER_SELECTOR).first();
  if (await isLocatorVisible(classicInput, 500)) {
    return { detectedModernView: false, switched: false, mode: "classic-ready" };
  }

  const timeoutMs = Math.min(
    Number(config?.navigationTimeoutMs) || MODERN_INVOICES_DETECTION_WAIT_MS,
    MODERN_INVOICES_DETECTION_WAIT_MS,
  );
  const dropdownIcon = page.locator(MODERN_INVOICES_DROPDOWN_SELECTOR).first();
  let classicViewTarget = await findVisibleClassicViewTarget(page, 0);

  if (!classicViewTarget) {
    if (!await isLocatorVisible(dropdownIcon, timeoutMs)) {
      return { detectedModernView: false, switched: false, mode: "modern-view-not-detected" };
    }

    if (typeof log === "function") {
      log("TC INV modern Invoices view detected; opening Classic View menu.", {
        runId,
        url: page.url(),
      });
    }

    try {
      await dropdownIcon.click({ timeout: Math.min(timeoutMs, 5000) });
    } catch (error) {
      const dropdownParent = dropdownIcon.locator("xpath=..");
      await dropdownParent.click({ timeout: Math.min(timeoutMs, 5000) });
      if (typeof log === "function") {
        log("TC INV modern Invoices dropdown required parent click fallback.", {
          runId,
          message: error instanceof Error ? error.message : String(error || ""),
        });
      }
    }

    const modernInvoicesElementMap = await collectModernInvoicesElementMap(page);
    if (typeof log === "function" && modernInvoicesElementMap.length > 0) {
      log("TC INV modern Invoices Classic View element map.", {
        runId,
        url: page.url(),
        elementMap: JSON.stringify(modernInvoicesElementMap).slice(0, 12000),
      });
    }

    classicViewTarget = await findVisibleClassicViewTarget(page, Math.min(timeoutMs, 5000));
  }

  if (!classicViewTarget) {
    throw createClassicViewSwitchError(
      "Detected the modern Invoices view, but Go to Classic View was not available.",
    );
  }

  const clickResult = await activateClassicViewTarget(
    page,
    classicViewTarget,
    classicInput,
    config,
    log,
    runId,
  );
  if (!clickResult.switched) {
    throw createClassicViewSwitchError(
      "Go to Classic View was visible, but the page did not switch to the Classic Invoices view.",
    );
  }

  await waitForPageSettled(page, config);

  if (typeof log === "function") {
    log("TC INV switched the modern Invoices page to Classic View.", {
      runId,
      url: page.url(),
      clickStrategy: clickResult.clickStrategy,
      targetStrategy: clickResult.targetStrategy,
    });
  }

  return { detectedModernView: true, switched: true, mode: "classic-view-selected" };
}

async function findVisibleClassicViewTarget(page, timeoutMs) {
  const deadline = Date.now() + Math.max(Number(timeoutMs) || 0, 0);

  do {
    for (const context of collectClassicViewSearchContexts(page)) {
      const candidates = [];
      if (typeof context.getByRole === "function") {
        candidates.push(
          { strategy: "role-link", locator: context.getByRole("link", { name: CLASSIC_VIEW_LABEL, exact: true }) },
          { strategy: "role-menuitem", locator: context.getByRole("menuitem", { name: CLASSIC_VIEW_LABEL, exact: true }) },
          { strategy: "role-button", locator: context.getByRole("button", { name: CLASSIC_VIEW_LABEL, exact: true }) },
        );
      }

      const clickableCandidates = context.locator?.(CLASSIC_VIEW_CLICKABLE_SELECTOR);
      if (typeof clickableCandidates?.filter === "function") {
        candidates.push({
          strategy: "clickable-text",
          locator: clickableCandidates.filter({ hasText: /^\s*Go to Classic View\s*$/ }),
        });
      }

      if (typeof context.getByText === "function") {
        candidates.push({
          strategy: "exact-visible-text",
          locator: context.getByText(CLASSIC_VIEW_LABEL, { exact: true }),
          resolveClickableParent: true,
        });
      }

      for (const candidate of candidates) {
        const visible = await findFirstVisibleLocator(candidate.locator);
        if (!visible) continue;

        if (candidate.resolveClickableParent) {
          const clickableParent = visible.locator(
            "xpath=ancestor-or-self::*[self::a or self::button or self::li or @role='menuitem' or @role='link' or @role='option' or @role='button' or @onclick or @tabindex][1]",
          );
          if (await findFirstVisibleLocator(clickableParent)) {
            return {
              context,
              locator: clickableParent.first(),
              strategy: `${candidate.strategy}-parent`,
            };
          }
        }

        return { context, locator: visible, strategy: candidate.strategy };
      }
    }

    if (Date.now() >= deadline) break;
    await page.waitForTimeout(Math.min(150, Math.max(deadline - Date.now(), 0))).catch(() => {});
  } while (Date.now() <= deadline);

  return null;
}

function collectClassicViewSearchContexts(page) {
  const contexts = [page];
  if (typeof page?.frames !== "function") return contexts;

  const mainFrame = typeof page.mainFrame === "function" ? page.mainFrame() : null;
  for (const frame of page.frames()) {
    if (!frame || frame === mainFrame || contexts.includes(frame)) continue;
    contexts.push(frame);
  }
  return contexts;
}

async function findFirstVisibleLocator(locator) {
  if (!locator) return null;

  const count = await locator.count().catch(() => 0);
  for (let index = 0; index < count; index += 1) {
    const candidate = locator.nth(index);
    if (await candidate.isVisible().catch(() => false)) {
      return candidate;
    }
  }

  return null;
}

async function collectModernInvoicesElementMap(page) {
  const contexts = typeof page?.frames === "function" ? page.frames() : [page];
  const maps = [];

  for (const context of contexts) {
    if (!context || typeof context.evaluate !== "function") continue;
    const controls = await context.evaluate((classicViewLabel) => {
      const isVisible = (element) => {
        if (!(element instanceof Element)) return false;
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== "none"
          && style.visibility !== "hidden"
          && Number(style.opacity || 1) > 0
          && rect.width > 0
          && rect.height > 0;
      };
      const normalizedText = (element) => String(
        element?.innerText || element?.textContent || element?.getAttribute?.("aria-label") || "",
      ).replace(/\s+/g, " ").trim();
      const describe = (element) => {
        if (!(element instanceof Element)) return null;
        const attributes = {};
        for (const attribute of Array.from(element.attributes || [])) {
          if (
            /^(?:id|class|role|href|onclick|tabindex|aria-|data-|name|title|type|value)/i.test(attribute.name)
          ) {
            attributes[attribute.name] = String(attribute.value || "").slice(0, 300);
          }
        }
        return {
          tag: element.tagName.toLowerCase(),
          text: normalizedText(element).slice(0, 180),
          attributes,
          outerHTML: String(element.outerHTML || "").replace(/\s+/g, " ").slice(0, 700),
        };
      };
      const visitRoots = [document];
      const seenRoots = new Set();
      const allElements = [];
      while (visitRoots.length > 0) {
        const root = visitRoots.shift();
        if (!root || seenRoots.has(root)) continue;
        seenRoots.add(root);
        for (const element of Array.from(root.querySelectorAll?.("*") || [])) {
          allElements.push(element);
          if (element.shadowRoot) visitRoots.push(element.shadowRoot);
        }
      }

      return allElements
        .filter((element) => {
          if (!isVisible(element)) return false;
          const text = normalizedText(element);
          const href = String(element.getAttribute?.("href") || "");
          const ariaLabel = String(element.getAttribute?.("aria-label") || "");
          const useHref = String(element.getAttribute?.("href") || element.getAttribute?.("xlink:href") || "");
          return text === classicViewLabel
            || text.includes(classicViewLabel)
            || /classic\s*view/i.test(`${text} ${href} ${ariaLabel}`)
            || /icon-dropdown/i.test(useHref);
        })
        .slice(0, 16)
        .map((element) => {
          const ancestors = [];
          let current = element;
          for (let depth = 0; current && depth < 6; depth += 1) {
            ancestors.push(describe(current));
            current = current.parentElement || current.getRootNode?.()?.host || null;
          }
          return { ancestors };
        });
    }, CLASSIC_VIEW_LABEL).catch(() => []);

    if (controls.length > 0) {
      maps.push({
        frameName: typeof context.name === "function" ? context.name() : "",
        frameUrl: typeof context.url === "function" ? context.url() : page.url(),
        controls,
      });
    }
  }

  return maps;
}

async function activateClassicViewTarget(page, initialTarget, classicInput, config, log, runId) {
  const waitMs = Math.min(
    Number(config?.navigationTimeoutMs) || CLASSIC_VIEW_SWITCH_WAIT_MS,
    CLASSIC_VIEW_SWITCH_WAIT_MS,
  );
  const attempts = ["normal", "native-click", "mouse", "force"];
  let target = initialTarget;

  for (let index = 0; index < attempts.length; index += 1) {
    const clickStrategy = attempts[index];
    if (index > 0) {
      let refreshedTarget = await findVisibleClassicViewTarget(page, 1500);
      if (!refreshedTarget) {
        const dropdownIcon = page.locator(MODERN_INVOICES_DROPDOWN_SELECTOR).first();
        if (await isLocatorVisible(dropdownIcon, 500)) {
          await dropdownIcon.click({ timeout: 3000, noWaitAfter: true }).catch(async () => {
            await dropdownIcon.locator("xpath=..").click({ timeout: 3000, noWaitAfter: true });
          });
          refreshedTarget = await findVisibleClassicViewTarget(page, 3000);
        }
      }
      target = refreshedTarget || target;
    }

    try {
      await target.locator.scrollIntoViewIfNeeded().catch(() => {});
      if (clickStrategy === "native-click") {
        await target.locator.evaluate((element) => {
          const clickable = element.closest(
            "a, button, li, [role='menuitem'], [role='link'], [role='option'], [role='button'], [onclick], [tabindex]",
          ) || element.parentElement || element;
          if (typeof clickable.click === "function") {
            clickable.click();
            return;
          }
          clickable.dispatchEvent(new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
          }));
        });
      } else if (clickStrategy === "mouse") {
        const box = await target.locator.boundingBox();
        if (!box || !page.mouse || typeof page.mouse.click !== "function") {
          throw new Error("Go to Classic View did not expose a clickable screen position.");
        }
        await page.mouse.click(box.x + (box.width / 2), box.y + (box.height / 2));
      } else {
        await target.locator.click({
          timeout: Math.min(waitMs, 5000),
          force: clickStrategy === "force",
          noWaitAfter: true,
        });
      }
    } catch (error) {
      if (await isLocatorVisible(classicInput, Math.min(waitMs, 2000))) {
        return {
          switched: true,
          clickStrategy: `${clickStrategy}-completed-after-click-error`,
          targetStrategy: target.strategy,
        };
      }
      if (typeof log === "function") {
        log("TC INV Go to Classic View click attempt failed.", {
          runId,
          clickStrategy,
          targetStrategy: target.strategy,
          message: error instanceof Error ? error.message : String(error || ""),
        });
      }
      continue;
    }

    const verificationWaitMs = index === attempts.length - 1
      ? waitMs
      : Math.min(waitMs, 8000);
    if (await isLocatorVisible(classicInput, verificationWaitMs)) {
      return {
        switched: true,
        clickStrategy,
        targetStrategy: target.strategy,
      };
    }

    if (typeof log === "function") {
      log("TC INV Go to Classic View click did not switch the page; retrying.", {
        runId,
        clickStrategy,
        targetStrategy: target.strategy,
        url: page.url(),
      });
    }
  }

  return {
    switched: false,
    clickStrategy: attempts.at(-1),
    targetStrategy: target?.strategy || "unknown",
  };
}

function createClassicViewSwitchError(message) {
  const error = new Error(message);
  error.code = CLASSIC_VIEW_SWITCH_ERROR_CODE;
  return error;
}

function isClassicViewSwitchError(error) {
  return error?.code === CLASSIC_VIEW_SWITCH_ERROR_CODE;
}

function isInvoicesPageUrl(value) {
  try {
    return new URL(String(value || "")).pathname === INVOICES_PAGE_PATH;
  } catch {
    return String(value || "").includes(INVOICES_PAGE_PATH);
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
}

async function openInvoiceDetail(page, invoiceNumber, config, log, runId) {
  let searchMissRetryCount = 0;
  let pageResolverRetryCount = 0;
  let lastReadiness = null;
  let clickedInvoiceText = "";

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
        log("TC INV invoice search returned no result; confirming with a fresh query.", {
          runId,
          invoiceNumber,
          searchMissRetryCount,
          maxSearchMissRetries: TC_INV_INVOICE_SEARCH_CONFIRM_RETRIES,
          url: safeCurrentPageUrl(page),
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
        log("TC INV Invoice detail recovered after PageResolver retry.", {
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
      log("TC INV Invoice detail is not ready after opening the PageResolver link.", {
        runId,
        invoiceNumber,
        retryCount: pageResolverRetryCount,
        retriesExhausted,
        pageResolver: lastReadiness.pageResolver,
        title: lastReadiness.title,
        url: lastReadiness.url,
      });
    }

    if (!lastReadiness.pageResolver || retriesExhausted) {
      break;
    }

    pageResolverRetryCount += 1;
    await page.waitForTimeout(TC_INV_DETAIL_RETRY_DELAY_MS).catch(() => {});
    await openInvoicesPage(page, config, log, runId);
    await applyInvoiceFilter(page, invoiceNumber, config);
  }

  const attempts = pageResolverRetryCount + 1;
  if (lastReadiness?.pageResolver) {
    throw new Error(
      `Invoice# ${invoiceNumber} remained on PageResolver after ${attempts} attempts ` +
      `(${pageResolverRetryCount} retries); CommercialInvoice/Build/Preview did not become ready.`,
    );
  }

  throw new Error(
    `Invoice# ${invoiceNumber} did not reach CommercialInvoice or a visible Build/Preview page. ` +
    `Current URL: ${lastReadiness?.url || "unknown"}`,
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

export async function waitForInvoiceDetailReady(page, config) {
  const timeoutMs = Math.min(config.navigationTimeoutMs, TC_INV_DETAIL_RESOLVE_WAIT_MS);
  const deadline = Date.now() + timeoutMs;
  let state = await readInvoiceDetailReadiness(page);

  while (!state.ready && Date.now() < deadline) {
    await page.waitForTimeout(250).catch(() => {});
    state = await readInvoiceDetailReadiness(page);
  }

  if (!state.ready) return state;

  // PageResolver can complete its redirect after the first navigation event.
  // Settle the resolved page once more so date/build controls are present
  // before the workflow continues into field entry.
  await waitForPageSettled(page, config);
  return readInvoiceDetailReadiness(page);
}

async function readInvoiceDetailReadiness(page) {
  const url = safeCurrentPageUrl(page);
  const title = await page.title().catch(() => "");
  const buildStep = page.locator(BUILD_STEP_SELECTOR).filter({ hasText: /^[\s\u00a0]*Build[\s\u00a0]*$/i }).first();
  const buildVisible = await isLocatorVisible(buildStep, 200);
  const validateVisible = await isLocatorVisible(page.locator(PREVIEW_VALIDATE_BUTTON_SELECTOR).first(), 200);
  const reopenVisible = await isLocatorVisible(
    page.locator("button, a").filter({ hasText: /^Reopen$/i }).first(),
    200,
  );
  const previewVisible = /Invoice\s*-\s*Preview/i.test(title) || validateVisible || reopenVisible;
  const commercialInvoice = isTcInvCommercialInvoiceUrl(url);

  return {
    ready: commercialInvoice || buildVisible || previewVisible,
    readiness: commercialInvoice
      ? "commercial-invoice-url"
      : buildVisible
        ? "build-visible"
        : previewVisible
          ? "preview-visible"
          : "not-ready",
    pageResolver: isTcInvPageResolverUrl(url),
    commercialInvoice,
    buildVisible,
    previewVisible,
    title,
    url,
  };
}

export function isTcInvPageResolverUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return /\/PageResolver(?:\.jsp)?$/i.test(url.pathname)
      || /InvoicePageResolver/i.test(url.searchParams.get("pageResolverType") || "");
  } catch {
    return /(?:\/|^)PageResolver(?:\.jsp)?(?:[?#]|$)/i.test(raw)
      || /pageResolverType=InvoicePageResolver/i.test(raw);
  }
}

export function isTcInvCommercialInvoiceUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return /\/CommercialInvoice(?:\.jsp)?$/i.test(url.pathname) && !isTcInvPageResolverUrl(raw);
  } catch {
    return /(?:\/|^)CommercialInvoice(?:\.jsp)?(?:[?#]|$)/i.test(raw) && !isTcInvPageResolverUrl(raw);
  }
}

function safeCurrentPageUrl(page) {
  try {
    return String(page?.url?.() || "");
  } catch {
    return "";
  }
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
  return isLocatorVisible(reopenButton, 1000);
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
  const buildStep = page.locator(BUILD_STEP_SELECTOR).filter({ hasText: /^[\s\u00a0]*Build[\s\u00a0]*$/i }).first();
  if (!await isLocatorVisible(buildStep, Math.min(config.navigationTimeoutMs, 8000))) {
    throw new Error("Build step is not visible on the invoice detail page.");
  }

  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
    buildStep.click({ timeout: config.navigationTimeoutMs }),
  ]);
  await waitForPageSettled(page, config);

  const result = {
    opened: true,
    chargeSelected: false,
    selectedLabel: "",
    selectedValue: "",
    zadd: null,
    zdoc: null,
    zeqs: null,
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
      result.zadd = await applyAdjustmentRow(page, {
        amountInputValue: invoiceAdjustments.zaddPlusOtherCostInputValue,
        reasonCode: "ZADD",
        rowIndex: ZADD_ADJUSTMENT_ROW_INDEX,
        usedRowIndexes: usedAdjustmentRowIndexes,
      }, config);
      recordSelectedAdjustment(result.zadd);
    }

    if (invoiceAdjustments.hasZdocAmount) {
      result.zdoc = await applyAdjustmentRow(page, {
        amountInputValue: invoiceAdjustments.zdocInputValue,
        reasonCode: "ZDOC",
        rowIndex: ZDOC_ADJUSTMENT_ROW_INDEX,
        usedRowIndexes: usedAdjustmentRowIndexes,
      }, config);
      recordSelectedAdjustment(result.zdoc);
    }

    if (invoiceAdjustments.hasZeqsAmount) {
      result.zeqs = await applyAdjustmentRow(page, {
        amountInputValue: invoiceAdjustments.zeqsInputValue,
        reasonCode: "ZEQS",
        rowIndex: ZEQS_ADJUSTMENT_ROW_INDEX,
        usedRowIndexes: usedAdjustmentRowIndexes,
      }, config);
      recordSelectedAdjustment(result.zeqs);
    }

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

export function assertRequestedTcInvAdjustmentsApplied(invoiceAdjustments, result) {
  const requestedRows = [
    {
      enabled: invoiceAdjustments?.hasZaddPlusOtherCostAmount,
      expectedAmount: invoiceAdjustments?.zaddPlusOtherCostInputValue,
      key: "zadd",
      reasonCode: "ZADD",
    },
    {
      enabled: invoiceAdjustments?.hasZdocAmount,
      expectedAmount: invoiceAdjustments?.zdocInputValue,
      key: "zdoc",
      reasonCode: "ZDOC",
    },
    {
      enabled: invoiceAdjustments?.hasZeqsAmount,
      expectedAmount: invoiceAdjustments?.zeqsInputValue,
      key: "zeqs",
      reasonCode: "ZEQS",
    },
  ].filter((item) => item.enabled);

  for (const requested of requestedRows) {
    const applied = result?.[requested.key];
    if (!applied) {
      throw new Error(
        `Requested ${requested.reasonCode} charge ${requested.expectedAmount || "(empty)"}, but its Adjustment row was not applied.`,
      );
    }

    const isCharge = applied.chargeSelected === true
      && (applied.selectedValue === ADJUSTMENT_APPLY_AS_CHARGE_VALUE || applied.selectedLabel === "Charge");
    if (!isCharge) {
      throw new Error(
        `Requested ${requested.reasonCode}, but Apply As is not Charge/Fee. Current value: ${applied.selectedValue || "empty"}, label: ${applied.selectedLabel || "empty"}.`,
      );
    }

    const actualReasonCode = String(applied.reason?.code || applied.reasonCode || "").trim().toUpperCase();
    if (actualReasonCode !== requested.reasonCode) {
      throw new Error(
        `Requested ${requested.reasonCode}, but the Adjustment Reason is ${actualReasonCode || "empty"}.`,
      );
    }

    if (!tcInvAmountsMatch(requested.expectedAmount, applied.actualAmount)) {
      throw new Error(
        `Requested ${requested.reasonCode} amount ${requested.expectedAmount}, but the page contains ${applied.actualAmount || "empty"}.`,
      );
    }
  }

  return result;
}

function tcInvAmountsMatch(expected, actual) {
  const normalizedExpected = String(expected ?? "").replace(/,/g, "").trim();
  const normalizedActual = String(actual ?? "").replace(/,/g, "").trim();
  const expectedNumber = Number(normalizedExpected);
  const actualNumber = Number(normalizedActual);
  if (
    normalizedExpected
    && normalizedActual
    && Number.isFinite(expectedNumber)
    && Number.isFinite(actualNumber)
  ) {
    return Math.abs(expectedNumber - actualNumber) < 0.000001;
  }
  return normalizedExpected === normalizedActual;
}

export async function applyAdjustmentRow(page, options, config) {
  const {
    amountInputValue,
    reasonCode,
    rowIndex: requestedRowIndex,
    usedRowIndexes,
  } = options;
  const adjustmentRow = await resolveAdjustmentRow(
    page,
    config,
    requestedRowIndex,
    usedRowIndexes,
    reasonCode,
  );
  const { applyAsSelect, rowIndex } = adjustmentRow;
  let selected = await readSelectedOption(applyAsSelect);
  if (selected.value !== ADJUSTMENT_APPLY_AS_CHARGE_VALUE && selected.label !== "Charge") {
    await selectChargeApplyAs(applyAsSelect, config);
    selected = await readSelectedOption(applyAsSelect);
  }
  let chargeSelected = selected.value === ADJUSTMENT_APPLY_AS_CHARGE_VALUE || selected.label === "Charge";
  if (!chargeSelected) {
    throw new Error(`Adjustment row ${rowIndex} Apply As did not select Charge. Current value: ${selected.value || "empty"}, label: ${selected.label || "empty"}.`);
  }

  try {
    await openReasonCatalogAndSelectCode(page, adjustmentRow, reasonCode, config);
  } catch (error) {
    if (error && typeof error === "object") {
      error.tcInvAdjustmentRowResult = {
        amountInputValue,
        actualAmount: "",
        chargeSelected,
        reason: { code: "", name: "" },
        reasonCode,
        requestedRowIndex,
        rowIndex,
        selectedLabel: selected.label,
        selectedValue: selected.value,
        stage: "select-reason",
      };
    }
    throw error;
  }
  // The legacy page can repaint the row after the Reason popup returns. Verify
  // the visible select again and restore Charge before writing the amount.
  selected = await readSelectedOption(applyAsSelect);
  if (selected.value !== ADJUSTMENT_APPLY_AS_CHARGE_VALUE && selected.label !== "Charge") {
    await selectChargeApplyAs(applyAsSelect, config);
    selected = await readSelectedOption(applyAsSelect);
  }
  chargeSelected = selected.value === ADJUSTMENT_APPLY_AS_CHARGE_VALUE || selected.label === "Charge";
  if (!chargeSelected) {
    throw new Error(`Adjustment row ${rowIndex} Apply As reset after Reason selection. Current value: ${selected.value || "empty"}, label: ${selected.label || "empty"}.`);
  }
  const reason = await readAdjustmentReason(page, rowIndex);
  if (reason.code !== reasonCode) {
    throw new Error(`Adjustment row ${rowIndex} reason did not select ${reasonCode}. Current code: ${reason.code || "empty"}.`);
  }

  const amountInput = page.locator(`input[name="CommercialInvoice_adjustment__${rowIndex}_amount_value"]`).first();
  const amountFill = await fillLocatorAndVerify(amountInput, String(amountInputValue || ""), {
    label: `Adjustment row ${rowIndex} amount`,
    timeoutMs: Math.min(config.navigationTimeoutMs, 5000),
  });
  const actualAmount = amountFill.actual;
  if (String(actualAmount).trim() !== String(amountInputValue || "").trim()) {
    throw new Error(`Adjustment row ${rowIndex} amount did not match. Expected ${amountInputValue}, current ${actualAmount || "empty"}.`);
  }
  usedRowIndexes?.add(rowIndex);

  return {
    amountInputValue,
    actualAmount,
    chargeSelected,
    reason,
    reasonCode,
    requestedRowIndex,
    rowIndex,
    selectedLabel: selected.label,
    selectedValue: selected.value,
  };
}

export function parseAdjustmentRowIndex(name) {
  const match = String(name || "").match(ADJUSTMENT_APPLY_AS_NAME_PATTERN);
  if (!match) return null;
  const rowIndex = Number.parseInt(match[1], 10);
  return Number.isInteger(rowIndex) ? rowIndex : null;
}

export function chooseAdjustmentRowCandidate(
  candidates,
  preferredRowIndex = ZADD_ADJUSTMENT_ROW_INDEX,
  usedRowIndexes = new Set(),
  reasonCode = "",
) {
  // Infor Nexus reserves physical Adjustment row 1. TC INV charges always
  // start at row 2 (ZADD=2, ZDOC=3, ZEQS=4), even when row 1 is visible and
  // appears empty in the DOM.
  const eligibleCandidates = candidates.filter((candidate) => (
    candidate.rowIndex >= ZADD_ADJUSTMENT_ROW_INDEX
  ));
  const unusedCandidates = eligibleCandidates.filter((candidate) => !usedRowIndexes?.has(candidate.rowIndex));
  const normalizedReasonCode = String(reasonCode || "").trim().toUpperCase();
  const sameReasonCandidate = normalizedReasonCode
    ? unusedCandidates.find((candidate) => (
      String(candidate.existingReasonCode || "").trim().toUpperCase() === normalizedReasonCode
    ))
    : null;
  if (sameReasonCandidate) return sameReasonCandidate;

  const emptyCandidates = unusedCandidates.filter((candidate) => !String(candidate.existingReasonCode || "").trim());
  const exactCandidate = emptyCandidates.find((candidate) => candidate.rowIndex === preferredRowIndex);
  if (exactCandidate) return exactCandidate;

  const preferredOrdinal = Math.max(preferredRowIndex - ZADD_ADJUSTMENT_ROW_INDEX, 0);
  const ordinalCandidate = eligibleCandidates[preferredOrdinal];
  if (
    ordinalCandidate
    && !usedRowIndexes?.has(ordinalCandidate.rowIndex)
    && !String(ordinalCandidate.existingReasonCode || "").trim()
  ) {
    return ordinalCandidate;
  }
  return emptyCandidates[0] || null;
}

export async function resolveAdjustmentRow(
  page,
  config,
  preferredRowIndex = ZADD_ADJUSTMENT_ROW_INDEX,
  usedRowIndexes = new Set(),
  reasonCode = "",
) {
  const applyAsSelects = page.locator(VISIBLE_ADJUSTMENT_APPLY_AS_SELECTOR);
  if (!await isLocatorVisible(applyAsSelects.first(), Math.min(config.navigationTimeoutMs, 5000))) {
    throw new Error("Build 页面没有找到可用的 Adjustment 行。");
  }

  const candidates = [];
  const count = await applyAsSelects.count();
  for (let ordinal = 0; ordinal < count; ordinal += 1) {
    const visibleApplyAsSelect = applyAsSelects.nth(ordinal);
    const rowIndex = parseAdjustmentRowIndex(await visibleApplyAsSelect.getAttribute("name"));
    if (rowIndex === null) continue;
    const existingReasonCode = await page
      .locator(`input[name="CommercialInvoice_adjustment__${rowIndex}_reason_code"]`)
      .first()
      .inputValue({ timeout: 250 })
      .catch(() => "");
    candidates.push({
      // Keep the locator that was proven visible. Re-resolving with `.first()`
      // can select a hidden duplicate control on legacy Infor Nexus pages.
      applyAsSelect: visibleApplyAsSelect,
      existingReasonCode,
      ordinal,
      rowIndex,
    });
  }

  const selected = chooseAdjustmentRowCandidate(candidates, preferredRowIndex, usedRowIndexes, reasonCode);
  if (!selected) {
    throw new Error(`Build 页面没有找到空白行，也没有找到已使用 ${reasonCode || "目标 Reason"} 的 Adjustment 行。`);
  }

  return {
    ...selected,
    rowRoot: selected.applyAsSelect.locator("xpath=ancestor::tr[1]"),
  };
}

async function selectChargeApplyAs(applyAsSelect, config) {
  try {
    await applyAsSelect.selectOption({ value: ADJUSTMENT_APPLY_AS_CHARGE_VALUE }, {
      timeout: Math.min(config.navigationTimeoutMs, 5000),
    });
  } catch {
    await applyAsSelect.selectOption({ label: "Charge" }, {
      timeout: Math.min(config.navigationTimeoutMs, 5000),
    });
  }
  // selectOption already emits input/change. A duplicate change event can make
  // this legacy form asynchronously reset the option back to blank.
  await waitForDelay(300);
  let selected = await readSelectedOption(applyAsSelect);
  if (selected.value === ADJUSTMENT_APPLY_AS_CHARGE_VALUE || selected.label === "Charge") {
    return;
  }

  // Last-resort DOM assignment for pages that replace the selected option.
  // Dispatch exactly one change and verify the visible control stays on Charge.
  await applyAsSelect.evaluate((element, chargeValue) => {
    element.value = chargeValue;
    const chargeOption = Array.from(element.options || []).find((option) => (
      option.value === chargeValue || String(option.textContent || "").trim() === "Charge"
    ));
    if (chargeOption) chargeOption.selected = true;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, ADJUSTMENT_APPLY_AS_CHARGE_VALUE);
  await waitForDelay(300);
  selected = await readSelectedOption(applyAsSelect);
  if (selected.value !== ADJUSTMENT_APPLY_AS_CHARGE_VALUE && selected.label !== "Charge") {
    throw new Error(`Visible Adjustment Apply As did not retain Charge. Current value: ${selected.value || "empty"}, label: ${selected.label || "empty"}.`);
  }
}

async function readSelectedOption(selectLocator) {
  return selectLocator.evaluate((select) => {
    const selected = select.options?.[select.selectedIndex] || null;
    return {
      label: selected?.textContent?.trim() || "",
      value: selected?.value || select.value || "",
    };
  }).catch(() => ({
    label: "",
    value: "",
  }));
}

export async function activateReasonCatalogLookup(lookup, timeoutMs = 5000) {
  // `scrollIntoViewIfNeeded()` can leave the legacy Look link underneath the
  // fixed Infor Nexus footer. Centering the control avoids that interception
  // on long Build pages with multiple Adjustment rows.
  await lookup.evaluate((element) => {
    element.scrollIntoView?.({
      block: "center",
      inline: "nearest",
    });
  }).catch(() => {});

  try {
    await lookup.click({ timeout: Math.max(1, Number(timeoutMs) || 5000) });
    return {
      activated: true,
      source: "playwright-click",
    };
  } catch (clickError) {
    // The real logs show `#global-site-footer` and `.bottomnavgradient`
    // intercepting the trusted click. Invoke the exact resolved anchor once
    // so the Reason workflow can continue, while the already-armed popup and
    // BrowserContext listeners still capture either legacy window variant.
    const domClicked = await lookup.evaluate((element) => {
      const clickable = element.closest?.("a, button, input") || element;
      if (typeof clickable?.click !== "function") return false;
      clickable.click();
      return true;
    }).catch(() => false);
    if (!domClicked) throw clickError;
    return {
      activated: true,
      source: "dom-click-fallback",
    };
  }
}

async function openReasonCatalogAndSelectCode(page, adjustmentRow, reasonCode, config) {
  const { rowIndex } = adjustmentRow;
  if (await isReasonCatalogModalVisible(page)) {
    const staleModalClosed = await closeReasonCatalogModalIfPresent(page, config);
    if (!staleModalClosed) {
      throw new Error("上一次 Adjustment Reason 弹窗仍然打开，无法安全选择新的费用原因。");
    }
  }
  const existingReason = await readAdjustmentReason(page, rowIndex);
  if (existingReason.code === reasonCode) {
    return;
  }

  const lookup = await resolveAdjustmentReasonLookup(page, adjustmentRow, config);
  const lookupDescriptor = await lookup.evaluate((element) => {
    const clickable = element.closest("a, button, input") || element;
    return {
      targetTag: String(element.tagName || "").toLowerCase(),
      clickableTag: String(clickable.tagName || "").toLowerCase(),
      href: String(clickable.getAttribute?.("href") || "").slice(0, 1200),
      onclick: String(clickable.getAttribute?.("onclick") || "").slice(0, 600),
      targetAlt: String(element.getAttribute?.("alt") || ""),
    };
  }).catch(() => ({}));
  let namedWindowSelection = null;

  const context = typeof page.context === "function" ? page.context() : null;
  const pagesBeforeLookup = new Set(collectBrowserPages(page));
  const popupWaitMs = Math.min(
    Number(config?.navigationTimeoutMs) || REASON_POPUP_WAIT_MS,
    REASON_POPUP_WAIT_MS,
  );
  const popupPromise = page.waitForEvent("popup", { timeout: popupWaitMs }).catch(() => null);
  const contextPagePromise = context && typeof context.waitForEvent === "function"
    ? context.waitForEvent("page", { timeout: popupWaitMs }).catch(() => null)
    : Promise.resolve(null);
  await activateReasonCatalogLookup(
    lookup,
    Math.min(config.navigationTimeoutMs, 5000),
  );

  let popup = await Promise.race([
    popupPromise,
    contextPagePromise,
    waitForReasonCatalogContextPage(page, pagesBeforeLookup, reasonCode, 1000),
  ]);

  // Infor Nexus normally renders this catalog as an in-page modal. Select it
  // immediately instead of always paying the browser-popup timeout first.
  const selectedInline = popup
    ? false
    : await clickReasonCodeInPageOrFrames(page, reasonCode, config, {
        throwIfMissing: false,
        timeoutMs: INLINE_REASON_OPTION_WAIT_MS,
      });
  if (selectedInline) {
    await finishInlineReasonSelection(page, rowIndex, reasonCode, config);
    return;
  }

  // "Select a reason" is a legacy named window. Edge may emit Page.popup,
  // BrowserContext.page, or neither when it reuses an existing named window.
  // Race both events with direct polling for the real setReason(...) DOM.
  // A normal Playwright click can be ignored by this old javascript: link on
  // some Edge builds. If no popup/modal appeared, invoke the exact DOM click
  // on the resolved Look anchor once and retain the already-armed listeners.
  if (!popup) {
    await lookup.evaluate((element) => {
      const clickable = element.closest("a, button, input") || element;
      clickable.click();
    });

    // Some legacy Edge windows are not exposed as Playwright Page objects.
    // They are still same-origin named windows, so click the real setReason
    // anchor through the opener's Window reference and verify the main form.
    namedWindowSelection = await clickReasonCodeInNamedPopupFromOpener(
      page,
      reasonCode,
      Math.min(popupWaitMs, 5000),
    );
    if (namedWindowSelection.clicked) {
      await finishInlineReasonSelection(page, rowIndex, reasonCode, config);
      return;
    }

    popup = await Promise.race([
      popupPromise,
      contextPagePromise,
      waitForReasonCatalogContextPage(page, pagesBeforeLookup, reasonCode, popupWaitMs),
    ]);
  }
  if (!popup) {
    popup = await waitForReasonCatalogContextPage(page, pagesBeforeLookup, reasonCode, popupWaitMs);
  }
  if (popup) {
    try {
      await popup.waitForLoadState("domcontentloaded", { timeout: Math.min(config.navigationTimeoutMs, 8000) }).catch(() => {});
      await clickReasonCodeInPageOrFrames(popup, reasonCode, config, {
        timeoutMs: Math.min(
          Number(config?.navigationTimeoutMs) || REASON_OPTION_WAIT_MS,
          REASON_OPTION_WAIT_MS,
        ),
      });
      await popup.waitForEvent("close", { timeout: 1200 }).catch(() => {});
      await finishInlineReasonSelection(page, rowIndex, reasonCode, config);
      return;
    } catch (error) {
      throw attachReasonLookupDiagnostics(error, lookupDescriptor, namedWindowSelection);
    } finally {
      await closeOwnedPage(popup, page);
    }
  }

  try {
    await clickReasonCodeInPageOrFrames(page, reasonCode, config, {
      timeoutMs: Math.min(
        Number(config?.navigationTimeoutMs) || REASON_OPTION_WAIT_MS,
        REASON_OPTION_WAIT_MS,
      ),
    });
  } catch (error) {
    throw attachReasonLookupDiagnostics(error, lookupDescriptor, namedWindowSelection);
  }
  await finishInlineReasonSelection(page, rowIndex, reasonCode, config);
}

function attachReasonLookupDiagnostics(error, lookupDescriptor, namedWindowSelection) {
  if (!error || typeof error !== "object") return error;
  const diagnostics = JSON.stringify({
    lookup: lookupDescriptor || {},
    namedWindow: namedWindowSelection || null,
  }).slice(0, 1800);
  error.message = `${error.message || error} ReasonLookup=${diagnostics}`;
  return error;
}

export async function clickReasonCodeInNamedPopupFromOpener(
  page,
  reasonCode,
  timeoutMs = 5000,
) {
  return page.evaluate(async ({ code, waitMs }) => {
    const delay = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
    const deadline = Date.now() + Math.max(0, waitMs);
    const knownNames = new Set([
      "ReasonCatalogPopUp",
    ]);

    for (const anchor of document.querySelectorAll('a[href*="ReasonCatalog" i], a[onclick*="ReasonCatalog" i]')) {
      const script = `${anchor.getAttribute("href") || ""} ${anchor.getAttribute("onclick") || ""}`;
      for (const match of script.matchAll(/["']([^"']{1,80})["']/g)) {
        const candidate = String(match[1] || "").trim();
        if (/reason|catalog|popup/i.test(candidate) && /^[A-Za-z0-9_.:-]+$/.test(candidate)) {
          knownNames.add(candidate);
        }
      }
    }

    const resolveWindowReferences = () => {
      const references = [];
      const seen = new Set();
      const addReference = (name, reference) => {
        if (!reference || reference === window || seen.has(reference)) return;
        try {
          if (reference.closed) return;
          seen.add(reference);
          references.push({ name, reference });
        } catch {
          // Ignore inaccessible or already-closing WindowProxy objects.
        }
      };

      for (const key of Object.getOwnPropertyNames(window)) {
        if (!/reason|catalog|popup/i.test(key)) continue;
        try {
          addReference(key, window[key]);
        } catch {
          // Accessor properties can throw; named window lookup below remains.
        }
      }
      for (const name of knownNames) {
        try {
          addReference(name, window.open("", name));
        } catch {
          // Popup blocking does not prevent access through existing globals.
        }
      }
      return references;
    };

    let inspectedWindowNames = [];
    do {
      const references = resolveWindowReferences();
      inspectedWindowNames = references.map((item) => item.name).slice(0, 12);
      for (const { name, reference } of references) {
        try {
          const links = Array.from(reference.document?.querySelectorAll?.(
            'form[name="tradecardForm"] a[onclick*="setReason("], a[onclick*="setReason("]',
          ) || []);
          const link = links.find((candidate) => {
            const onclick = String(candidate.getAttribute("onclick") || "");
            const text = String(candidate.textContent || "").trim();
            return onclick.includes(`setReason('${code}'`)
              || onclick.includes(`setReason(\"${code}\"`)
              || text === code;
          });
          if (!link) continue;
          link.click();
          return {
            clicked: true,
            source: "named-window-setReason-link",
            windowName: name,
          };
        } catch {
          // Keep polling while the same-origin popup finishes loading.
        }
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await delay(Math.min(50, remainingMs));
    } while (Date.now() <= deadline);

    return {
      clicked: false,
      source: "named-window-reason-link-not-found",
      inspectedWindowNames,
    };
  }, {
    code: String(reasonCode || "").trim(),
    waitMs: Math.max(0, timeoutMs),
  });
}

export async function findReasonCatalogContextPage(page, pagesBeforeLookup = new Set(), reasonCode = "") {
  const knownPages = pagesBeforeLookup instanceof Set
    ? pagesBeforeLookup
    : new Set(pagesBeforeLookup || []);
  const candidates = collectBrowserPages(page)
    .filter((candidate) => candidate && candidate !== page)
    .filter((candidate) => typeof candidate.isClosed !== "function" || !candidate.isClosed())
    .reverse();

  const newlyOpened = candidates.find((candidate) => !knownPages.has(candidate));
  if (newlyOpened) return newlyOpened;

  // ReasonCatalogPopUp commonly reuses a named browser window. In that case no
  // new Page/popup event is emitted, so recognize the existing catalog by its
  // stable URL/title first and by an exact Reason control as a final check.
  for (const candidate of candidates) {
    const url = typeof candidate.url === "function" ? candidate.url() : "";
    let title = "";
    if (typeof candidate.title === "function") {
      try {
        title = await candidate.title();
      } catch {
        title = "";
      }
    }
    if (/Reason\s*Catalog|ReasonCatalog|AdjustmentReason/i.test(`${url} ${title}`)) {
      return candidate;
    }
    const reasonFormLink = candidate
      .locator?.('form[name="tradecardForm"] a[onclick*="setReason("]')
      .first?.();
    if (reasonFormLink && await findFirstVisibleLocator(reasonFormLink)) {
      return candidate;
    }
    const selectReasonHeader = candidate.getByText?.(/Select a reason/i, { exact: false })?.first?.();
    if (selectReasonHeader && await findFirstVisibleLocator(selectReasonHeader)) {
      return candidate;
    }
    if (reasonCode) {
      const reasonSelector = buildReasonScriptSelector(reasonCode);
      const reasonControl = await findVisibleReasonCodeControl(
        candidate,
        reasonSelector,
        reasonCode,
        0,
      );
      if (reasonControl) return candidate;
    }
  }

  return null;
}

function collectBrowserPages(page) {
  const originContext = typeof page?.context === "function" ? page.context() : null;
  if (!originContext) return [];
  const browser = typeof originContext.browser === "function" ? originContext.browser() : null;
  const contexts = browser && typeof browser.contexts === "function"
    ? browser.contexts()
    : [originContext];
  const pages = [];
  const seen = new Set();
  for (const context of contexts) {
    const contextPages = typeof context?.pages === "function" ? context.pages() : [];
    for (const candidate of contextPages) {
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      pages.push(candidate);
    }
  }
  return pages;
}

export async function waitForReasonCatalogContextPage(
  page,
  pagesBeforeLookup = new Set(),
  reasonCode = "",
  timeoutMs = REASON_POPUP_WAIT_MS,
) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  do {
    const popup = await findReasonCatalogContextPage(page, pagesBeforeLookup, reasonCode);
    if (popup) return popup;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await waitForDelay(Math.min(50, remainingMs));
  } while (Date.now() <= deadline);
  return null;
}

async function resolveAdjustmentReasonLookup(page, adjustmentRow, config) {
  const { rowIndex, rowRoot } = adjustmentRow;
  const rowCatalogLinks = rowRoot.locator([
    'a[href*="ReasonCatalogPopUp"]',
    'a[href*="ReasonCatalogPopup"]',
    'a[href*="ReasonCatalog"]',
    'a[onclick*="ReasonCatalogPopUp"]',
    'a[onclick*="ReasonCatalogPopup"]',
    'a[onclick*="ReasonCatalog"]',
    'button[onclick*="ReasonCatalog"]',
    'input[onclick*="ReasonCatalog"]',
  ].join(", "));
  const visibleRowCatalogLink = await findFirstVisibleLocator(rowCatalogLinks);
  if (visibleRowCatalogLink) {
    return visibleRowCatalogLink;
  }

  const lookIcon = rowRoot.locator([
    'img[alt="Look" i]',
    'img[name="Look" i]',
    'img[label="Look" i]',
  ].join(", ")).first();
  if (await isLocatorVisible(lookIcon, Math.min(config.navigationTimeoutMs, 700))) {
    // Click the exact image the user clicks. The trusted pointer event bubbles
    // to its legacy javascript: parent anchor and is less prone to popup blocking.
    return lookIcon;
  }

  const exactCatalogLookup = page.locator([
    `a[href*="ReasonCatalogPopUp"][href*="CommercialInvoice_adjustment__${rowIndex}_reason_code"]`,
    `a[href*="ReasonCatalog"][href*="CommercialInvoice_adjustment__${rowIndex}_reason_code"]`,
    `a[onclick*="ReasonCatalogPopUp"][onclick*="CommercialInvoice_adjustment__${rowIndex}_reason_code"]`,
    `a[onclick*="ReasonCatalog"][onclick*="CommercialInvoice_adjustment__${rowIndex}_reason_code"]`,
  ].join(", "));
  const visibleExactCatalogLookup = await findFirstVisibleLocator(exactCatalogLookup);
  if (visibleExactCatalogLookup) {
    return visibleExactCatalogLookup;
  }

  const rowScopedLookups = [
    rowRoot.locator("a, button").filter({ hasText: /^\s*Q=?\s*$/i }).first(),
  ];
  for (const candidate of rowScopedLookups) {
    if (await isLocatorVisible(candidate, Math.min(config.navigationTimeoutMs, 350))) {
      return candidate;
    }
  }

  throw new Error(`Adjustment 第 ${rowIndex} 行没有找到 Reason 查询按钮。`);
}

async function finishInlineReasonSelection(page, rowIndex, reasonCode, config) {
  await waitForAdjustmentReason(page, rowIndex, reasonCode, config);
  if (await isReasonCatalogModalVisible(page)) {
    const modalClosed = await closeReasonCatalogModalIfPresent(page, config);
    if (!modalClosed) {
      throw new Error(`Adjustment Reason ${reasonCode} 已回写，但弹窗没有关闭，已停止后续点击以避免操作错页。`);
    }
  }
  await page.waitForTimeout(80).catch(() => {});
}

async function clickReasonCodeInPageOrFrames(page, reasonCode, config, options = {}) {
  const {
    throwIfMissing = true,
    timeoutMs = Math.min(
      Number(config?.navigationTimeoutMs) || REASON_OPTION_WAIT_MS,
      REASON_OPTION_WAIT_MS,
    ),
  } = options;
  const reasonSelector = buildReasonScriptSelector(reasonCode);
  const pageReasonLink = await findVisibleReasonCodeControl(page, reasonSelector, reasonCode, timeoutMs);
  if (pageReasonLink) {
    await pageReasonLink.click({ timeout: Math.min(config.navigationTimeoutMs, 5000) });
    return true;
  }

  const frames = typeof page.frames === "function" ? page.frames() : [];
  const mainFrame = typeof page.mainFrame === "function" ? page.mainFrame() : null;
  for (const frame of frames) {
    if (frame === mainFrame) continue;
    const frameReasonLink = await findVisibleReasonCodeControl(
      frame,
      reasonSelector,
      reasonCode,
      Math.min(timeoutMs, 1500),
    );
    if (frameReasonLink) {
      await frameReasonLink.click({ timeout: Math.min(config.navigationTimeoutMs, 5000) });
      return true;
    }
  }

  if (!throwIfMissing) return false;
  const diagnostics = await collectReasonCatalogElementMap(page, reasonCode);
  throw new Error(
    `ReasonCatalog option ${reasonCode} was not found after ${timeoutMs}ms.${diagnostics ? ` ${diagnostics}` : ""}`,
  );
}

function buildReasonScriptSelector(reasonCode) {
  return [
    `a[onclick*="setReason('${reasonCode}'"]`,
    `a[href*="setReason('${reasonCode}'"]`,
    `a[onclick*='setReason("${reasonCode}"']`,
    `a[href*='setReason("${reasonCode}"']`,
  ].join(", ");
}

export async function findVisibleReasonCodeControl(root, reasonSelector, reasonCode, timeoutMs) {
  if (!root) return null;

  const escapedAttributeCode = String(reasonCode || "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
  const escapedPatternCode = String(reasonCode || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const descriptiveNamePattern = new RegExp(
    `(?:^|[\\s([{/:;,\\-–—])${escapedPatternCode}(?=$|[\\s)\\]}:;,/\\-–—])`,
    "i",
  );
  const exactAttributeSelector = [
    `[data-code="${escapedAttributeCode}"]`,
    `[data-value="${escapedAttributeCode}"]`,
    `[aria-label="${escapedAttributeCode}"]`,
    `[title="${escapedAttributeCode}"]`,
    `input[value="${escapedAttributeCode}"]`,
    `button[value="${escapedAttributeCode}"]`,
  ].join(", ");
  const candidates = [
    { locator: root.locator(reasonSelector), strategy: "setReason-script" },
    { locator: root.locator(exactAttributeSelector), strategy: "exact-code-attribute" },
    { locator: root.getByRole("link", { name: reasonCode, exact: true }), strategy: "exact-link-name" },
    { locator: root.getByRole("button", { name: reasonCode, exact: true }), strategy: "exact-button-name" },
    { locator: root.getByRole("option", { name: reasonCode, exact: true }), strategy: "exact-option-name" },
    { locator: root.getByRole("link", { name: descriptiveNamePattern }), strategy: "descriptive-link-name" },
    { locator: root.getByRole("button", { name: descriptiveNamePattern }), strategy: "descriptive-button-name" },
    { locator: root.getByRole("option", { name: descriptiveNamePattern }), strategy: "descriptive-option-name" },
  ];

  if (typeof root.getByText === "function") {
    candidates.push({
      locator: root.getByText(reasonCode, { exact: true }),
      resolveClickableParent: true,
      strategy: "exact-inner-text",
    });
  }

  const clickableControls = root.locator(
    "a, button, [role='link'], [role='button'], [role='option'], input[type='button'], input[type='submit']",
  );
  if (typeof clickableControls?.filter === "function") {
    candidates.push({
      locator: clickableControls.filter({ hasText: descriptiveNamePattern }),
      strategy: "descriptive-clickable-text",
    });
  }

  const deadline = Date.now() + Math.max(0, timeoutMs);
  do {
    for (const candidate of candidates) {
      const visible = await findFirstVisibleLocator(candidate.locator);
      if (!visible) continue;

      if (candidate.resolveClickableParent) {
        const clickableParent = visible.locator(
          "xpath=ancestor-or-self::*[self::a or self::button or @role='link' or @role='button' or @role='option' or (self::input and (@type='button' or @type='submit'))][1]",
        );
        const visibleParent = await findFirstVisibleLocator(clickableParent);
        if (visibleParent) return visibleParent;
        continue;
      }

      return visible;
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await waitForDelay(Math.min(50, remainingMs));
  } while (Date.now() <= deadline);
  return null;
}

async function collectReasonCatalogElementMap(root, reasonCode) {
  if (!root || typeof root.evaluate !== "function") return "";
  const pageUrl = typeof root.url === "function" ? root.url() : "";
  const map = await root.evaluate((targetCode) => {
    const isVisible = (element) => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && Number(style.opacity || 1) > 0
        && rect.width > 0
        && rect.height > 0;
    };
    return Array.from(document.querySelectorAll(
      "a, button, [role='link'], [role='button'], [role='option'], input[type='button'], input[type='submit']",
    ))
      .filter(isVisible)
      .map((element) => ({
        tag: element.tagName.toLowerCase(),
        text: String(element.textContent || element.value || "").replace(/\s+/g, " ").trim().slice(0, 80),
        href: String(element.getAttribute("href") || "").slice(0, 120),
        onclick: String(element.getAttribute("onclick") || "").slice(0, 120),
        role: String(element.getAttribute("role") || ""),
      }))
      .filter((item) => (
        item.text.toUpperCase().includes(String(targetCode || "").toUpperCase())
        || /reason|close|select/i.test(`${item.text} ${item.href} ${item.onclick}`)
      ))
      .slice(0, 8);
  }, reasonCode).catch(() => []);
  const summary = JSON.stringify({ url: pageUrl, controls: map });
  return `ElementMap=${summary.slice(0, 1200)}`;
}

async function waitForAdjustmentReason(page, rowIndex, reasonCode, config) {
  await page.waitForFunction(
    ({ index, code }) => {
      const input = document.querySelector(`input[name="CommercialInvoice_adjustment__${index}_reason_code"]`);
      return String(input?.value || "").trim() === code;
    },
    { index: rowIndex, code: reasonCode },
    { timeout: Math.min(config.navigationTimeoutMs, 5000) },
  );
}

async function closeReasonCatalogModalIfPresent(page, config) {
  if (!await isReasonCatalogModalVisible(page)) {
    return false;
  }

  const modalRootCandidates = [
    page.locator(".modal-wrapper").filter({ hasText: /Adjustment Reason/i }).last(),
    page.locator('[role="dialog"], dialog').filter({ hasText: /Adjustment Reason/i }).last(),
    page.locator("div, section").filter({ hasText: /Adjustment Reason/i }).last(),
  ];
  let modalRoot = modalRootCandidates[modalRootCandidates.length - 1];
  for (const candidate of modalRootCandidates) {
    if (await isLocatorVisible(candidate, 250)) {
      modalRoot = candidate;
      break;
    }
  }
  const closeCandidates = [
    modalRoot.getByRole("button", { name: /^Close$/ }).last(),
    modalRoot.locator("button").filter({ hasText: /^Close$/ }).last(),
    modalRoot.locator("a").filter({ hasText: /^Close$/ }).last(),
    modalRoot.locator('[aria-label="Close"], [title="Close"]').first(),
    modalRoot.locator("text=\u00d7").first(),
  ];

  for (const candidate of closeCandidates) {
    if (await isLocatorVisible(candidate, 500)) {
      await candidate.click({
        force: true,
        timeout: Math.min(config.navigationTimeoutMs, 3000),
      }).catch(() => {});
      if (await waitForReasonCatalogModalClosed(
        page,
        Math.min(config.navigationTimeoutMs, 3000),
      )) {
        return true;
      }
    }
  }

  await page.keyboard.press("Escape").catch(() => {});
  if (await waitForReasonCatalogModalClosed(
    page,
    Math.min(config.navigationTimeoutMs, 3000),
  )) {
    return true;
  }

  await page.evaluate(() => {
    const modalRoots = Array.from(document.querySelectorAll(
      ".modal-wrapper, [role='dialog'], dialog",
    )).filter((element) => /Adjustment Reason/i.test(String(element.textContent || "")));
    const searchRoots = modalRoots.length > 0 ? modalRoots : [document];
    for (const searchRoot of searchRoots) {
      const elements = Array.from(searchRoot.querySelectorAll("button, a, span, div"));
      const element = elements.find((candidate) => (
        /^(\u00d7|Close)$/i.test(String(candidate.textContent || "").trim())
      ));
      if (element) {
        element.click();
        return;
      }
    }
    for (const element of Array.from(document.querySelectorAll("button, a, span, div"))) {
      if (/^(\u00d7|Close)$/i.test(String(element.textContent || "").trim())) {
        element.click();
        return;
      }
    }
  }).catch(() => {});
  return waitForReasonCatalogModalClosed(
    page,
    Math.min(config.navigationTimeoutMs, 3000),
  );
}

async function isReasonCatalogModalVisible(page) {
  return page.locator("text=Adjustment Reason").first().isVisible().catch(() => false);
}

async function waitForReasonCatalogModalClosed(page, timeoutMs = 3000) {
  try {
    await page.locator("text=Adjustment Reason").first().waitFor({
      state: "hidden",
      timeout: timeoutMs,
    });
    return true;
  } catch {
    return false;
  }
}

async function readAdjustmentReason(page, rowIndex) {
  return page.evaluate((index) => {
    const code = document.querySelector(`input[name="CommercialInvoice_adjustment__${index}_reason_code"]`)?.value || "";
    const description = document.querySelector(`input[name="CommercialInvoice_adjustment__${index}_reason_description"]`)?.value || "";
    return {
      code: code.trim(),
      description: description.trim(),
    };
  }, rowIndex).catch(() => ({
    code: "",
    description: "",
  }));
}

function createSkippedBuildAdjustmentResult(skippedReason, invoiceAdjustments = null) {
  return {
    adjustments: invoiceAdjustments,
    opened: false,
    chargeSelected: false,
    selectedLabel: "",
    selectedValue: "",
    zadd: null,
    zdoc: null,
    zeqs: null,
    skippedReason,
  };
}

async function openPreviewStep(page, config, log, runId, invoiceNumber) {
  const previewLink = await resolvePreviewStepLocator(page, config);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs }).catch(() => null),
    previewLink.click({ timeout: Math.min(config.navigationTimeoutMs, 8000) }),
  ]);
  await waitForPageSettled(page, config);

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
  const validateButton = await resolvePreviewValidateButton(page, config);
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
    feedback: await readInforNexusDocumentFeedback(page).catch(() => null),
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

    // Approve is a read-only result status. Read it only after the existing PDF
    // download path finishes, and never use it to decide whether the run succeeds.
    result.approveResult = await readPreviewApproveAction(page);

    log("TC INV Preview Validate clicked.", {
      runId,
      ...result,
    });
    return result;
  } catch (error) {
    result.feedback = await readInforNexusDocumentFeedback(page).catch(() => result.feedback || null);
    result.approveResult = await readPreviewApproveAction(page);
    if (error && typeof error === "object") {
      error.tcInvValidateResult = result;
    }
    throw error;
  } finally {
    await closeOwnedPage(popupPage, page);
  }
}

// Read the actual page action once. Any page/read failure is recorded as
// "not visible" so this reporting-only check cannot break the existing chain.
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
      if (await candidate.locator.isVisible().catch(() => false)) {
        return {
          becameApprove: true,
          visible: true,
          source: candidate.source,
        };
      }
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

export async function fetchAndSaveTcInvPreviewPdf(options) {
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
    maxAttempts = TC_INV_PREVIEW_PDF_FETCH_ATTEMPTS,
    retryDelayMs = TC_INV_PREVIEW_PDF_RETRY_DELAY_MS,
    runId,
  } = options;
  let lastStatus = 0;
  let completedAttempts = 0;

  for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt += 1) {
    completedAttempts = attempt;
    const response = await context.request.get(pdfUrl, {
      headers: {
        Accept: "application/pdf,application/octet-stream,*/*",
        ...(referer ? { Referer: referer } : {}),
      },
      timeout: TC_INV_PREVIEW_PDF_WAIT_MS,
    });
    const status = response.status();
    const responseOk = response.ok();
    const buffer = await response.body();
    const contentDisposition = readTcInvResponseHeader(response, "content-disposition");
    await response.dispose?.().catch(() => {});
    lastStatus = status;

    if (responseOk && isPdfBuffer(buffer)) {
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
        attemptCount: attempt,
        savedAt: new Date().toISOString(),
      };
      log("Downloaded TC INV Preview PDF.", {
        runId,
        ...result,
      });
      return result;
    }

    const retryable = status === 429 || status >= 500 || responseOk;
    if (!retryable || attempt >= Math.max(1, maxAttempts)) {
      break;
    }
    log("TC INV Preview PDF is not ready; retrying.", {
      runId,
      invoiceNumber,
      status,
      attempt,
      maxAttempts,
      nextDelayMs: Math.max(0, retryDelayMs) * attempt,
    });
    await waitForDelay(Math.max(0, retryDelayMs) * attempt);
  }

  throw new Error(
    `Invoice ${invoiceNumber}: TC INV PDF 下载失败；Infor Nexus 连续 ${completedAttempts} 次返回 HTTP ${lastStatus}，未生成有效 PDF。`,
  );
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

function waitForDelay(delayMs) {
  if (!delayMs) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, delayMs));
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
    page.locator(PREVIEW_VALIDATE_BUTTON_SELECTOR).first(),
    page.getByRole("button", { name: /^Validate$/i }).first(),
  ];

  for (const candidate of candidates) {
    if (await isLocatorVisible(candidate, Math.min(config.navigationTimeoutMs, 5000))) {
      return candidate;
    }
  }

  throw new Error("Validate button was not found on the Preview page.");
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
  if (summary.failedInvoiceCount > 0) {
    const failedList = summary.failedInvoiceNumbers.join(", ");
    return `${base}，记录失败 ${summary.failedInvoiceCount} 张${failedList ? `：${failedList}` : ""}。`;
  }
  if (previewPdfDownloadSummary?.enabled) {
    const directory = previewPdfDownloadSummary.downloadDirectory
      ? `，保存目录：${previewPdfDownloadSummary.downloadDirectory}`
      : "";
    return `${base}，并已进入 Preview、点击 Validate，下载 TC INV PDF ${previewPdfDownloadSummary.downloadedCount} 份${directory}。`;
  }
  return `${base}，并已进入 Preview、点击 Validate。`;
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
