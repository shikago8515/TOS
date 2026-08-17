import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  assertRequestedTcInvAdjustmentsApplied,
  createTcInvInvoiceWorkQueue,
  detectTransientTcInvInvoiceFailure,
  readPreviewApproveAction,
  requeueTransientTcInvInvoice,
  resolveTcInvPdfInvoiceNumber,
  resolveTcInvTransientRetryPolicy,
  runWithTcInvAdjustmentCatalogLock,
  runConcurrentTcInvInvoiceQueue,
  takeNextTcInvInvoiceWorkItem,
  waitForPreviewApproveAction,
} from "./workflow.mjs";

test("requires every requested XO charge type to be selected and read back before Preview", () => {
  const adjustments = {
    hasZaddPlusOtherCostAmount: true,
    zaddPlusOtherCostInputValue: "25.50",
    hasZdocAmount: true,
    zdocInputValue: "100.00",
    hasZeqsAmount: true,
    zeqsInputValue: "300.25",
  };
  const buildResult = {
    zadd: {
      actualAmount: "25.5",
      chargeSelected: true,
      reason: { code: "ZADD" },
      selectedLabel: "Charge",
      selectedValue: "Fee",
    },
    zdoc: {
      actualAmount: "100",
      chargeSelected: true,
      reason: { code: "ZDOC" },
      selectedLabel: "Charge",
      selectedValue: "Fee",
    },
    zeqs: {
      actualAmount: "300.250",
      chargeSelected: true,
      reason: { code: "ZEQS" },
      selectedLabel: "Charge",
      selectedValue: "Fee",
    },
  };

  assert.equal(assertRequestedTcInvAdjustmentsApplied(adjustments, buildResult), buildResult);
  assert.throws(
    () => assertRequestedTcInvAdjustmentsApplied(adjustments, { ...buildResult, zdoc: null }),
    /ZDOC.*was not applied/,
  );
  assert.throws(
    () => assertRequestedTcInvAdjustmentsApplied(adjustments, {
      ...buildResult,
      zadd: { ...buildResult.zadd, actualAmount: "" },
    }),
    /ZADD.*page contains empty/,
  );
});

test("serializes XO Reason Catalog selection across concurrent invoice workers", async () => {
  let activeCount = 0;
  let maxActiveCount = 0;
  const completed = [];

  await Promise.all(Array.from({ length: 6 }, (_, index) => (
    runWithTcInvAdjustmentCatalogLock(async () => {
      activeCount += 1;
      maxActiveCount = Math.max(maxActiveCount, activeCount);
      await new Promise((resolve) => setTimeout(resolve, 5));
      completed.push(index);
      activeCount -= 1;
    })
  )));

  assert.equal(maxActiveCount, 1);
  assert.equal(completed.length, 6);
});

function createLocator(visible, element = {}) {
  const readVisible = () => (typeof visible === "function" ? visible() : visible);
  return {
    first() {
      return this;
    },
    async isVisible() {
      return readVisible();
    },
    async evaluate() {
      return element;
    },
  };
}

function createPage(approveVisible) {
  const hidden = createLocator(false);
  const approve = createLocator(approveVisible, {
    tagName: "input",
    className: "styledActionButton",
    type: "button",
    value: "Approve",
  });
  return {
    locator() {
      return approve;
    },
    getByRole() {
      return hidden;
    },
    async waitForTimeout() {},
  };
}

test("records approve only when the real page action is visible", async () => {
  const visibleResult = await readPreviewApproveAction(createPage(true));
  assert.equal(visibleResult.becameApprove, true);
  assert.equal(visibleResult.visible, true);
  assert.equal(visibleResult.value, "Approve");

  const hiddenResult = await readPreviewApproveAction(createPage(false));
  assert.deepEqual(hiddenResult, {
    becameApprove: false,
    visible: false,
    source: "approve-action-not-visible",
  });

  const failedReadResult = await readPreviewApproveAction({
    locator() {
      throw new Error("page already closed");
    },
  });
  assert.deepEqual(failedReadResult, {
    becameApprove: false,
    visible: false,
    source: "approve-action-read-failed",
  });
});

