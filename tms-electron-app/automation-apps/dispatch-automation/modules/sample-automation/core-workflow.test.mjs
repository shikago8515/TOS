import assert from "node:assert/strict";
import test from "node:test";

import { runSampleAutomationCoreWorkflow } from "./core-workflow.mjs";

test("sample core owns the VENT baseline Shipment Scan and Create Shipment sequence", async () => {
  const observed = {
    batch: null,
    checkpoints: [],
    clickedLabels: [],
    shipmentAction: "",
  };
  const deps = createDependencies({
    clickLocator: async (_locator, label) => {
      observed.clickedLabels.push(label);
    },
    processShipmentPoRow: async (_page, _poRow, action) => {
      observed.shipmentAction = action;
      return {
        attemptCount: 1,
        recoveryCount: 0,
        status: "applied",
        cartonRangeCheck: { checked: true, matched: true },
      };
    },
    collectCreateShipmentBatches: () => [{
      changeEquipmentId: "EQ-001",
      poNos: ["PO-001"],
      targetPairs: [{ poNo: "PO-001", changeEquipmentId: "EQ-001" }],
    }],
    processCreateShipmentEquipmentId: async (_page, batch) => {
      observed.batch = { ...batch };
      return {
        ok: true,
        previewPdfDownloadResult: {
          enabled: true,
          filePath: "D:\\Downloads\\InforNexus\\VENT\\preview.pdf",
          ok: true,
        },
      };
    },
    persistSamplePoCheckpoint: async (item) => {
      observed.checkpoints.push(item);
    },
  });

  const result = await runSampleAutomationCoreWorkflow(createRequest(), deps);

  assert.equal(result.ok, true);
  assert.equal(result.inputMode, "sample-automation");
  assert.equal(result.selectedAction, "Assign Equipment ID");
  assert.equal(result.completedPoCount, 1);
  assert.equal(result.completedCreateShipmentCount, 1);
  assert.equal(result.previewPdfDownloadedCount, 1);
  assert.deepEqual(observed.clickedLabels, ["Applications", "Print-Scan-Ship"]);
  assert.equal(observed.shipmentAction, "Assign Equipment ID");
  assert.equal(observed.batch?.fillOriginDeclaration, false);
  assert.equal(observed.batch?.downloadPreviewPdf, true);
  assert.equal(observed.batch?.preferDirectPreviewPdfRequest, true);
  assert.equal(observed.checkpoints.length, 1);
  assert.equal(observed.checkpoints[0]?.poNo, "PO-001");
  assert.equal(observed.checkpoints[0]?.ok, true);
  assert.equal(Object.hasOwn(result, "shipping2BulkType"), false);
});

test("sample core preserves the VENT baseline rule that empty business data is skipped", async () => {
  const businessEmptyError = new Error("PO No PO-001: 业务数据为空");
  businessEmptyError.code = "INFORNEXUS_BUSINESS_DATA_EMPTY";
  businessEmptyError.businessDataEmpty = true;
  const deps = createDependencies({
    processShipmentPoRow: async () => {
      throw businessEmptyError;
    },
    collectCreateShipmentBatches: () => [],
  });

  const result = await runSampleAutomationCoreWorkflow(createRequest(), deps);

  assert.equal(result.ok, true);
  assert.equal(result.failedPoCount, 0);
  assert.equal(result.businessDataEmptyPoCount, 1);
  assert.equal(result.poResults[0].outcome, "business-data-empty");
  assert.match(result.message, /已跳过 1 个 PO/);
});

function createRequest() {
  return {
    credentials: {
      username: "user",
      password: "password",
    },
    downloadPreviewPdf: true,
    headless: true,
    inputFileName: "vent-baseline.xlsx",
    poRows: [{
      poNo: "PO-001",
      changeEquipmentId: "EQ-001",
    }],
    previewPdfDownloadDirectory: "D:\\Downloads\\InforNexus\\VENT\\VENT 2026-7-22",
    previewPdfDownloadRootDirectory: "D:\\Downloads\\InforNexus\\VENT",
    runId: "sample-test-run",
  };
}

