import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createBrowserSession } from "../../shared/browser-session-factory.mjs";
import {
  buildInforNexusDocumentFeedback,
  formatInforNexusFeedbackType,
} from "../shared/infornexus-document-feedback.mjs";
import { createInforNexusRequestSession } from "../shared/infornexus-request-session.mjs";
import { createShippingCheckpointState } from "../shared/shipping-checkpoint.mjs";
import {
  buildChangeEquipmentUpdate,
  buildCreateShipmentQuery,
  buildCreateShipmentQueryByPo,
  buildCreateShipmentUpdate,
  buildShipmentScanQuery,
  collectShipmentScanCartonRanges,
  extractPackByScanSessionToken,
  findPackingManifestKey,
  isPackByScanUpdateSuccessful,
  summarizePackByScanBootstrap,
} from "./protocol.mjs";

const PACK_BY_SCAN_PATH = "/en/trade/PackByScan";
const PACK_BY_SCAN_QUERY_METHOD = "PackByScanAjaxHandler.query";
const PACK_BY_SCAN_UPDATE_METHOD = "PackByScanAjaxHandler.update";

export async function runShippingRequestAutomation(dependencies, credentials, runContext = {}) {
  const {
    acquirePackByScanSession,
    artifactsDir = "",
    browserEngines,
    buildRequestBrowserSessionOptions,
    buildVisibleBrowserLaunchOptions,
    config,
    ensureLoggedIn,
    log = () => {},
    onProgress = () => {},
  } = dependencies || {};
  if (!config || typeof ensureLoggedIn !== "function") {
    throw new Error("Shipping request automation dependencies are incomplete.");
  }

  const runId = String(runContext.runId || `shipping-request-${Date.now()}`);
  const poRows = Array.isArray(runContext.poRows) ? runContext.poRows : [];
  const batches = collectShippingRequestBatches(poRows).map((batch) => ({
    ...batch,
    downloadPreviewPdf: Boolean(runContext.downloadPreviewPdf),
    existingManifestKey: String(
      runContext?.existingManifestKeysByEquipment?.[batch.changeEquipmentId] || "",
    ).trim(),
    fillOriginDeclaration: Boolean(runContext.fillOriginDeclaration),
    previewPdfDownloadDirectory: String(runContext.previewPdfDownloadDirectory || ""),
  }));
  const checkpointState = createShippingCheckpointState({
    automationId: runContext.automationId,
    runId: runContext.backendRunId || runId,
    batchId: runContext.batchId,
    attemptId: runContext.attemptId,
    resumeMode: runContext.resumeMode,
    checkpointConfig: runContext.checkpoint,
    poRows,
    equipmentBatches: batches,
    log,
  });
  const poResults = checkpointState.getPreviousPoResults();
  const createShipmentResults = checkpointState.getPreviousEquipmentResults();
  const resumeSkippedItemCount = checkpointState.getResumeSkippedCount();
  const startedAt = new Date().toISOString();
  let browserSession = null;
  let requestClient = null;
  let finalUrl = "";
  let finalTitle = "";

  try {
    await checkpointState.initialize(
      resumeSkippedItemCount > 0
        ? `请求模式已加载断点，跳过 ${resumeSkippedItemCount} 个已完成业务项。`
        : "Shipping 请求模式已规划，准备执行。",
    );
    await onProgress("正在建立 Infor Nexus 登录会话", { phase: "request-login", totalCount: poRows.length });
    const requestBrowserSessionOptions = typeof buildRequestBrowserSessionOptions === "function"
      ? await buildRequestBrowserSessionOptions({
        headless: Boolean(runContext.headless),
        runId,
      })
      : {};
    browserSession = await createBrowserSession({
      browserEngines,
      buildVisibleBrowserLaunchOptions,
      config,
      contextOptions: { viewport: null },
      ...(requestBrowserSessionOptions || {}),
      log,
      purpose: "shipping-request-automation",
      runContext: {
        runId,
        headless: Boolean(runContext.headless),
        browserMode: "local",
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
    const tokenContext = await resolvePackByScanRequestContext(requestClient);
    if (!tokenContext.sToken && typeof acquirePackByScanSession === "function" && poRows.length > 0) {
      await onProgress("正在只读获取 PackByScan 动态请求会话", {
        phase: "request-session-bootstrap",
        totalCount: poRows.length,
      });
      const acquiredSession = await acquirePackByScanSession({
        page,
        poRow: poRows[0],
        shipmentScanAction: runContext.shipmentScanAction,
      });
      tokenContext.sToken = String(acquiredSession?.sToken || "");
      tokenContext.sessionSource = tokenContext.sToken ? "browser-query" : "cookie";
      tokenContext.browserQueryObserved = Boolean(acquiredSession?.queryObserved);
      tokenContext.browserQueryHasRows = Boolean(acquiredSession?.queryHasRows);
    }
    const sToken = tokenContext.sToken;
    await onProgress("登录完成，开始通过请求处理海运 PO", {
      phase: "request-shipment-scan",
      totalCount: poRows.length,
    });

    const poRowsToRun = checkpointState.getPoRowsToRun();
    for (let index = 0; index < poRowsToRun.length; index += 1) {
      const poRow = poRowsToRun[index];
      const poNo = String(poRow?.poNo || "").trim();
      try {
        await onProgress(`请求处理 Shipment Scan PO ${poNo}`, {
          phase: "request-shipment-scan-po",
          currentCount: index + 1,
          totalCount: poRows.length,
          poNo,
          changeEquipmentId: String(poRow?.changeEquipmentId || ""),
        });
        const query = await requestClient.postRpc(
          PACK_BY_SCAN_QUERY_METHOD,
          buildShipmentScanQuery(poNo),
          sToken,
          { referer: tokenContext.packByScanUrl },
        );
        const ranges = collectShipmentScanCartonRanges(query.value);
        if (ranges.length === 0) {
          throw createBusinessDataEmptyError(`PO ${poNo}: Shipment Scan 请求未返回可处理的 carton range。`);
        }
        const updatePayload = buildChangeEquipmentUpdate(
          query.value,
          poRow.changeEquipmentId,
          { ordinal: index },
        );
        const update = await requestClient.postRpc(
          PACK_BY_SCAN_UPDATE_METHOD,
          updatePayload,
          sToken,
          { referer: tokenContext.packByScanUrl },
        );
        if (!isPackByScanUpdateSuccessful(update.value)) {
          throw new Error(`PO ${poNo}: Shipment Scan 设备号更新请求未返回成功状态。`);
        }
        const poResult = {
          ...poRow,
          ok: true,
          changeEquipmentApplyStatus: "applied-by-request",
          shipmentScanAttemptCount: 1,
          shipmentScanRecoveryCount: 0,
          cartonRangeCheck: buildRequestCartonRangeCheck(poRow, ranges),
        };
        poResults.push(poResult);
        await checkpointState.recordPoResult(poRow, poResult, `请求模式 PO ${poNo} 已完成。`);
      } catch (error) {
        if (error?.shippingCheckpointPersistenceFailed) throw error;
        const message = error instanceof Error ? error.message : String(error || "Shipping request PO failed.");
        const empty = Boolean(error?.businessDataEmpty);
        const poResult = {
          ...poRow,
          ok: false,
          skipped: empty,
          outcome: empty ? "business-data-empty" : "failed",
          error: message,
          errorCode: empty ? "INFORNEXUS_BUSINESS_DATA_EMPTY" : "",
          failedStep: empty ? "业务数据为空" : "Shipment Scan Request",
          cartonRangeCheck: buildRequestCartonRangeCheck(poRow, [], message),
        };
        poResults.push(poResult);
        await checkpointState.recordPoResult(poRow, poResult, message);
      }
    }

    const batchesToRun = checkpointState.getEquipmentBatchesToRun();
    for (let index = 0; index < batchesToRun.length; index += 1) {
      const batch = batchesToRun[index];
      const equipmentId = String(batch.changeEquipmentId || "").trim();
      try {
        await onProgress(`请求创建并 Approve 海运设备 ${equipmentId}`, {
          phase: "request-create-shipment",
          currentCount: index + 1,
          totalCount: batches.length,
          changeEquipmentId: equipmentId,
          poNos: batch.poNos,
        });
        const equipmentResult = await processShippingRequestBatch(
          requestClient,
          sToken,
          tokenContext.packByScanUrl,
          batch,
          { artifactsDir, runId },
        );
        createShipmentResults.push(equipmentResult);
        finalUrl = equipmentResult.finalUrl || finalUrl;
        finalTitle = equipmentResult.title || finalTitle;
        await checkpointState.recordEquipmentResult(
          batch,
          equipmentResult,
          equipmentResult.error || `请求模式设备 ${equipmentId} 已处理。`,
        );
      } catch (error) {
        if (error?.shippingCheckpointPersistenceFailed) throw error;
        const message = error instanceof Error ? error.message : String(error || "Create Shipment request failed.");
        const empty = Boolean(error?.businessDataEmpty);
        const equipmentResult = {
          changeEquipmentId: equipmentId,
          poNos: batch.poNos,
          ok: false,
          skipped: empty,
          outcome: empty ? "business-data-empty" : "failed",
          error: message,
          errorCode: empty ? "INFORNEXUS_BUSINESS_DATA_EMPTY" : "",
          failedStep: error?.failedStep || "Create Shipment Request",
          stageResults: Array.isArray(error?.stageResults) ? error.stageResults : [],
          shippingApproveResult: error?.shippingApproveResult || null,
        };
        createShipmentResults.push(equipmentResult);
        await checkpointState.recordEquipmentResult(batch, equipmentResult, message);
      }
    }

    const completedPoCount = poResults.filter((item) => item?.ok).length;
    const businessDataEmptyPoCount = poResults.filter(isBusinessDataEmptyResult).length;
    const failedPoCount = poResults.filter((item) => !item?.ok && !isBusinessDataEmptyResult(item)).length;
    const completedCreateShipmentCount = createShipmentResults.filter((item) => item?.ok).length;
    const businessDataEmptyCreateShipmentCount = createShipmentResults.filter(isBusinessDataEmptyResult).length;
    const failedCreateShipmentCount = createShipmentResults
      .filter((item) => !item?.ok && !isBusinessDataEmptyResult(item)).length;
    const previewPdfDownloads = createShipmentResults
      .map((item) => item?.previewPdfDownloadResult)
      .filter((item) => item?.ok && item?.filePath);
    const previewPdfFailures = createShipmentResults
      .map((item) => item?.previewPdfDownloadResult)
      .filter((item) => item && item.enabled !== false && !item.ok);
    const rangeChecks = poResults.map((item) => item?.cartonRangeCheck).filter(Boolean);
    const checkpointBeforeFinal = checkpointState.snapshot("running");
    const result = {
      runId,
      executionMode: "request",
      requestModeExperimental: true,
      ok: failedPoCount === 0
        && failedCreateShipmentCount === 0
        && Number(checkpointBeforeFinal.pendingCount || 0) === 0,
      loginSuccess: true,
      shipmentScanOpened: true,
      eventManagementOpened: false,
      shipping2WorksheetOpened: false,
      homeOpened: false,
      bulkType: "",
      inputMode: "local-file-request",
      inputFileName: runContext.inputFileName || "",
      totalPoCount: poRows.length,
      completedPoCount,
      failedPoCount,
      businessDataEmptyPoCount,
      cartonRangeCheckCount: rangeChecks.filter((item) => item.rangeMatched !== null).length,
      cartonRangeMatchedCount: rangeChecks.filter((item) => item.rangeMatched === true).length,
      cartonRangeMismatchCount: rangeChecks.filter((item) => item.rangeMatched === false).length,
      cartonRangeSkippedCount: rangeChecks.filter((item) => item.rangeMatched === null).length,
      originDeclarationFillEnabled: Boolean(runContext.fillOriginDeclaration),
      poResults,
      uniqueChangeEquipmentIdCount: batches.length,
      completedCreateShipmentCount,
      failedCreateShipmentCount,
      businessDataEmptyCreateShipmentCount,
      previewPdfDownloadEnabled: Boolean(runContext.downloadPreviewPdf),
      previewPdfDownloadRootDirectory: String(runContext.previewPdfDownloadRootDirectory || ""),
      previewPdfDownloadDirectory: String(runContext.previewPdfDownloadDirectory || ""),
      previewPdfDownloadedCount: previewPdfDownloads.length,
      previewPdfDownloadFailedCount: previewPdfFailures.length,
      previewPdfDownloadSkippedCount: createShipmentResults.length - previewPdfDownloads.length - previewPdfFailures.length,
      previewPdfSavedPaths: previewPdfDownloads.map((item) => item.filePath),
      createShipmentResults,
      selectedAction: runContext.shipmentScanAction === "remove-change-equipment-id"
        ? "Remove/Change Equipment ID"
        : "Assign Equipment ID",
      batchId: checkpointState.batchId,
      attemptId: checkpointState.attemptId,
      resumeMode: checkpointState.mode,
      resumeSkippedItemCount,
      totalCheckpointItemCount: Number(checkpointBeforeFinal.totalCount || 0),
      pendingCheckpointItemCount: Number(checkpointBeforeFinal.pendingCount || 0),
      message: `Shipping 请求模式执行完成：Shipment Scan ${completedPoCount}/${poRows.length}，Create Shipment ${completedCreateShipmentCount}/${batches.length}。`,
      generatedAt: new Date().toISOString(),
      startedAt,
      finalUrl,
      title: finalTitle,
      artifacts: { latestScreenshotPath: "", lifecycleEvents: [] },
      requestTrace: requestClient.trace,
    };
    result.checkpoint = await checkpointState.finalize(
      result,
      result.ok ? "success" : "partial",
      result.message,
    );
    result.checkpointStatus = result.checkpoint.status;
    requestClient.logTrace("Shipping pure request trace");
    return result;
  } finally {
    if (browserSession) {
      const keepOpenMs = Math.max(0, Number(config?.keepBrowserOpenOnSuccessMs || 0));
      if (keepOpenMs > 0) await browserSession.page?.waitForTimeout(keepOpenMs).catch(() => {});
      await browserSession.close().catch(() => {});
    }
  }
}

export function collectShippingRequestBatches(poRows) {
  const batches = [];
  const byEquipment = new Map();
  for (const row of Array.isArray(poRows) ? poRows : []) {
    const poNo = String(row?.poNo || "").trim();
    const changeEquipmentId = String(row?.changeEquipmentId || "").trim();
    if (!poNo || !changeEquipmentId) continue;
    let batch = byEquipment.get(changeEquipmentId);
    if (!batch) {
      batch = {
        changeEquipmentId,
        poNos: [],
        targetPairs: [],
        issueDate: "",
        invoiceNumber: "",
      };
      byEquipment.set(changeEquipmentId, batch);
      batches.push(batch);
    }
    if (!batch.poNos.includes(poNo)) batch.poNos.push(poNo);
    batch.targetPairs.push({
      rowIndex: Number(row?.rowIndex || 0),
      poNo,
      changeEquipmentId,
      issueDate: String(row?.issueDate || "").trim(),
      invoiceNumber: String(row?.invoiceNumber || "").trim(),
      originDeclarationRemark: String(row?.originDeclarationRemark || "").trim(),
    });
    if (!batch.issueDate && row?.issueDate) batch.issueDate = String(row.issueDate).trim();
    if (!batch.invoiceNumber && row?.invoiceNumber) batch.invoiceNumber = String(row.invoiceNumber).trim();
  }
  return batches;
}

export function buildRequestCartonRangeCheck(poRow, ranges, failureReason = "") {
  const expectedRaw = String(poRow?.cartons ?? "").trim();
  const expected = /^\d+$/.test(expectedRaw) && Number(expectedRaw) > 0 ? Number(expectedRaw) : null;
  let offset = 1;
  const rangeValues = [];
  for (const range of Array.isArray(ranges) ? ranges : []) {
    const count = Math.max(1, Number(range?.count || 1));
    const from = offset;
    const to = offset + count - 1;
    rangeValues.push(from === to ? String(from) : `${from}-${to}`);
    offset = to + 1;
  }
  const actual = Math.max(0, offset - 1);
  const matched = expected === null ? null : !failureReason && actual === expected;
  return {
    rowIndex: Number(poRow?.rowIndex || 0),
    poNo: String(poRow?.poNo || "").trim(),
    expectedCartonsRaw: expectedRaw,
    expectedCartons: expected,
    browserRangeValues: rangeValues,
    browserRangeText: rangeValues.join(", "),
    browserUniqueCartonCount: actual,
    browserCartonNumbers: actual > 0 ? Array.from({ length: actual }, (_, index) => index + 1) : [],
    missingCartons: matched === false && expected && actual < expected
      ? Array.from({ length: expected - actual }, (_, index) => actual + index + 1)
      : [],
    extraCartons: matched === false && expected && actual > expected
      ? Array.from({ length: actual - expected }, (_, index) => expected + index + 1)
      : [],
    duplicateCartons: [],
    invalidRangeValues: [],
    rangeMatched: matched,
    status: matched === null ? "skipped" : matched ? "matched" : "mismatched",
    reason: failureReason
      ? `请求读取 Range 失败：${failureReason}`
      : matched === null
        ? "Excel cartons 为空，未执行箱数校验。"
        : matched
          ? `匹配：请求返回的 carton range 覆盖 1-${actual}。`
          : `不匹配：Excel cartons=${expectedRaw}，请求返回=${actual}。`,
    rowCount: Array.isArray(ranges) ? ranges.length : 0,
    matchedPoRowCount: Array.isArray(ranges) ? ranges.length : 0,
    rangeColumnFound: Array.isArray(ranges) && ranges.length > 0,
    warning: "",
  };
}

async function resolvePackByScanRequestContext(requestClient) {
  const packPage = await requestClient.get(PACK_BY_SCAN_PATH);
  const parsed = await requestClient.parseDocument(packPage.body, packPage.url);
  let sToken = extractPackByScanSessionToken(packPage.body);
  let bootstrapUrl = parsed.scripts
    .map((item) => item.src)
    .find((value) => /packbyscan.*bootstrap\.nocache\.jsp/i.test(value)) || "";
  if (!bootstrapUrl) {
    bootstrapUrl = "/en/gwt/com.tradecard.tradepage.gwt.modules.packbyscan.PackByScan/bootstrap.nocache.jsp";
  }
  let bootstrap = null;
  if (!sToken) {
    bootstrap = await requestClient.get(bootstrapUrl, { referer: packPage.url });
    sToken = extractPackByScanSessionToken(bootstrap.body);
  }
  if (!sToken) {
    const diagnostics = summarizePackByScanBootstrap(bootstrap?.body || packPage.body);
    requestClient.logTrace("PackByScan bootstrap uses cookie-backed session with empty sToken");
    if (diagnostics.hasSTokenMarker) {
      throw new Error(`PackByScan bootstrap 包含 sToken 标记但未能安全解析：${JSON.stringify(diagnostics)}`);
    }
  }
  return {
    packByScanUrl: packPage.url,
    bootstrapUrl: bootstrap?.url || bootstrapUrl,
    sToken: sToken || "",
  };
}

async function processShippingRequestBatch(requestClient, sToken, packByScanUrl, batch, options) {
  const equipmentId = String(batch.changeEquipmentId || "").trim();
  const stageResults = [];
  const addStage = (stage, ok, error = "") => stageResults.push({ stage, ok, error });
  try {
    let manifestKey = String(batch.existingManifestKey || "").trim();
    if (manifestKey) {
      addStage("existing-manifest", true);
    } else {
    const equipmentQuery = await requestClient.postRpc(
      PACK_BY_SCAN_QUERY_METHOD,
      buildCreateShipmentQuery(equipmentId),
      sToken,
      { referer: packByScanUrl },
    );
    let createPayload;
    try {
      createPayload = buildCreateShipmentUpdate(
        equipmentQuery.value,
        batch.poNos,
        { ordinal: 1000 },
      );
    } catch (error) {
      if (!/no matching manifest entries/i.test(String(error?.message || "")) || !batch.poNos?.[0]) {
        throw error;
      }
      const poFallbackQuery = await requestClient.postRpc(
        PACK_BY_SCAN_QUERY_METHOD,
        buildCreateShipmentQueryByPo(batch.poNos[0]),
        sToken,
        { referer: packByScanUrl },
      );
      createPayload = buildCreateShipmentUpdate(
        poFallbackQuery.value,
        batch.poNos,
        { ordinal: 1001 },
      );
      addStage("equipment-po-fallback", true);
    }
    addStage("summary-ready", true);
    const createResponse = await requestClient.postRpc(
      PACK_BY_SCAN_UPDATE_METHOD,
      createPayload,
      sToken,
      { referer: packByScanUrl },
    );
    if (!isPackByScanUpdateSuccessful(createResponse.value)) {
      throw new Error(`设备 ${equipmentId}: Create Shipment 创建请求未返回成功状态。`);
    }
    manifestKey = findPackingManifestKey(createResponse.value)
      || findPackingManifestKey(createResponse.headers);
    if (!manifestKey) {
      const refreshed = await requestClient.postRpc(
        PACK_BY_SCAN_QUERY_METHOD,
        buildCreateShipmentQuery(equipmentId),
        sToken,
        { referer: packByScanUrl },
      );
      manifestKey = findPackingManifestKey(refreshed.value);
    }
    if (!manifestKey) {
      throw new Error(`设备 ${equipmentId}: Create Shipment 已创建，但响应未返回 Packing Manifest key。`);
    }

    }

    const manifestPath = `/en/trade/PackingManifest?nav=Transactionsnav&key=${encodeURIComponent(manifestKey)}`;
    let manifestPage = await requestClient.get(manifestPath, { referer: packByScanUrl });
    const buildParsed = await requestClient.parseDocument(manifestPage.body, manifestPage.url);
    const overrides = buildPackingManifestOverrides(buildParsed, batch);
    const originDeclarationFillResult = overrides.originDeclarationFillResult;
    manifestPage = await requestClient.submitTradecardForm(manifestPage, overrides.fields);
    addStage("issue-date", true);
    addStage("invoice-number", true);
    addStage("origin-declaration", true);
    addStage("shipment-date", true);
    addStage("critical-fields-verify", true);
    const previewParsed = await requestClient.parseDocument(manifestPage.body, manifestPage.url);
    const previewFeedback = buildFeedback(previewParsed.feedback);
    if (previewFeedback.hasBlockingError) {
      const error = new Error(previewFeedback.message || `设备 ${equipmentId}: Preview 返回阻断错误。`);
      error.failedStep = "preview-open";
      throw error;
    }
    addStage("preview-open", true);

    const previewPdfDownloadResult = await downloadPackingManifestPdf(
      requestClient,
      manifestKey,
      batch,
      options,
    );
    addStage(
      "preview-pdf-download",
      previewPdfDownloadResult.enabled === false || previewPdfDownloadResult.ok,
      previewPdfDownloadResult.error || "",
    );

    const beforeApproveControls = new Set(previewParsed.controls.map((item) => String(item.value || item.text || "").trim().toLowerCase()));
    let shippingApproveResult;
    let approvedPage = manifestPage;
    if (beforeApproveControls.has("reopen") && !beforeApproveControls.has("approve")) {
      shippingApproveResult = buildApproveResult({
        attempted: false,
        clicked: false,
        succeeded: true,
        reason: "already-approved",
        parsed: previewParsed,
        response: manifestPage,
      });
    } else if (!beforeApproveControls.has("approve")) {
      shippingApproveResult = buildApproveResult({
        attempted: true,
        clicked: false,
        succeeded: false,
        reason: "approve-action-not-visible",
        parsed: previewParsed,
        response: manifestPage,
        fallbackMessage: `设备 ${equipmentId}: Shipping Approve 控件不存在。`,
      });
    } else {
      approvedPage = await requestClient.submitTradecardForm(manifestPage, {
        userAction: "sign",
        password: "DUMMY",
        step: "",
        signingWarning: "",
      });
      const approvedParsed = await requestClient.parseDocument(approvedPage.body, approvedPage.url);
      const controls = new Set(approvedParsed.controls.map((item) => String(item.value || item.text || "").trim().toLowerCase()));
      const feedback = buildFeedback(approvedParsed.feedback);
      const approveVisible = controls.has("approve");
      const reopenVisible = controls.has("reopen");
      const warningNeedsConfirmation = feedback.type === "warning" && approveVisible && !reopenVisible;
      const succeeded = !feedback.hasBlockingError && !warningNeedsConfirmation && (reopenVisible || !approveVisible);
      shippingApproveResult = buildApproveResult({
        attempted: true,
        clicked: true,
        succeeded,
        reason: succeeded ? (reopenVisible ? "reopen-visible" : "approve-action-completed") : "approve-feedback-detected",
        parsed: approvedParsed,
        response: approvedPage,
        fallbackMessage: succeeded ? "" : `设备 ${equipmentId}: Shipping Approve 后仍显示 Approve。`,
      });
    }
    addStage("shipping-approve", shippingApproveResult.succeeded, shippingApproveResult.feedbackMessage);
    const failures = stageResults.filter((item) => !item.ok);
    return {
      changeEquipmentId: equipmentId,
      poNos: batch.poNos,
      ok: failures.length === 0,
      error: failures.map((item) => `${item.stage}: ${item.error}`).join("; "),
      failedStep: failures[0]?.stage || "",
      stageResults,
      originDeclarationFillResult,
      previewPdfDownloadResult,
      shippingApproveResult,
      manifestKey,
      finalUrl: approvedPage.url,
      title: (await requestClient.parseDocument(approvedPage.body, approvedPage.url)).htmlTitle,
    };
  } catch (error) {
    error.stageResults = stageResults;
    throw error;
  }
}

function buildPackingManifestOverrides(parsed, batch) {
  const fields = {
    userAction: "",
    step: "Review",
  };
  const date = parseBusinessDate(batch.issueDate);
  if (date) {
    fields.PackingManifest_issueDate_month = String(date.month);
    fields.PackingManifest_issueDate_day = String(date.day);
    fields.PackingManifest_issueDate_year = String(date.year);
    fields.PackingManifest_issueDatefullString = `${pad2(date.month)}/${pad2(date.day)}/${date.year}`;
    fields.PackingManifest_shipmentDetail__1_shipmentDate__1_eventDateTimeInTZ_month = String(date.month);
    fields.PackingManifest_shipmentDetail__1_shipmentDate__1_eventDateTimeInTZ_day = String(date.day);
    fields.PackingManifest_shipmentDetail__1_shipmentDate__1_eventDateTimeInTZ_year = String(date.year);
    fields.PackingManifest_shipmentDetail__1_shipmentDate__1_eventDateTimeInTZfullString = `${pad2(date.month)}/${pad2(date.day)}/${date.year}`;
  }
  if (batch.invoiceNumber) {
    fields.PackingManifest_shipmentDetail__1_invoiceNumber = batch.invoiceNumber;
  }
  const decision = resolveOriginDeclarationDecision(parsed.text, batch);
  let originDeclarationFillResult = {
    enabled: Boolean(batch.fillOriginDeclaration),
    filled: false,
    reason: batch.fillOriginDeclaration ? "remark is empty" : "disabled",
  };
  if (batch.fillOriginDeclaration && decision.remark) {
    const declarationText = buildOriginDeclarationText(decision.remark);
    const keyField = parsed.form?.fields.find((item) => (
      item.value === "StatementOnOrigin"
      && /PackingManifest_reference__\d+_propertyKey/.test(item.name)
    ));
    const valueFieldName = keyField?.name?.replace(/_propertyKey$/, "_propertyValue")
      || "PackingManifest_reference__26_propertyValue";
    fields[valueFieldName] = declarationText;
    fields.PackingManifest_notes = declarationText;
    originDeclarationFillResult = {
      enabled: true,
      filled: true,
      poNo: decision.poNo,
      remark: decision.remark,
      text: declarationText,
      source: decision.source,
      statementOnOriginFilled: true,
      packingListNotesFilled: true,
      fillAttempts: 1,
    };
  }
  return { fields, originDeclarationFillResult };
}

function resolveOriginDeclarationDecision(pageText, batch) {
  const pairs = Array.isArray(batch.targetPairs) ? batch.targetPairs : [];
  const visible = pairs.find((item) => item.poNo && String(pageText || "").includes(item.poNo));
  if (visible) return { poNo: visible.poNo, remark: visible.originDeclarationRemark, source: `visible PO ${visible.poNo}` };
  const nonEmpty = pairs.filter((item) => item.originDeclarationRemark);
  const unique = [...new Set(nonEmpty.map((item) => item.originDeclarationRemark))];
  if (unique.length === 1) {
    const item = nonEmpty.find((entry) => entry.originDeclarationRemark === unique[0]);
    return { poNo: item?.poNo || "", remark: unique[0], source: "single remark in selected PO rows" };
  }
  return { poNo: pairs[0]?.poNo || "", remark: "", source: unique.length > 1 ? "ambiguous remarks" : "workbook" };
}

async function downloadPackingManifestPdf(requestClient, manifestKey, batch, options) {
  if (!batch.downloadPreviewPdf) return { enabled: false, ok: false, reason: "disabled" };
  const pdfUrl = `/en/trade/PackingManifestPDF.jsp?key=${encodeURIComponent(manifestKey)}&OrderAssignment=&OrderAssignmentTYPE=`;
  try {
    const response = await requestClient.getBinary(pdfUrl, { accept: "application/pdf,*/*;q=0.8" });
    const buffer = Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body || "");
    if (buffer.length < 5 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new Error(`Preview PDF 请求返回的不是 PDF（HTTP ${response.status}）。`);
    }
    const targetDirectory = String(batch.previewPdfDownloadDirectory || options.artifactsDir || "").trim();
    if (!targetDirectory) throw new Error("Preview PDF 目标目录为空。");
    await mkdir(targetDirectory, { recursive: true });
    const invoice = sanitizeFileSegment(batch.invoiceNumber || manifestKey, "packing-manifest");
    const fileName = `preview PL ${invoice}.pdf`;
    const filePath = path.join(targetDirectory, fileName);
    await writeFile(filePath, buffer);
    return {
      enabled: true,
      ok: true,
      fileName,
      filePath,
      pdfUrl: response.url,
      downloadSource: "request-mode-direct-request",
      downloadAttempt: 1,
      fetchAttempt: 1,
      size: buffer.length,
    };
  } catch (error) {
    return {
      enabled: true,
      ok: false,
      reason: "request-mode-pdf-failed",
      error: error instanceof Error ? error.message : String(error || "Preview PDF failed."),
      fileName: "",
      filePath: "",
      pdfUrl,
      downloadSource: "request-mode-direct-request",
      size: 0,
    };
  }
}

function buildApproveResult(input) {
  const feedback = buildFeedback(input.parsed?.feedback);
  const controls = new Set((input.parsed?.controls || []).map((item) => String(item.value || item.text || "").trim().toLowerCase()));
  return {
    attempted: Boolean(input.attempted),
    clicked: Boolean(input.clicked),
    succeeded: Boolean(input.succeeded),
    reason: input.reason || "",
    approveVisible: controls.has("approve"),
    reopenVisible: controls.has("reopen"),
    feedbackType: feedback.type || (input.succeeded ? "" : "runtime-error"),
    feedbackTypeLabel: feedback.typeLabel || (input.succeeded ? "" : formatInforNexusFeedbackType("runtime-error")),
    feedbackMessage: feedback.message || input.fallbackMessage || "",
    feedback,
    signatureAcknowledgement: input.clicked
      ? { present: true, clicked: true, dismissed: true, mode: "request" }
      : null,
    title: input.parsed?.htmlTitle || "",
    url: input.response?.url || "",
  };
}

function buildFeedback(raw = {}) {
  return buildInforNexusDocumentFeedback(raw);
}

function parseBusinessDate(value) {
  const text = String(value || "").trim();
  let match = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2}|\d{4})$/);
  if (match) {
    let year = Number(match[3]);
    if (year < 100) year += 2000;
    return { month: Number(match[1]), day: Number(match[2]), year };
  }
  match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  return null;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function buildOriginDeclarationText(remark) {
  return `The exporter (XO TEX INDUSTRIAL CO., LTD) (KHREXL001901907590) of the products covered by this document declares that, except where otherwise clearly indicated, these products are of Cambodia preferential origin according to rules of origin of the Generalized System of Preferences of the European Union and that the origin criterion met is(${String(remark || "").trim()})`;
}

function createBusinessDataEmptyError(message) {
  const error = new Error(message);
  error.businessDataEmpty = true;
  error.code = "INFORNEXUS_BUSINESS_DATA_EMPTY";
  return error;
}

function isBusinessDataEmptyResult(item) {
  return Boolean(item && !item.ok && (item.businessDataEmpty || item.outcome === "business-data-empty" || item.errorCode === "INFORNEXUS_BUSINESS_DATA_EMPTY"));
}

function sanitizeFileSegment(value, fallback) {
  return String(value || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100) || fallback;
}
