import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  activateReasonCatalogLookup,
  applyAdjustmentRow,
  assertRequestedTcInvAdjustmentsApplied,
  chooseAdjustmentRowCandidate,
  clickReasonCodeInNamedPopupFromOpener,
  ensureClassicInvoicesView,
  fetchAndSaveTcInvPreviewPdf,
  findReasonCatalogContextPage,
  findVisibleReasonCodeControl,
  parseAdjustmentRowIndex,
  readPreviewApproveAction,
  resolveTcInvPdfInvoiceNumber,
} from "./workflow.mjs";

const workflowSource = readFileSync(new URL("./workflow.mjs", import.meta.url), "utf8");

test("TC INV confirms an empty Invoice search with a fresh query before failing", () => {
  assert.match(workflowSource, /TC_INV_INVOICE_SEARCH_CONFIRM_RETRIES = 1/);
  assert.match(workflowSource, /invoice search returned no result; confirming with a fresh query/);
  assert.match(workflowSource, /连续 \$\{queryCount\} 次未找到 Invoice#/);
});

function createLocator(visible) {
  const readVisible = () => (typeof visible === "function" ? visible() : visible);
  return {
    first() {
      return this;
    },
    nth(index) {
      return index === 0 ? this : createLocator(false);
    },
    async count() {
      return 1;
    },
    async isVisible() {
      return readVisible();
    },
  };
}

function createPage(approveVisible) {
  const hidden = createLocator(false);
  const approve = createLocator(approveVisible);
  return {
    locator() {
      return approve;
    },
    getByRole() {
      return hidden;
    },
  };
}

function createInvoicesViewCompatibilityPage({
  modernView = false,
  menuInitiallyOpen = false,
  hiddenTextDuplicate = false,
  normalClickSwitches = true,
  normalClickClosesMenu = false,
  semanticTarget = true,
  classicViewInChildFrame = false,
} = {}) {
  const state = {
    classicReady: !modernView,
    classicViewClicks: 0,
    classicViewDomClicks: 0,
    dropdownClicks: 0,
    menuOpen: menuInitiallyOpen,
    requestedSelectors: [],
    classicClickOptions: [],
  };

  const createStateLocator = (entries = []) => ({
    first() {
      return createStateLocator(entries.slice(0, 1));
    },
    last() {
      return createStateLocator(entries.slice(-1));
    },
    nth(index) {
      return createStateLocator(entries.slice(index, index + 1));
    },
    filter() {
      return this;
    },
    locator(selector) {
      if (!selector.startsWith("xpath=")) return this;
      return createStateLocator(entries.map((entry) => entry.parent || entry));
    },
    async count() {
      return entries.length;
    },
    async isVisible() {
      return entries[0]?.visible?.() === true;
    },
    async waitFor() {
      if (entries[0]?.visible?.() !== true) throw new Error("not visible");
    },
    async click(options = {}) {
      entries[0]?.click?.(options);
    },
    async scrollIntoViewIfNeeded() {},
    async evaluate() {
      entries[0]?.domClick?.();
    },
  });

  const classicInputEntry = {
    visible: () => state.classicReady,
  };
  const dropdownEntry = {
    visible: () => modernView && !state.classicReady,
    click: () => {
      state.dropdownClicks += 1;
      state.menuOpen = true;
    },
  };
  const classicViewActionEntry = {
    visible: () => modernView && !state.classicReady && state.menuOpen,
    click: (options) => {
      state.classicViewClicks += 1;
      state.classicClickOptions.push(options);
      if (normalClickSwitches || options.force) {
        state.classicReady = true;
        state.menuOpen = false;
      } else if (normalClickClosesMenu) {
        state.menuOpen = false;
      }
    },
    domClick: () => {
      state.classicViewDomClicks += 1;
      state.classicReady = true;
      state.menuOpen = false;
    },
  };
  const visibleTextEntry = {
    visible: classicViewActionEntry.visible,
    parent: classicViewActionEntry,
  };
  const hiddenTextEntry = {
    visible: () => false,
    parent: classicViewActionEntry,
  };

  const classicInput = createStateLocator([classicInputEntry]);
  const dropdown = createStateLocator([dropdownEntry]);
  const classicViewAction = createStateLocator([classicViewActionEntry]);
  const classicViewText = createStateLocator(hiddenTextDuplicate
    ? [visibleTextEntry, hiddenTextEntry]
    : [visibleTextEntry]);
  const empty = createStateLocator();

  const createSearchContext = (exposesClassicView) => ({
    getByRole(role, options) {
      assert.deepEqual(options, { name: "Go to Classic View", exact: true });
      return exposesClassicView && semanticTarget && role === "link" ? classicViewAction : empty;
    },
    getByText(text, options) {
      assert.equal(text, "Go to Classic View");
      assert.deepEqual(options, { exact: true });
      return exposesClassicView ? classicViewText : empty;
    },
    locator(selector) {
      if (selector.includes("[role='menuitem']")) {
        return exposesClassicView && semanticTarget ? classicViewAction : empty;
      }
      throw new Error(`Unexpected context locator: ${selector}`);
    },
  });
  const mainFrame = {};
  const childFrame = createSearchContext(classicViewInChildFrame);

  const page = {
    getByRole(role, options) {
      assert.deepEqual(options, { name: "Go to Classic View", exact: true });
      return !classicViewInChildFrame && semanticTarget && role === "link" ? classicViewAction : empty;
    },
    getByText(text, options) {
      assert.equal(text, "Go to Classic View");
      assert.deepEqual(options, { exact: true });
      return classicViewInChildFrame ? empty : classicViewText;
    },
    locator(selector) {
      state.requestedSelectors.push(selector);
      if (selector.includes("InProgressInvoicePageManagerinvoiceFilterInvoice")) return classicInput;
      if (selector.includes('use[href="#icon-dropdown"]')) return dropdown;
      if (selector.includes("[role='menuitem']")) {
        return !classicViewInChildFrame && semanticTarget ? classicViewAction : empty;
      }
      throw new Error(`Unexpected locator: ${selector}`);
    },
    url() {
      return "https://network.infornexus.com/en/trade/InvoicesView.jsp";
    },
    async waitForLoadState() {},
    async waitForNavigation() {},
    async waitForTimeout() {},
    frames() {
      return classicViewInChildFrame ? [mainFrame, childFrame] : [mainFrame];
    },
    mainFrame() {
      return mainFrame;
    },
  };

  return { page, state };
}

const classicViewConfig = {
  navigationTimeoutMs: 1000,
  postLoginWaitMs: 0,
};

test("leaves the normal Classic Invoices page unchanged", async () => {
  const { page, state } = createInvoicesViewCompatibilityPage();

  const result = await ensureClassicInvoicesView(page, classicViewConfig);

  assert.deepEqual(result, {
    detectedModernView: false,
    switched: false,
    mode: "classic-ready",
  });
  assert.equal(state.dropdownClicks, 0);
  assert.equal(state.classicViewClicks, 0);
});

test("opens the modern Invoices dropdown and selects Go to Classic View", async () => {
  const { page, state } = createInvoicesViewCompatibilityPage({ modernView: true });
  const logs = [];

  const result = await ensureClassicInvoicesView(page, classicViewConfig, (...args) => logs.push(args), "run-modern");

  assert.deepEqual(result, {
    detectedModernView: true,
    switched: true,
    mode: "classic-view-selected",
  });
  assert.equal(state.dropdownClicks, 1);
  assert.equal(state.classicViewClicks, 1);
  assert.equal(state.classicReady, true);
  assert.equal(state.classicClickOptions[0].noWaitAfter, true);
  assert.ok(state.requestedSelectors.some((selector) => selector.includes('use[href="#icon-dropdown"]')));
  assert.equal(logs.length, 2);
});

test("finds and activates Go to Classic View when the menu is rendered in a child frame", async () => {
  const { page, state } = createInvoicesViewCompatibilityPage({
    modernView: true,
    classicViewInChildFrame: true,
  });

  const result = await ensureClassicInvoicesView(page, classicViewConfig);

  assert.equal(result.switched, true);
  assert.equal(state.dropdownClicks, 1);
  assert.equal(state.classicViewClicks, 1);
  assert.equal(state.classicReady, true);
});

test("uses an already-open modern Invoices menu without toggling the dropdown", async () => {
  const { page, state } = createInvoicesViewCompatibilityPage({
    modernView: true,
    menuInitiallyOpen: true,
  });

  const result = await ensureClassicInvoicesView(page, classicViewConfig);

  assert.equal(result.switched, true);
  assert.equal(state.dropdownClicks, 0);
  assert.equal(state.classicViewClicks, 1);
});

test("chooses the visible exact text candidate and clicks its actionable parent", async () => {
  const { page, state } = createInvoicesViewCompatibilityPage({
    modernView: true,
    hiddenTextDuplicate: true,
    semanticTarget: false,
  });

  const result = await ensureClassicInvoicesView(page, classicViewConfig);

  assert.equal(result.switched, true);
  assert.equal(state.dropdownClicks, 1);
  assert.equal(state.classicViewClicks, 1);
  assert.equal(state.classicReady, true);
});

test("retries with a DOM click when a normal click does not switch to Classic View", async () => {
  const { page, state } = createInvoicesViewCompatibilityPage({
    modernView: true,
    normalClickSwitches: false,
    normalClickClosesMenu: true,
  });

  const result = await ensureClassicInvoicesView(page, classicViewConfig);

  assert.equal(result.switched, true);
  assert.equal(state.classicViewClicks, 1);
  assert.equal(state.classicViewDomClicks, 1);
  assert.equal(state.dropdownClicks, 2);
  assert.equal(state.classicReady, true);
});

test("keeps 500 random Classic and modern Invoices branches independent", async () => {
  let classicCount = 0;
  let switchedCount = 0;

  for (let index = 0; index < 500; index += 1) {
    const modernView = index % 5 === 0 || index % 11 === 0;
    const { page, state } = createInvoicesViewCompatibilityPage({ modernView });
    const result = await ensureClassicInvoicesView(page, classicViewConfig);

    if (modernView) {
      switchedCount += 1;
      assert.equal(result.switched, true);
      assert.equal(state.dropdownClicks, 1);
      assert.equal(state.classicViewClicks, 1);
    } else {
      classicCount += 1;
      assert.equal(result.switched, false);
      assert.equal(state.dropdownClicks, 0);
      assert.equal(state.classicViewClicks, 0);
    }
  }

  assert.equal(classicCount + switchedCount, 500);
  assert.equal(switchedCount, 136);
  assert.equal(classicCount, 364);
});

test("guards every Invoices navigation outcome with the optional Classic View switch", () => {
  const functionStart = workflowSource.indexOf("async function openInvoicesPage(");
  const functionEnd = workflowSource.indexOf("export async function ensureClassicInvoicesView(", functionStart);
  assert.ok(functionStart >= 0);
  assert.ok(functionEnd > functionStart);

  const functionSource = workflowSource.slice(functionStart, functionEnd);
  const switchCalls = functionSource.match(/await ensureClassicInvoicesView\(/g) || [];
  assert.equal(switchCalls.length, 4);
  assert.match(functionSource, /existing-modern-to-classic/);
  assert.match(functionSource, /applications-invoices-nav-classic-view/);
  assert.match(functionSource, /nav-click-classic-view/);
  assert.match(functionSource, /direct-url-classic-view/);
  assert.equal(
    (functionSource.match(/if \(isClassicViewSwitchError\(error\)\) throw error;/g) || []).length,
    2,
    "a failed Classic View switch must not fall through to a refresh of the same modern URL",
  );
});

test("does not use a full navigation timeout to decide whether Classic View worked", () => {
  const functionStart = workflowSource.indexOf("export async function ensureClassicInvoicesView(");
  const functionEnd = workflowSource.indexOf("function isInvoicesPageUrl(", functionStart);
  const functionSource = workflowSource.slice(functionStart, functionEnd);

  assert.doesNotMatch(functionSource, /waitForNavigation/);
  assert.match(functionSource, /CLASSIC_VIEW_SWITCH_WAIT_MS/);
  assert.match(functionSource, /role-link/);
  assert.match(functionSource, /resolveClickableParent/);
});

function createAdjustmentAmountPage(definitions) {
  const rows = new Map(definitions.map((definition) => [definition.rowIndex, {
    amount: "",
    applyAsLabel: "Charge",
    applyAsValue: "Fee",
    ...definition,
  }]));
  const hiddenLocator = {
    first() {
      return this;
    },
    async isVisible() {
      return false;
    },
    async waitFor() {
      throw new Error("hidden");
    },
  };

  const createSelectLocator = (row) => ({
    first() {
      return this;
    },
    async waitFor() {},
    async getAttribute(name) {
      return name === "name"
        ? `CommercialInvoice_adjustment__${row.rowIndex}_applyAs`
        : null;
    },
    async evaluate(callback) {
      return callback({
        options: [{ value: row.applyAsValue, textContent: row.applyAsLabel }],
        selectedIndex: 0,
        value: row.applyAsValue,
      });
    },
    async selectOption(option) {
      row.applyAsValue = option?.value || "Fee";
      row.applyAsLabel = option?.label || "Charge";
    },
    locator() {
      return hiddenLocator;
    },
  });

  const selectLocators = Array.from(rows.values(), createSelectLocator);
  const visibleSelects = {
    first() {
      return selectLocators[0] || hiddenLocator;
    },
    async count() {
      return selectLocators.length;
    },
    nth(index) {
      return selectLocators[index] || hiddenLocator;
    },
  };

  const page = {
    locator(selector) {
      if (selector.includes("_applyAs") && selector.endsWith(":visible")) {
        return visibleSelects;
      }

      const rowIndex = Number.parseInt(
        String(selector).match(/CommercialInvoice_adjustment__(\d+)_/)?.[1] || "-1",
        10,
      );
      const row = rows.get(rowIndex);
      if (!row) return hiddenLocator;

      if (selector.includes("_applyAs")) {
        return createSelectLocator(row);
      }
      if (selector.includes("_reason_code")) {
        return {
          first() {
            return this;
          },
          async inputValue() {
            return row.reasonCode || "";
          },
        };
      }
      if (selector.includes("_amount_value")) {
        return {
          first() {
            return this;
          },
          async waitFor() {},
          async scrollIntoViewIfNeeded() {},
          async focus() {},
          async fill(value) {
            row.amount = String(value);
          },
          async evaluate(callback) {
            return callback({
              blur() {},
              dispatchEvent() {},
            });
          },
          async inputValue() {
            return row.amount;
          },
        };
      }
      return hiddenLocator;
    },
    async evaluate(_callback, rowIndex) {
      const row = rows.get(rowIndex);
      return {
        code: row?.reasonCode || "",
        description: row?.reasonDescription || "",
      };
    },
  };

  return { page, rows };
}

test("records approve only when the real page action is visible", async () => {
  const visibleResult = await readPreviewApproveAction(createPage(true));
  assert.deepEqual(visibleResult, {
    becameApprove: true,
    visible: true,
    source: "approve-input",
  });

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

test("keeps PDF download ahead of the reporting-only approve read", () => {
  const functionStart = workflowSource.indexOf("async function clickPreviewValidateButton(");
  const functionEnd = workflowSource.indexOf(
    "export async function readPreviewApproveAction(",
    functionStart,
  );
  assert.ok(functionStart >= 0, "Validate workflow function must exist");
  assert.ok(functionEnd > functionStart, "Approve reader must follow the Validate workflow");

  const functionSource = workflowSource.slice(functionStart, functionEnd);
  const feedbackReadIndex = functionSource.indexOf(
    "feedback: await readInforNexusDocumentFeedback(page)",
  );
  const downloadIndex = functionSource.indexOf(
    "result.previewPdfDownloadResult = await downloadTcInvPreviewPdfAfterValidate(",
  );
  const approveReadIndex = functionSource.indexOf(
    "result.approveResult = await readPreviewApproveAction(page);",
  );

  assert.ok(feedbackReadIndex >= 0, "Validate must read the customer-page feedback table");
  assert.ok(downloadIndex > feedbackReadIndex, "feedback must be captured before a PDF failure can interrupt the result");
  assert.ok(
    approveReadIndex > downloadIndex,
    "Approve must be read only after the existing PDF download finishes",
  );
  assert.doesNotMatch(
    functionSource,
    /if\s*\([^)]*approveResult/,
    "Approve is report-only and must not gate download or workflow success",
  );
  assert.match(
    functionSource,
    /throw error;/,
    "the original download failure must still propagate",
  );
});

test("downloads an already-open Preview before rejecting requested fees that Build skipped", () => {
  const branchStart = workflowSource.indexOf("if (await isInvoicePreviewPage(page)) {");
  const branchEnd = workflowSource.indexOf("continue;", branchStart);
  assert.ok(branchStart >= 0);
  assert.ok(branchEnd > branchStart);

  const branchSource = workflowSource.slice(branchStart, branchEnd);
  const validateIndex = branchSource.indexOf("previewResult.validateResult = await clickPreviewValidateButton(");
  const feeGuardIndex = branchSource.indexOf(
    "assertRequestedTcInvAdjustmentsApplied(currentInvoiceAdjustments, buildAdjustmentResult);",
  );
  assert.ok(validateIndex >= 0, "the existing Preview Validate/PDF path must remain");
  assert.ok(feeGuardIndex > validateIndex, "the skipped-fee failure must be raised only after PDF handling");
});

test("reads 500 independent approve page states without leaking failures", async () => {
  let approvedCount = 0;
  let hiddenCount = 0;
  let readFailureCount = 0;

  for (let index = 0; index < 500; index += 1) {
    let result;
    if (index % 25 === 0) {
      result = await readPreviewApproveAction({
        locator() {
          throw new Error("simulated page close");
        },
      });
    } else {
      result = await readPreviewApproveAction(createPage(index % 2 === 0));
    }

    if (result.source === "approve-action-read-failed") {
      readFailureCount += 1;
      assert.equal(result.becameApprove, false);
    } else if (result.becameApprove) {
      approvedCount += 1;
    } else {
      hiddenCount += 1;
    }
  }

  assert.equal(approvedCount + hiddenCount + readFailureCount, 500);
  assert.equal(readFailureCount, 20);
  assert.equal(approvedCount, 240);
  assert.equal(hiddenCount, 240);
});

test("always starts TC INV charges from physical Adjustment row 2", () => {
  const candidates = [
    { ordinal: 0, rowIndex: 1 },
    { ordinal: 1, rowIndex: 2 },
    { ordinal: 2, rowIndex: 3 },
    { ordinal: 3, rowIndex: 4 },
  ];
  const usedRowIndexes = new Set();

  const zadd = chooseAdjustmentRowCandidate(candidates, 2, usedRowIndexes);
  assert.equal(zadd.rowIndex, 2);
  usedRowIndexes.add(zadd.rowIndex);

  const zdoc = chooseAdjustmentRowCandidate(candidates, 3, usedRowIndexes);
  assert.equal(zdoc.rowIndex, 3);
  usedRowIndexes.add(zdoc.rowIndex);

  const zeqs = chooseAdjustmentRowCandidate(candidates, 4, usedRowIndexes);
  assert.equal(zeqs.rowIndex, 4);
  assert.equal(usedRowIndexes.has(1), false, "reserved row 1 must never receive a TC INV charge");
  assert.equal(parseAdjustmentRowIndex("CommercialInvoice_adjustment__17_applyAs"), 17);
  assert.equal(parseAdjustmentRowIndex("unexpected-name"), null);
});

test("writes all three amounts into shifted visible DOM rows", async () => {
  const { page, rows } = createAdjustmentAmountPage([
    { rowIndex: 1, reasonCode: "" },
    { rowIndex: 5, reasonCode: "ZDOC" },
    { rowIndex: 9, reasonCode: "ZEQS" },
    { rowIndex: 13, reasonCode: "ZADD" },
  ]);
  const usedRowIndexes = new Set();
  const config = { navigationTimeoutMs: 1000 };

  const zadd = await applyAdjustmentRow(page, {
    amountInputValue: "125.50",
    reasonCode: "ZADD",
    rowIndex: 2,
    usedRowIndexes,
  }, config);
  const zdoc = await applyAdjustmentRow(page, {
    amountInputValue: "20.00",
    reasonCode: "ZDOC",
    rowIndex: 3,
    usedRowIndexes,
  }, config);
  const zeqs = await applyAdjustmentRow(page, {
    amountInputValue: "300.25",
    reasonCode: "ZEQS",
    rowIndex: 4,
    usedRowIndexes,
  }, config);

  assert.deepEqual([zadd.rowIndex, zdoc.rowIndex, zeqs.rowIndex], [13, 5, 9]);
  assert.equal(rows.get(1).amount, "", "reserved row 1 must remain unchanged");
  assert.equal(rows.get(13).amount, "125.50");
  assert.equal(rows.get(5).amount, "20.00");
  assert.equal(rows.get(9).amount, "300.25");
  assert.deepEqual(Array.from(usedRowIndexes), [13, 5, 9]);
});

test("selects Charge/Fee on a blank physical row 2 before writing its amount", async () => {
  const { page, rows } = createAdjustmentAmountPage([
    {
      rowIndex: 2,
      applyAsLabel: "",
      applyAsValue: "",
      reasonCode: "ZADD",
      reasonDescription: "Additional charge",
    },
  ]);

  const applied = await applyAdjustmentRow(page, {
    amountInputValue: "26.82",
    reasonCode: "ZADD",
    rowIndex: 2,
    usedRowIndexes: new Set(),
  }, { navigationTimeoutMs: 1000 });

  assert.equal(rows.get(2).applyAsValue, "Fee");
  assert.equal(rows.get(2).applyAsLabel, "Charge");
  assert.equal(rows.get(2).amount, "26.82");
  assert.equal(applied.chargeSelected, true);
});

test("rejects missing Charge categories or amounts and validates 500 complete fee results", () => {
  const adjustments = {
    hasZaddPlusOtherCostAmount: true,
    zaddPlusOtherCostInputValue: "26.82",
    hasZdocAmount: true,
    zdocInputValue: "100.00",
    hasZeqsAmount: false,
    zeqsInputValue: "",
  };
  const buildResult = {
    zadd: {
      actualAmount: "26.820",
      chargeSelected: true,
      reason: { code: "ZADD" },
      reasonCode: "ZADD",
      selectedLabel: "Charge",
      selectedValue: "Fee",
    },
    zdoc: {
      actualAmount: "100",
      chargeSelected: true,
      reason: { code: "ZDOC" },
      reasonCode: "ZDOC",
      selectedLabel: "Charge",
      selectedValue: "Fee",
    },
    zeqs: null,
  };

  for (let index = 0; index < 500; index += 1) {
    assert.equal(assertRequestedTcInvAdjustmentsApplied(adjustments, buildResult), buildResult);
  }

  assert.throws(
    () => assertRequestedTcInvAdjustmentsApplied(adjustments, { ...buildResult, zadd: null }),
    /ZADD.*was not applied/,
  );
  assert.throws(
    () => assertRequestedTcInvAdjustmentsApplied(adjustments, {
      ...buildResult,
      zadd: { ...buildResult.zadd, chargeSelected: false, selectedLabel: "", selectedValue: "" },
    }),
    /Apply As is not Charge\/Fee/,
  );
  assert.throws(
    () => assertRequestedTcInvAdjustmentsApplied(adjustments, {
      ...buildResult,
      zadd: { ...buildResult.zadd, actualAmount: "" },
    }),
    /page contains empty/,
  );
});

test("maps 500 shifted three-charge DOM layouts without row collisions", () => {
  for (let invoiceIndex = 0; invoiceIndex < 500; invoiceIndex += 1) {
    const offset = invoiceIndex % 11;
    const candidates = [
      { ordinal: 0, rowIndex: 1 },
      { ordinal: 1, rowIndex: offset + 2 },
      { ordinal: 2, rowIndex: offset + 6 },
      { ordinal: 3, rowIndex: offset + 11 },
    ];
    const usedRowIndexes = new Set();
    const selectedRows = [2, 3, 4].map((preferredRowIndex) => {
      const selected = chooseAdjustmentRowCandidate(candidates, preferredRowIndex, usedRowIndexes);
      assert.ok(selected, `Invoice ${invoiceIndex + 1} must have a writable charge row`);
      usedRowIndexes.add(selected.rowIndex);
      return selected.rowIndex;
    });

    assert.deepEqual(selectedRows, [offset + 2, offset + 6, offset + 11]);
    assert.equal(usedRowIndexes.size, 3);
    assert.equal(usedRowIndexes.has(1), false);
  }
});

test("reuses the row that already has the requested Reason and never overwrites another Reason", () => {
  const candidates = [
    { ordinal: 0, rowIndex: 2, existingReasonCode: "ZDOC" },
    { ordinal: 1, rowIndex: 3, existingReasonCode: "ZADD" },
    { ordinal: 2, rowIndex: 4, existingReasonCode: "" },
  ];

  assert.equal(
    chooseAdjustmentRowCandidate(candidates, 2, new Set(), "ZADD").rowIndex,
    3,
    "an idempotent retry must reuse the existing ZADD row",
  );
  assert.equal(
    chooseAdjustmentRowCandidate(candidates, 4, new Set(), "ZEQS").rowIndex,
    4,
    "a new Reason must use a blank row",
  );
  assert.equal(
    chooseAdjustmentRowCandidate(candidates.slice(0, 2), 4, new Set(), "ZEQS"),
    null,
    "occupied rows with other Reasons must not be overwritten",
  );
});

test("builds Adjustment ordinals from visible controls only", () => {
  assert.match(
    workflowSource,
    /const VISIBLE_ADJUSTMENT_APPLY_AS_SELECTOR = `\$\{ANY_ADJUSTMENT_APPLY_AS_SELECTOR\}:visible`;/,
  );
  const resolverStart = workflowSource.indexOf("export async function resolveAdjustmentRow(");
  const resolverEnd = workflowSource.indexOf("async function selectChargeApplyAs(", resolverStart);
  const resolverSource = workflowSource.slice(resolverStart, resolverEnd);
  assert.match(resolverSource, /page\.locator\(VISIBLE_ADJUSTMENT_APPLY_AS_SELECTOR\)/);
  assert.match(resolverSource, /applyAsSelect: visibleApplyAsSelect/);
  assert.doesNotMatch(resolverSource, /applyAsSelect\.isVisible/, "hidden controls must not shift business row ordinals");
});

test("never mistakes the row-clearing link for the Reason Catalog lookup", () => {
  const resolverStart = workflowSource.indexOf("async function resolveAdjustmentReasonLookup(");
  const resolverEnd = workflowSource.indexOf("async function finishInlineReasonSelection(", resolverStart);
  const resolverSource = workflowSource.slice(resolverStart, resolverEnd);

  assert.match(resolverSource, /ReasonCatalogPopUp/);
  assert.match(resolverSource, /visibleRowCatalogLink/);
  assert.doesNotMatch(
    resolverSource,
    /a\[href\*="CommercialInvoice_adjustment__/,
    "a link that merely mentions reason_code may be the destructive row reset action",
  );
  assert.doesNotMatch(
    resolverSource,
    /a\[href\*="reason" i\]/,
    "generic reason href matching is unsafe on the legacy Build form",
  );
});

test("keeps already-applied ZADD details when a later Adjustment fails", () => {
  assert.match(
    workflowSource,
    /error\.tcInvBuildAdjustmentResult = result;/,
    "the Build step must attach its partial row results to the error",
  );
  assert.match(
    workflowSource,
    /buildAdjustmentResult = buildResultFromError;/,
    "the per-Invoice result must retain the partial Build details",
  );
  assert.match(
    workflowSource,
    /error\.tcInvAdjustmentRowResult = \{/,
    "a Reason failure must retain the Charge selection and physical row details",
  );
  assert.match(
    workflowSource,
    /result\[partialReasonKey\] = partialAdjustment;/,
    "the partial row details must be copied into the per-Invoice result",
  );
});

test("falls back to the resolved Reason anchor when the Infor footer intercepts the click", async () => {
  let nativeClickCount = 0;
  let scrollOptions = null;
  const clickable = {
    click() {
      nativeClickCount += 1;
    },
  };
  const target = {
    closest() {
      return clickable;
    },
    scrollIntoView(options) {
      scrollOptions = options;
    },
  };
  const lookup = {
    async click() {
      throw new Error("#global-site-footer subtree intercepts pointer events");
    },
    async evaluate(callback) {
      return callback(target);
    },
  };

  const result = await activateReasonCatalogLookup(lookup, 50);

  assert.deepEqual(scrollOptions, {
    block: "center",
    inline: "nearest",
  });
  assert.equal(nativeClickCount, 1);
  assert.deepEqual(result, {
    activated: true,
    source: "dom-click-fallback",
  });
});

test("keeps the trusted Reason lookup click when the control is not covered", async () => {
  let playwrightClickCount = 0;
  let nativeClickCount = 0;
  const target = {
    closest() {
      return {
        click() {
          nativeClickCount += 1;
        },
      };
    },
    scrollIntoView() {},
  };
  const lookup = {
    async click(options) {
      assert.deepEqual(options, { timeout: 50 });
      playwrightClickCount += 1;
    },
    async evaluate(callback) {
      return callback(target);
    },
  };

  const result = await activateReasonCatalogLookup(lookup, 50);

  assert.equal(playwrightClickCount, 1);
  assert.equal(nativeClickCount, 0);
  assert.deepEqual(result, {
    activated: true,
    source: "playwright-click",
  });
});

test("keeps the inline Reason fast path while allowing a slow or reused popup", () => {
  const functionStart = workflowSource.indexOf("async function openReasonCatalogAndSelectCode(");
  const functionEnd = workflowSource.indexOf("async function resolveAdjustmentReasonLookup(", functionStart);
  assert.ok(functionStart >= 0, "Adjustment Reason selection function must exist");
  assert.ok(functionEnd > functionStart, "Adjustment Reason lookup resolver must follow selection");

  const functionSource = workflowSource.slice(functionStart, functionEnd);
  const inlineSelectionIndex = functionSource.indexOf("const selectedInline = popup");
  const popupResolutionIndex = functionSource.indexOf("let popup = await Promise.race([");
  assert.ok(inlineSelectionIndex >= 0, "inline modal selection must be attempted");
  assert.ok(
    popupResolutionIndex >= 0 && popupResolutionIndex < inlineSelectionIndex,
    "a newly opened legacy popup must be captured before checking the main page",
  );
  assert.match(functionSource, /context\.waitForEvent\("page"/);
  assert.match(functionSource, /waitForReasonCatalogContextPage\(/);
  assert.match(functionSource, /clickable\.click\(\)/, "the legacy Look link needs a DOM-click fallback");
  assert.equal(
    (functionSource.match(/await finishInlineReasonSelection\(/g) || []).length,
    4,
    "all inline, named-window, popup and page-fallback Reason branches must verify that the modal closed",
  );
  assert.ok(
    workflowSource.includes('img[alt="Look" i]'),
    "the real <img alt=Look> control must be resolved inside the selected Adjustment row",
  );

  const popupWaitMatch = workflowSource.match(/const REASON_POPUP_WAIT_MS = (\d+);/);
  assert.ok(popupWaitMatch, "the Reason popup wait must be explicit");
  assert.ok(Number(popupWaitMatch[1]) >= 8000, "slow test workstations need at least an 8-second popup window");
});

test("does not continue after a selected Reason leaves the modal open", () => {
  const functionStart = workflowSource.indexOf("async function finishInlineReasonSelection(");
  const functionEnd = workflowSource.indexOf("async function clickReasonCodeInPageOrFrames(", functionStart);
  const functionSource = workflowSource.slice(functionStart, functionEnd);

  assert.match(functionSource, /const modalClosed = await closeReasonCatalogModalIfPresent/);
  assert.match(functionSource, /弹窗没有关闭，已停止后续点击以避免操作错页/);
});

test("recognizes a visible Reason code even when the link script changes", async () => {
  const hiddenScriptLink = createLocator(false);
  const visibleTextLink = createLocator(true);
  const hiddenButton = createLocator(false);
  const found = await findVisibleReasonCodeControl({
    locator() {
      return hiddenScriptLink;
    },
    getByRole(role) {
      return role === "link" ? visibleTextLink : hiddenButton;
    },
  }, "a[onclick*=setReason]", "ZADD", 5);

  assert.equal(found, visibleTextLink);
  assert.match(
    workflowSource,
    /findVisibleReasonCodeControl\(\s*frame,/,
    "the visible-text fallback must also run inside catalog frames",
  );
});

test("waits for a delayed descriptive Reason label instead of requiring exact ZADD text", async () => {
  const hidden = createLocator(false);
  let descriptiveChecks = 0;
  const delayedDescriptiveLink = createLocator(() => {
    descriptiveChecks += 1;
    return descriptiveChecks >= 3;
  });
  const found = await findVisibleReasonCodeControl({
    locator() {
      return hidden;
    },
    getByRole(role, options) {
      if (role === "link" && options.name instanceof RegExp) {
        assert.equal(options.name.test("ZADD - Additional Cost"), true);
        return delayedDescriptiveLink;
      }
      return hidden;
    },
  }, "a[onclick*=setReason]", "ZADD", 500);

  assert.equal(found, delayedDescriptiveLink);
  assert.ok(descriptiveChecks >= 3);
});

test("recovers a Reason Catalog page when the popup event is missed or a named window is reused", async () => {
  const newPopup = {
    isClosed: () => false,
    url: () => "https://network.infornexus.com/en/trade/ReasonCatalogPopUp.jsp",
  };
  const context = {
    pages: () => [page, newPopup],
  };
  const page = {
    context: () => context,
  };

  assert.equal(
    await findReasonCatalogContextPage(page, new Set([page]), "ZADD"),
    newPopup,
  );

  const reusedPopup = {
    isClosed: () => false,
    title: async () => "Adjustment Reason Catalog",
    url: () => "about:blank",
  };
  context.pages = () => [page, reusedPopup];
  assert.equal(
    await findReasonCatalogContextPage(page, new Set([page, reusedPopup]), "ZADD"),
    reusedPopup,
  );

  const visibleSetReasonLink = createLocator(true);
  const domRecognizedPopup = {
    isClosed: () => false,
    title: async () => "",
    url: () => "about:blank",
    locator(selector) {
      assert.match(selector, /setReason/);
      return visibleSetReasonLink;
    },
  };
  context.pages = () => [page, domRecognizedPopup];
  assert.equal(
    await findReasonCatalogContextPage(page, new Set([page, domRecognizedPopup]), "ZADD"),
    domRecognizedPopup,
    "the actual Select-a-reason form DOM must identify an otherwise unnamed popup",
  );
});

test("clicks the real setReason link through an untracked named popup window", async () => {
  let clicked = false;
  const reasonLink = {
    click() {
      clicked = true;
    },
    getAttribute(name) {
      return name === "onclick" ? "setReason('ZADD', 'Additional charge', '');" : "";
    },
    textContent: "ZADD",
  };
  const popupWindow = {
    closed: false,
    document: {
      querySelectorAll() {
        return [reasonLink];
      },
    },
  };
  const page = {
    async evaluate(callback, args) {
      const originalWindow = globalThis.window;
      const originalDocument = globalThis.document;
      globalThis.window = {
        open() {
          return popupWindow;
        },
        setTimeout,
      };
      globalThis.document = {
        querySelectorAll() {
          return [];
        },
      };
      try {
        return await callback(args);
      } finally {
        globalThis.window = originalWindow;
        globalThis.document = originalDocument;
      }
    },
  };

  const result = await clickReasonCodeInNamedPopupFromOpener(page, "ZADD", 50);
  assert.equal(clicked, true);
  assert.equal(result.clicked, true);
  assert.equal(result.source, "named-window-setReason-link");
  assert.equal(result.windowName, "ReasonCatalogPopUp");
});

test("resolves 300 descriptive ZADD/ZDOC/ZEQS catalog labels", async () => {
  const hidden = createLocator(false);
  const visible = createLocator(true);

  for (let index = 0; index < 300; index += 1) {
    const reasonCode = ["ZADD", "ZDOC", "ZEQS"][index % 3];
    const label = `${reasonCode} - simulated catalog description ${index}`;
    const found = await findVisibleReasonCodeControl({
      locator() {
        return hidden;
      },
      getByRole(role, options) {
        if (role === "link" && options.name instanceof RegExp && options.name.test(label)) {
          return visible;
        }
        return hidden;
      },
    }, "a[onclick*=setReason]", reasonCode, 0);

    assert.equal(found, visible, `catalog label ${index} must remain selectable`);
  }
});

test("waits through four transient 500 responses before saving the TC INV PDF", async () => {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "tc-inv-pdf-retry-"));
  const filePath = path.join(temporaryDirectory, "TC INV test.pdf");
  let requestCount = 0;
  const responses = [
    { status: 500, body: Buffer.from("<html>not ready</html>") },
    { status: 500, body: Buffer.from("<html>still generating 2</html>") },
    { status: 500, body: Buffer.from("<html>still generating 3</html>") },
    { status: 500, body: Buffer.from("<html>still generating 4</html>") },
    { status: 200, body: Buffer.from("%PDF-1.7\nvalid test pdf") },
  ];

  try {
    const result = await fetchAndSaveTcInvPreviewPdf({
      context: {
        request: {
          async get() {
            const current = responses[Math.min(requestCount, responses.length - 1)];
            requestCount += 1;
            return {
              async body() {
                return current.body;
              },
              async dispose() {},
              ok() {
                return current.status >= 200 && current.status < 300;
              },
              status() {
                return current.status;
              },
            };
          },
        },
      },
      downloadSource: "test",
      fileName: path.basename(filePath),
      filePath,
      invoiceNumber: "10-07-26-0820",
      log() {},
      maxAttempts: 5,
      pdfUrl: "https://example.invalid/invoice.pdf",
      retryDelayMs: 0,
      runId: "test-run",
    });

    assert.equal(requestCount, 5);
    assert.equal(result.attemptCount, 5);
    assert.match((await readFile(filePath)).toString("utf8"), /^%PDF-/);
  } finally {
    await rm(temporaryDirectory, { force: true, recursive: true });
  }
});

test("restores a missing year segment from the authoritative PDF response filename", async () => {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "tc-inv-pdf-name-"));
  const fallbackPath = path.join(temporaryDirectory, "TC INV 17-07-1680.pdf");

  try {
    const result = await fetchAndSaveTcInvPreviewPdf({
      context: {
        request: {
          async get() {
            return {
              async body() {
                return Buffer.from("%PDF-1.7\nvalid test pdf");
              },
              async dispose() {},
              headers() {
                return {
                  "content-disposition": "attachment; filename=TC INV 17-07-26-1680.pdf",
                };
              },
              ok() {
                return true;
              },
              status() {
                return 200;
              },
            };
          },
        },
      },
      downloadSource: "test",
      fileName: path.basename(fallbackPath),
      filePath: fallbackPath,
      invoiceNumber: "17-07-1680",
      log() {},
      pdfUrl: "https://example.invalid/invoice.pdf",
      runId: "pdf-name-test",
    });

    assert.equal(result.resolvedInvoiceNumber, "17-07-26-1680");
    assert.equal(result.invoiceNumberCorrected, true);
    assert.equal(result.fileName, "TC INV 17-07-26-1680.pdf");
    assert.match((await readFile(result.filePath)).toString("utf8"), /^%PDF-/);
  } finally {
    await rm(temporaryDirectory, { force: true, recursive: true });
  }
});

test("does not replace an invoice number with an unrelated full number", () => {
  assert.deepEqual(
    resolveTcInvPdfInvoiceNumber({
      fallbackInvoiceNumber: "17-07-1680",
      sources: ["TC INV 10-07-26-9999.pdf"],
    }),
    {
      inputInvoiceNumber: "17-07-1680",
      invoiceNumber: "17-07-1680",
      corrected: false,
      sourceIndex: -1,
    },
  );
});
