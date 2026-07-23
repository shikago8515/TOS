import path from "node:path";

const SAMPLE_AUTOMATION_BADGE_TITLE = "样品自动化";
const SAMPLE_SHIPMENT_SCAN_ACTION = "Assign Equipment ID";
const SAMPLE_ARTIFACT_PREFIX = "sample-automation";
const BUSINESS_DATA_EMPTY_CODE = "INFORNEXUS_BUSINESS_DATA_EMPTY";

export async function runSampleAutomationCoreWorkflow(request, deps) {
  const {
    artifactsDir,
    browserEngines,
    buildVisibleBrowserLaunchOptions,
    config,
  } = deps;
  const engine = browserEngines?.[config.browser] || browserEngines?.chromium;
  if (!engine) {
    const error = new Error("样品自动化无法打开浏览器：未找到可用 Playwright 浏览器引擎。");
    error.statusCode = 500;
    throw error;
  }

  const launchOptions = {
    slowMo: config.slowMo,
    ...config.launchOptions,
    headless: Boolean(request.headless),
  };
  const browserLaunchOptions = buildVisibleBrowserLaunchOptions(launchOptions, config.browser);
  const runId = String(request.runId || `sample-${Date.now()}`);
  const poRows = Array.isArray(request.poRows) ? request.poRows : [];
  const inputFileName = String(request.inputFileName || "");
  const downloadPreviewPdf = Boolean(request.downloadPreviewPdf);
  const previewPdfDownloadRootDirectory = String(request.previewPdfDownloadRootDirectory || "").trim();
  const previewPdfDownloadDirectory = String(request.previewPdfDownloadDirectory || "").trim();
  const poResults = [];
  const createShipmentResults = [];
  let createShipmentBatches = [];
  let createShipmentEquipmentIds = [];
  let browser = null;
  let context = null;
  let page = null;
  let lifecycle = null;
  let latestScreenshotPath = "";
  const startedAt = new Date().toISOString();

  const showRunBadge = async (message, details = {}) => {
    const badgeDetails = {
      phase: "sample-automation",
      inputFileName,
      totalCount: poRows.length,
      selectedAction: SAMPLE_SHIPMENT_SCAN_ACTION,
      ...details,
    };
    const progress = deps.buildAutomationProgress(message, badgeDetails);
    deps.updateActiveRun(runId, {
      phase: badgeDetails.phase,
      statusMessage: String(message || ""),
      currentCount: Number(badgeDetails.currentCount || 0),
      completedCount: Number(badgeDetails.completedCount || 0),
      failedCount: Number(badgeDetails.failedCount || 0),
      totalCount: Number(badgeDetails.totalCount || 0),
      poNo: String(badgeDetails.poNo || ""),
      changeEquipmentId: String(badgeDetails.changeEquipmentId || ""),
      progress,
    });
    return deps.showAutomationBadge(page, {
      title: SAMPLE_AUTOMATION_BADGE_TITLE,
      message,
      details: badgeDetails,
      progress,
    });
  };

  try {
    if (deps.canUseInforNexusExtensionLaunch(config.browser, browserLaunchOptions)) {
      const persistentLaunchOptions = {
        ...browserLaunchOptions,
        args: deps.addInforNexusExtensionArgs(browserLaunchOptions.args),
        ignoreDefaultArgs: deps.mergeIgnoreDefaultArgs(browserLaunchOptions.ignoreDefaultArgs, [
          "--disable-extensions",
        ]),
        viewport: null,
      };
      context = await engine.launchPersistentContext(
        deps.resolveInforNexusBrowserProfileDir(runId),
        persistentLaunchOptions,
      );
      browser = context.browser();
      page = context.pages()[0] || await context.newPage();
      deps.log("Loaded Infor Nexus browser extension for sample automation.", {
        extensionId: deps.inforNexusExtensionId,
        extensionPath: config.inforNexusExtensionPath,
        nativeHostRegistered: deps.collectInforNexusNativeHostRegistrations().some((item) => item.registered),
      });
    } else {
      browser = await engine.launch(browserLaunchOptions);
      context = await browser.newContext({
        viewport: null,
      });
      page = await context.newPage();
    }

    lifecycle = deps.trackBrowserLifecycle(page, context, browser);
    page.setDefaultTimeout(config.navigationTimeoutMs);
    page.setDefaultNavigationTimeout(config.navigationTimeoutMs);

    await showRunBadge("正在打开 Infor Nexus 登录页", {
      phase: "open-login",
    });
    await page.goto(config.loginUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.navigationTimeoutMs,
    });
    await showRunBadge("正在确认 Infor Nexus 登录状态", {
      phase: "login",
    });
    await deps.ensureLoggedIn(page, request.credentials);
    await showRunBadge("登录完成，正在打开样品业务页面", {
      phase: "logged-in",
    });
    await page.waitForTimeout(config.postLoginWaitMs);
    await deps.dismissBrowserPasswordManagerPrompt(page);

    await showRunBadge("正在打开 Print-Scan-Ship / Shipment Scan", {
      phase: "open-shipment-scan",
    });
    await deps.clickLocator(page.locator("#navmenu__applications"), "Applications");
    await deps.clickLocator(
      page.locator("#navmenu__inprogressmanifestsprintscanship"),
      "Print-Scan-Ship",
    );
    await page.waitForURL(/\/en\/trade\/PackByScan/, { timeout: config.navigationTimeoutMs });
    await page.waitForTimeout(config.postLoginWaitMs);
    await showRunBadge("Shipment Scan 已打开", {
      phase: "shipment-scan-ready",
    });

    for (let index = 0; index < poRows.length; index += 1) {
      const poRow = poRows[index];
      const nextPoRow = poRows[index + 1] || null;
      try {
        await showRunBadge(`正在处理 Shipment Scan PO ${String(poRow?.poNo || "").trim()}`, {
          phase: "shipment-scan-po",
          currentCount: index + 1,
          totalCount: poRows.length,
          poNo: String(poRow?.poNo || "").trim(),
          changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
        });
        const shipmentResult = await deps.processShipmentPoRow(page, poRow, SAMPLE_SHIPMENT_SCAN_ACTION, {
          onRetry: async ({ nextAttempt, maxAttempts, stage }) => showRunBadge(
            `Shipment Scan PO ${String(poRow?.poNo || "").trim()} 页面无进展，正在重新查询（${nextAttempt}/${maxAttempts}）`,
            {
              phase: "shipment-scan-retry",
              currentCount: index + 1,
              totalCount: poRows.length,
              poNo: String(poRow?.poNo || "").trim(),
              changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
              retryAttempt: nextAttempt,
              failedStep: stage,
            },
          ),
        });
        poResults.push({
          ...poRow,
          ok: true,
          changeEquipmentApplyStatus: String(shipmentResult?.status || "applied"),
          shipmentScanAttemptCount: Number(shipmentResult?.attemptCount || 1),
          shipmentScanRecoveryCount: Number(shipmentResult?.recoveryCount || 0),
          cartonRangeCheck: shipmentResult?.cartonRangeCheck || deps.buildCartonRangeCheckForFailure(poRow, ""),
        });
        await deps.persistSamplePoCheckpoint?.(poResults[poResults.length - 1]);
        await showRunBadge(`Shipment Scan PO ${String(poRow?.poNo || "").trim()} 已完成`, {
          phase: "shipment-scan-po",
          currentCount: index + 1,
          totalCount: poRows.length,
          poNo: String(poRow?.poNo || "").trim(),
          changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
        });
        if (nextPoRow && !deps.hasPageLifecycleEnded(page, lifecycle)) {
          await deps.prepareForNextShipmentPoIteration(
            page,
            poRow.poNo,
            nextPoRow.poNo,
            SAMPLE_SHIPMENT_SCAN_ACTION,
          );
        }
      } catch (error) {
        const normalizedError = deps.normalizeRunError(
          error,
          page,
          lifecycle,
          `PO No ${String(poRow?.poNo || "").trim()}: 样品自动化执行 Shipment Scan 时浏览器页面不可用。`,
        );
        const failureReason = normalizedError.message;
        const businessDataEmpty = isBusinessDataEmptyError(normalizedError);
        poResults.push({
          ...poRow,
          ok: false,
          skipped: businessDataEmpty,
          outcome: businessDataEmpty ? "business-data-empty" : "failed",
          error: failureReason,
          errorCode: normalizedError.code || "",
          failedStep: deps.classifyPoFailureStep(failureReason),
          cartonRangeCheck: deps.buildCartonRangeCheckForFailure(poRow, failureReason),
        });
        await deps.persistSamplePoCheckpoint?.(poResults[poResults.length - 1]);
        deps.log(businessDataEmpty
          ? "Sample automation PO returned no business data; skipped and continuing."
          : "Sample automation PO failed; recorded and continuing.", {
          poNo: String(poRow?.poNo || "").trim(),
          error: failureReason,
          nextPoNo: String(nextPoRow?.poNo || "").trim(),
        });
        await showRunBadge(businessDataEmpty
          ? `Shipment Scan PO ${String(poRow?.poNo || "").trim()} 业务数据为空，已跳过并继续下一个 PO`
          : `Shipment Scan PO ${String(poRow?.poNo || "").trim()} 失败，已记录`, {
          phase: businessDataEmpty ? "business-empty" : "failed",
          currentCount: index + 1,
          totalCount: poRows.length,
          poNo: String(poRow?.poNo || "").trim(),
          changeEquipmentId: String(poRow?.changeEquipmentId || "").trim(),
          failedStep: deps.classifyPoFailureStep(failureReason),
        });
        if (deps.hasPageLifecycleEnded(page, lifecycle) || deps.isClosedTargetError(error)) {
          throw normalizedError;
        }
        if (nextPoRow) {
          await deps.prepareForNextShipmentPoIteration(
            page,
            poRow.poNo,
            nextPoRow.poNo,
            SAMPLE_SHIPMENT_SCAN_ACTION,
          );
        }
      }
    }

    createShipmentBatches = deps.collectCreateShipmentBatches(poRows);
    createShipmentBatches.forEach((batch) => {
      batch.fillOriginDeclaration = false;
      batch.downloadPreviewPdf = downloadPreviewPdf;
      batch.previewPdfDownloadDirectory = previewPdfDownloadDirectory;
      batch.preferDirectPreviewPdfRequest = Boolean(downloadPreviewPdf);
    });
    createShipmentEquipmentIds = createShipmentBatches.map((batch) => batch.changeEquipmentId);
    deps.log("Prepared sample automation Create Shipment batches.", {
      batchCount: createShipmentBatches.length,
      targetPoCount: createShipmentBatches.reduce(
        (sum, batch) => sum + (Array.isArray(batch?.targetPairs) ? batch.targetPairs.length : 0),
        0,
      ),
      successfulPoCount: poResults.filter((item) => item?.ok).length,
      failedPoCount: poResults.filter((item) => !item?.ok).length,
      equipmentIds: createShipmentEquipmentIds,
    });

    for (let batchIndex = 0; batchIndex < createShipmentBatches.length; batchIndex += 1) {
      const createShipmentBatch = createShipmentBatches[batchIndex];
      const nextCreateShipmentBatch = createShipmentBatches[batchIndex + 1] || null;
      const changeEquipmentId = createShipmentBatch.changeEquipmentId;
      try {
        await showRunBadge(`正在 Create Shipment 设备 ${changeEquipmentId}`, {
          phase: "create-shipment",
          currentCount: batchIndex + 1,
          totalCount: createShipmentBatches.length,
          changeEquipmentId,
          poNos: createShipmentBatch.poNos,
        });
        const createShipmentResult = await deps.processCreateShipmentEquipmentId(page, createShipmentBatch, {
          onPreviewPdfProgress: (message, details = {}) => showRunBadge(message, {
            ...details,
            phase: "preview-pdf-download",
            currentCount: batchIndex + 1,
            totalCount: createShipmentBatches.length,
            changeEquipmentId,
            poNos: createShipmentBatch.poNos,
          }),
        });
        const createShipmentOk = createShipmentResult?.ok !== false;
        const createShipmentError = String(createShipmentResult?.error || "").trim();
        createShipmentResults.push({
          changeEquipmentId,
          poNos: createShipmentBatch.poNos,
          ok: createShipmentOk,
          error: createShipmentError,
          failedStep: createShipmentResult?.failedStep || "",
          stageResults: createShipmentResult?.stageResults || [],
          originDeclarationFillResult: createShipmentResult?.originDeclarationFillResult || null,
          previewPdfDownloadResult: createShipmentResult?.previewPdfDownloadResult || null,
        });
        await showRunBadge(
          createShipmentOk
            ? `Create Shipment 设备 ${changeEquipmentId} 已完成`
            : `Create Shipment 设备 ${changeEquipmentId} 后半段未全部完成，已继续执行到 PDF`, {
          phase: createShipmentOk ? "create-shipment" : "failed",
          currentCount: batchIndex + 1,
          totalCount: createShipmentBatches.length,
          changeEquipmentId,
          poNos: createShipmentBatch.poNos,
        });
      } catch (error) {
        const normalizedError = deps.normalizeRunError(
          error,
          page,
          lifecycle,
          `Change Equipment ID ${changeEquipmentId}: 样品自动化执行 Create Shipment 时浏览器页面不可用。`,
        );
        const failureReason = normalizedError.message;
        const businessDataEmpty = isBusinessDataEmptyError(normalizedError);
        createShipmentResults.push({
          changeEquipmentId,
          poNos: createShipmentBatch.poNos,
          ok: false,
          skipped: businessDataEmpty,
          outcome: businessDataEmpty ? "business-data-empty" : "failed",
          error: failureReason,
          errorCode: normalizedError.code || "",
          failedStep: deps.classifyPoFailureStep(failureReason),
        });
        deps.log(businessDataEmpty
          ? "Sample automation Create Shipment returned no business data; skipped and continuing."
          : "Sample automation Create Shipment batch failed.", {
          changeEquipmentId,
          poNos: createShipmentBatch.poNos,
          error: failureReason,
        });
        await showRunBadge(businessDataEmpty
          ? `Create Shipment 设备 ${changeEquipmentId} 业务数据为空，已跳过并继续下一个设备`
          : `Create Shipment 设备 ${changeEquipmentId} 失败，已记录`, {
          phase: businessDataEmpty ? "business-empty" : "failed",
          currentCount: batchIndex + 1,
          totalCount: createShipmentBatches.length,
          changeEquipmentId,
          poNos: createShipmentBatch.poNos,
          failedStep: deps.classifyPoFailureStep(failureReason),
        });
        if (deps.hasPageLifecycleEnded(page, lifecycle) || deps.isClosedTargetError(error)) {
          throw normalizedError;
        }
      }

      if (nextCreateShipmentBatch && !deps.hasPageLifecycleEnded(page, lifecycle)) {
        await deps.reopenPrintScanShipForNextCreateShipmentBatch(
          page,
          createShipmentBatch,
          nextCreateShipmentBatch,
        );
      }
    }

    if (deps.hasPageLifecycleEnded(page, lifecycle)) {
      throw deps.normalizeRunError(
        new Error("样品自动化生成最终结果前浏览器页面不可用。"),
        page,
        lifecycle,
        "样品自动化生成最终结果前浏览器页面不可用。",
      );
    }

    latestScreenshotPath = path.join(
      artifactsDir,
      `${SAMPLE_ARTIFACT_PREFIX}-${runId}-success-${Date.now()}.png`,
    );
    await showRunBadge("样品自动化已完成，正在生成运行结果", {
      phase: "complete",
      completedCount: poResults.filter((item) => item.ok).length,
      failedCount: poResults.filter((item) => !item.ok).length,
      totalCount: poRows.length,
    });
    await page.screenshot({ path: latestScreenshotPath, fullPage: true });

    const result = await buildSampleAutomationResult({
      deps,
      downloadPreviewPdf,
      inputFileName,
      latestScreenshotPath,
      lifecycle,
      page,
      poRows,
      poResults,
      previewPdfDownloadDirectory,
      previewPdfDownloadRootDirectory,
      createShipmentEquipmentIds,
      createShipmentResults,
      runId,
    });
    if (config.keepBrowserOpenOnSuccessMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnSuccessMs).catch(() => {});
    }
    return result;
  } catch (error) {
    const normalizedError = deps.normalizeRunError(
      error,
      page,
      lifecycle,
      "样品自动化浏览器会话已中断。",
    );
    const failureMessage = normalizedError.message;
    if (page && !page.isClosed()) {
      await showRunBadge("样品自动化失败，已记录错误信息", {
        phase: normalizedError.code === BUSINESS_DATA_EMPTY_CODE ? "business-empty" : "failed",
      });
      latestScreenshotPath = path.join(
        artifactsDir,
        `${SAMPLE_ARTIFACT_PREFIX}-${runId}-error-${Date.now()}.png`,
      );
      await page.screenshot({ path: latestScreenshotPath, fullPage: true }).catch(() => {});
    }

    const result = await buildSampleAutomationResult({
      deps,
      downloadPreviewPdf,
      fallbackFailureMessage: failureMessage,
      inputFileName,
      latestScreenshotPath,
      lifecycle,
      page,
      poRows,
      poResults,
      previewPdfDownloadDirectory,
      previewPdfDownloadRootDirectory,
      createShipmentEquipmentIds,
      createShipmentResults,
      runId,
      forceFailure: true,
    });
    if (page && config.keepBrowserOpenOnErrorMs > 0) {
      await page.waitForTimeout(config.keepBrowserOpenOnErrorMs).catch(() => {});
    }
    return result;
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    deps.log("Sample automation run finished.", {
      startedAt,
      screenshot: latestScreenshotPath,
    });
  }
}