test("waits for the Preview page to expose Approve after PDF download", async () => {
  let visibilityChecks = 0;
  const page = createPage(() => {
    visibilityChecks += 1;
    return visibilityChecks >= 3;
  });

  const result = await waitForPreviewApproveAction(page, {
    timeoutMs: 100,
    pollIntervalMs: 20,
  });

  assert.equal(result.becameApprove, true);
  assert.equal(result.visible, true);
  assert.ok(visibilityChecks >= 3);
});

test("detects the Infor Nexus Cloudflare 502 page as a transient invoice failure", async () => {
  const page = {
    url() {
      return "https://network.infornexus.com/en/trade/PageResolver?destination=CommercialInvoice";
    },
    async title() {
      return "network.infornexus.com | 502: Bad gateway";
    },
    async evaluate() {
      return "Bad gateway Error code 502 Browser Working Cloudflare Working Host Error";
    },
  };

  const result = await detectTransientTcInvInvoiceFailure(
    page,
    new Error("Build step link was not found after applying adjustment rows."),
    "open Invoice detail INV-502",
  );

  assert.equal(result.retryable, true);
  assert.equal(result.reason, "infor-nexus-gateway");
  assert.equal(result.statusCode, 502);
});

test("does not requeue a permanent invoice search miss", async () => {
  const result = await detectTransientTcInvInvoiceFailure(
    {
      url() {
        return "https://network.infornexus.com/en/trade/InvoicesView.jsp";
      },
      async title() {
        return "Invoices";
      },
      async evaluate() {
        return "There are no invoices at this time with the specified filters";
      },
    },
    new Error("Apply returned no invoices for the specified filters"),
    "search Invoice INV-MISSING",
  );

  assert.equal(result.retryable, false);
  assert.equal(result.reason, "non-retryable");
});

test("puts a transiently failed invoice behind unfinished invoices and retries it later", () => {
  const queue = createTcInvInvoiceWorkQueue(["INV-A", "INV-B"]);
  const first = takeNextTcInvInvoiceWorkItem(queue, 1000).workItem;
  assert.equal(first.invoiceNumber, "INV-A");

  const requeued = requeueTransientTcInvInvoice(
    queue,
    first,
    {
      retryable: true,
      reason: "infor-nexus-gateway",
      statusCode: 502,
      stage: "open Invoice detail INV-A",
      message: "Bad gateway",
      pageUrl: "https://network.infornexus.com/en/trade/PageResolver",
      pageTitle: "502: Bad gateway",
    },
    { maxRetries: 2, baseDelayMs: 5000, maxDelayMs: 30000 },
    1000,
  );

  assert.equal(requeued.requeued, true);
  assert.equal(requeued.event.pageUrl, "https://network.infornexus.com/en/trade/PageResolver");
  assert.equal(requeued.event.pageTitle, "502: Bad gateway");
  assert.deepEqual(queue.map((item) => item.invoiceNumber), ["INV-B", "INV-A"]);
  assert.equal(takeNextTcInvInvoiceWorkItem(queue, 1000).workItem.invoiceNumber, "INV-B");

  const waiting = takeNextTcInvInvoiceWorkItem(queue, 1000);
  assert.equal(waiting.workItem, null);
  assert.equal(waiting.waitMs, 5000);

  const retry = takeNextTcInvInvoiceWorkItem(queue, 6000).workItem;
  assert.equal(retry.invoiceNumber, "INV-A");
  assert.equal(retry.attemptNumber, 2);
  assert.equal(retry.retryHistory.length, 1);
});