function createDependencies(overrides = {}) {
  const page = {
    goto: async () => {},
    isClosed: () => false,
    locator: (selector) => ({ selector }),
    screenshot: async () => {},
    setDefaultNavigationTimeout: () => {},
    setDefaultTimeout: () => {},
    waitForTimeout: async () => {},
    waitForURL: async () => {},
  };
  const context = {
    close: async () => {},
    newPage: async () => page,
  };
  const browser = {
    close: async () => {},
    newContext: async () => context,
  };
  const defaults = {
    addInforNexusExtensionArgs: (args) => args || [],
    artifactsDir: "D:\\temp\\sample-artifacts",
    browserEngines: {
      chromium: {
        launch: async () => browser,
      },
    },
    buildAutomationProgress: (message, details) => ({ message, ...details }),
    buildCartonRangeCheckForFailure: () => ({ checked: false, matched: false }),
    buildVisibleBrowserLaunchOptions: (options) => options,
    canUseInforNexusExtensionLaunch: () => false,
    classifyPoFailureStep: (reason) => String(reason || ""),
    clickLocator: async () => {},
    collectCreateShipmentBatches: () => [],
    collectCreateShipmentPreviewPdfDownloads: (rows) => rows
      .map((item) => item.previewPdfDownloadResult)
      .filter((item) => item?.ok && item?.filePath),
    collectCreateShipmentPreviewPdfFailures: (rows) => rows
      .map((item) => item.previewPdfDownloadResult)
      .filter((item) => item && item.enabled !== false && !item.ok),
    collectInforNexusNativeHostRegistrations: () => [],
    config: {
      browser: "chromium",
      headless: true,
      keepBrowserOpenOnErrorMs: 0,
      keepBrowserOpenOnSuccessMs: 0,
      launchOptions: {},
      loginUrl: "https://network.infornexus.com/",
      navigationTimeoutMs: 1000,
      postLoginWaitMs: 0,
      slowMo: 0,
    },
    countBusinessDataEmptyResults: (rows) => rows.filter((item) => item?.outcome === "business-data-empty").length,
    countCreateShipmentPreviewPdfSkipped: (rows) => rows.filter((item) => {
      const preview = item?.previewPdfDownloadResult;
      return !preview || preview.enabled === false || preview.reason === "disabled";
    }).length,
    dismissBrowserPasswordManagerPrompt: async () => {},
    ensureLoggedIn: async () => {},
    formatShippingAutomationResultMessage: () => "Shipping 自动化已完成。",
    hasPageLifecycleEnded: () => false,
    inforNexusExtensionId: "extension-id",
    isClosedTargetError: () => false,
    log: () => {},
    mergeIgnoreDefaultArgs: (current) => current || [],
    normalizeRunError: (error) => error,
    prepareForNextShipmentPoIteration: async () => {},
    processCreateShipmentEquipmentId: async () => ({ ok: true }),
    processShipmentPoRow: async () => ({ status: "applied" }),
    reopenPrintScanShipForNextCreateShipmentBatch: async () => {},
    resolveInforNexusBrowserProfileDir: () => "D:\\temp\\sample-profile",
    safePageTitle: async () => "Infor Nexus",
    safePageUrl: () => "https://network.infornexus.com/en/trade/PackByScan",
    showAutomationBadge: async () => {},
    summarizeCartonRangeChecks: (rows) => ({
      checkedCount: rows.length,
      matchedCount: rows.filter((item) => item.ok).length,
      mismatchCount: 0,
      skippedCount: rows.filter((item) => !item.ok).length,
    }),
    trackBrowserLifecycle: () => ({ events: [] }),
    updateActiveRun: () => {},
  };
  return {
    ...defaults,
    ...overrides,
  };
}