async function buildSampleAutomationResult(options) {
  const {
    deps,
    downloadPreviewPdf,
    fallbackFailureMessage = "",
    forceFailure = false,
    inputFileName,
    latestScreenshotPath,
    lifecycle,
    page,
    poRows,
    poResults,
    previewPdfDownloadDirectory,
    previewPdfDownloadRootDirectory,
    createShipmentEquipmentIds,
    createShipmentResults,
    runId,
  } = options;
  const completedPoCount = poResults.filter((item) => item.ok).length;
  const recordedFailedPoCount = poResults
    .filter((item) => !item.ok && !isBusinessDataEmptyResult(item))
    .length;
  const unprocessedPoCount = forceFailure ? Math.max(0, poRows.length - poResults.length) : 0;
  const failedPoCount = recordedFailedPoCount + unprocessedPoCount;
  const completedCreateShipmentCount = createShipmentResults.filter((item) => item.ok).length;
  const recordedFailedCreateShipmentCount = createShipmentResults
    .filter((item) => !item.ok && !isBusinessDataEmptyResult(item))
    .length;
  const unprocessedCreateShipmentCount = forceFailure
    ? Math.max(0, createShipmentEquipmentIds.length - createShipmentResults.length)
    : 0;
  const failedCreateShipmentCount = recordedFailedCreateShipmentCount + unprocessedCreateShipmentCount;
  const cartonRangeSummary = deps.summarizeCartonRangeChecks(poResults);
  const previewPdfDownloads = deps.collectCreateShipmentPreviewPdfDownloads(createShipmentResults);
  const previewPdfDownloadFailures = deps.collectCreateShipmentPreviewPdfFailures(createShipmentResults);
  const previewPdfDownloadSkippedCount = deps.countCreateShipmentPreviewPdfSkipped(createShipmentResults);

  const businessDataEmptyPoCount = deps.countBusinessDataEmptyResults(poResults);
  const businessDataEmptyCreateShipmentCount = deps.countBusinessDataEmptyResults(createShipmentResults);
  const baseMessage = deps.formatShippingAutomationResultMessage({
    totalPoCount: poRows.length,
    completedPoCount,
    failedPoCount,
    poResults: poResults.filter((item) => !isBusinessDataEmptyResult(item)),
    totalCreateShipmentCount: createShipmentEquipmentIds.length,
    completedCreateShipmentCount,
    failedCreateShipmentCount,
    createShipmentResults: createShipmentResults.filter((item) => !isBusinessDataEmptyResult(item)),
    fallbackFailureMessage,
  });
  const skippedSummary = [
    businessDataEmptyPoCount > 0
      ? `业务数据为空：已跳过 ${businessDataEmptyPoCount} 个 PO，并继续查询后续 PO`
      : "",
    businessDataEmptyCreateShipmentCount > 0
      ? `Create Shipment 业务数据为空：已跳过 ${businessDataEmptyCreateShipmentCount} 个设备，并继续处理后续设备`
      : "",
  ].filter(Boolean).join("；");

  return {
    runId,
    ok: !forceFailure && failedPoCount === 0 && failedCreateShipmentCount === 0,
    loginSuccess: !forceFailure,
    shipmentScanOpened: !forceFailure,
    inputMode: "sample-automation",
    inputFileName,
    totalPoCount: poRows.length,
    completedPoCount,
    failedPoCount,
    businessDataEmptyPoCount,
    cartonRangeCheckCount: cartonRangeSummary.checkedCount,
    cartonRangeMatchedCount: cartonRangeSummary.matchedCount,
    cartonRangeMismatchCount: cartonRangeSummary.mismatchCount,
    cartonRangeSkippedCount: cartonRangeSummary.skippedCount,
    originDeclarationFillEnabled: false,
    poResults,
    uniqueChangeEquipmentIdCount: createShipmentEquipmentIds.length,
    completedCreateShipmentCount,
    failedCreateShipmentCount,
    businessDataEmptyCreateShipmentCount,
    previewPdfDownloadEnabled: downloadPreviewPdf,
    previewPdfDownloadRootDirectory,
    previewPdfDownloadDirectory,
    previewPdfDownloadedCount: previewPdfDownloads.length,
    previewPdfDownloadFailedCount: previewPdfDownloadFailures.length,
    previewPdfDownloadSkippedCount,
    previewPdfSavedPaths: previewPdfDownloads.map((item) => item.filePath).filter(Boolean),
    createShipmentResults,
    selectedAction: SAMPLE_SHIPMENT_SCAN_ACTION,
    message: skippedSummary ? `${baseMessage} ${skippedSummary}。` : baseMessage,
    generatedAt: new Date().toISOString(),
    finalUrl: deps.safePageUrl(page),
    title: await deps.safePageTitle(page),
    artifacts: {
      latestScreenshotPath,
      lifecycleEvents: lifecycle?.events || [],
    },
  };
}

function isBusinessDataEmptyError(error) {
  return Boolean(error?.businessDataEmpty)
    || String(error?.code || "") === BUSINESS_DATA_EMPTY_CODE
    || isBusinessDataEmptyReason(error instanceof Error ? error.message : error);
}

function isBusinessDataEmptyResult(item) {
  if (!item || item.ok) return false;
  return String(item.errorCode || "") === BUSINESS_DATA_EMPTY_CODE
    || item.outcome === "business-data-empty"
    || isBusinessDataEmptyReason(item.failedStep || item.error || "");
}

function isBusinessDataEmptyReason(reason) {
  const normalizedReason = String(reason || "").toLowerCase();
  return normalizedReason.includes("业务数据为空")
    || normalizedReason.includes("business data empty")
    || normalizedReason.includes(BUSINESS_DATA_EMPTY_CODE.toLowerCase())
    || normalizedReason.includes("no shipment rows were loaded")
    || normalizedReason.includes("no create shipment rows were loaded");
}