test("stops requeueing after the configured transient retry limit", () => {
  const queue = [];
  const result = requeueTransientTcInvInvoice(
    queue,
    {
      invoiceIndex: 0,
      invoiceNumber: "INV-A",
      attemptNumber: 3,
      retryHistory: [],
    },
    { retryable: true, reason: "infor-nexus-gateway", statusCode: 502 },
    { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
    1000,
  );

  assert.equal(result.requeued, false);
  assert.equal(queue.length, 0);
});

test("processes independent invoices with at most three concurrent browser pages", async () => {
  const invoiceNumbers = Array.from({ length: 12 }, (_, index) => `INV-${index + 1}`);
  const queue = createTcInvInvoiceWorkQueue(invoiceNumbers);
  const processedInvoiceResults = [];
  const transientRetryEvents = [];
  let activeCount = 0;
  let maxActiveCount = 0;
  let createdPageCount = 0;

  const createWorkerPage = () => ({
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
    isClosed() {
      return false;
    },
    async close() {},
    async waitForTimeout(waitMs) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    },
  });
  const mainPage = createWorkerPage();
  const context = {
    async newPage() {
      createdPageCount += 1;
      return createWorkerPage();
    },
  };

  const result = await runConcurrentTcInvInvoiceQueue({
    activeRun: { runId: "xo-concurrency-test" },
    artifactsDir: "",
    config: { navigationTimeoutMs: 1000 },
    context,
    downloadPreviewPdf: false,
    invoiceWorkQueue: queue,
    log() {},
    mainPage,
    previewPdfDownloadDirectory: "",
    processedInvoiceResults,
    processInvoiceWorkItem: async ({ workItem, workerIndex }) => {
      activeCount += 1;
      maxActiveCount = Math.max(maxActiveCount, activeCount);
      await new Promise((resolve) => setTimeout(resolve, 15));
      activeCount -= 1;
      return {
        ok: true,
        invoiceIndex: workItem.invoiceIndex,
        invoiceNumber: workItem.invoiceNumber,
        attemptCount: workItem.attemptNumber,
        retryCount: 0,
        retryHistory: [],
        recoveredAfterRetry: false,
        workerIndex,
      };
    },
    retryPolicy: {
      concurrency: 3,
      maxRetries: 2,
      baseDelayMs: 0,
      maxDelayMs: 0,
    },
    showTcInvBadge: async () => {},
    transientRetryEvents,
    workbook: {
      invoiceNumbers,
      poddDatesByInvoice: {},
    },
  });

  assert.equal(result.concurrency, 3);
  assert.equal(createdPageCount, 2);
  assert.equal(maxActiveCount, 3);
  assert.equal(processedInvoiceResults.length, 12);
  assert.equal(new Set(processedInvoiceResults.map((item) => item.invoiceNumber)).size, 12);
  assert.deepEqual(processedInvoiceResults.map((item) => item.invoiceNumber), invoiceNumbers);
  assert.equal(queue.length, 0);
});

test("uses one session-safe invoice worker in production", () => {
  assert.equal(resolveTcInvTransientRetryPolicy({}).concurrency, 1);
  assert.equal(resolveTcInvTransientRetryPolicy({ tcInvConcurrency: 99 }).concurrency, 1);
  assert.equal(resolveTcInvTransientRetryPolicy({ tcInvConcurrency: 3 }).concurrency, 1);
});

test("XO TC INV restores Classic View, retries PageResolver, and confirms empty searches", async () => {
  const source = await readFile(new URL("./workflow.mjs", import.meta.url), "utf8");

  assert.match(source, /ensureClassicInvoicesView\(page, config, log, runId\)/);
  assert.match(source, /waitForInvoiceDetailReady\(page, config\)/);
  assert.match(source, /TC_INV_DETAIL_PAGE_RESOLVER_MAX_RETRIES = 3/);
  assert.match(source, /连续 \$\{queryCount\} 次未找到 Invoice#/);
  assert.match(source, /confirming with a fresh query/);
});

test("uses the full XO TC INV number exposed by the PDF download", () => {
  assert.deepEqual(
    resolveTcInvPdfInvoiceNumber({
      fallbackInvoiceNumber: "17-07-1663",
      sources: ["attachment; filename*=UTF-8''TC_INV_17-07-26-1663.pdf"],
    }),
    {
      inputInvoiceNumber: "17-07-1663",
      invoiceNumber: "17-07-26-1663",
      corrected: true,
      sourceIndex: 0,
    },
  );
});
