import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  applyAdjustmentRow,
  chooseAdjustmentRowCandidate,
  fetchAndSaveTcInvPreviewPdf,
  findVisibleReasonCodeControl,
  parseAdjustmentRowIndex,
  readPreviewApproveAction,
} from "./workflow.mjs";

const workflowSource = readFileSync(new URL("./workflow.mjs", import.meta.url), "utf8");

function createLocator(visible) {
  return {
    first() {
      return this;
    },
    async isVisible() {
      return visible;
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
  const downloadIndex = functionSource.indexOf(
    "result.previewPdfDownloadResult = await downloadTcInvPreviewPdfAfterValidate(",
  );
  const approveReadIndex = functionSource.indexOf(
    "result.approveResult = await readPreviewApproveAction(page);",
  );

  assert.ok(downloadIndex >= 0, "the existing PDF download call must remain present");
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

test("maps adjustment codes to the actual visible DOM rows", () => {
  const candidates = [
    { ordinal: 0, rowIndex: 0 },
    { ordinal: 1, rowIndex: 1 },
    { ordinal: 2, rowIndex: 2 },
  ];
  const usedRowIndexes = new Set();

  const zadd = chooseAdjustmentRowCandidate(candidates, 2, usedRowIndexes);
  assert.equal(zadd.rowIndex, 0);
  usedRowIndexes.add(zadd.rowIndex);

  const zdoc = chooseAdjustmentRowCandidate(candidates, 3, usedRowIndexes);
  assert.equal(zdoc.rowIndex, 1);
  usedRowIndexes.add(zdoc.rowIndex);

  const zeqs = chooseAdjustmentRowCandidate(candidates, 4, usedRowIndexes);
  assert.equal(zeqs.rowIndex, 2);
  assert.equal(parseAdjustmentRowIndex("CommercialInvoice_adjustment__17_applyAs"), 17);
  assert.equal(parseAdjustmentRowIndex("unexpected-name"), null);
});

test("writes all three amounts into shifted visible DOM rows", async () => {
  const { page, rows } = createAdjustmentAmountPage([
    { rowIndex: 0, reasonCode: "ZADD" },
    { rowIndex: 5, reasonCode: "ZDOC" },
    { rowIndex: 9, reasonCode: "ZEQS" },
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

  assert.deepEqual([zadd.rowIndex, zdoc.rowIndex, zeqs.rowIndex], [0, 5, 9]);
  assert.equal(rows.get(0).amount, "125.50");
  assert.equal(rows.get(5).amount, "20.00");
  assert.equal(rows.get(9).amount, "300.25");
  assert.deepEqual(Array.from(usedRowIndexes), [0, 5, 9]);
});

test("maps 500 shifted three-charge DOM layouts without row collisions", () => {
  for (let invoiceIndex = 0; invoiceIndex < 500; invoiceIndex += 1) {
    const offset = invoiceIndex % 11;
    const candidates = [
      { ordinal: 0, rowIndex: offset },
      { ordinal: 1, rowIndex: offset + 4 },
      { ordinal: 2, rowIndex: offset + 9 },
    ];
    const usedRowIndexes = new Set();
    const selectedRows = [2, 3, 4].map((preferredRowIndex) => {
      const selected = chooseAdjustmentRowCandidate(candidates, preferredRowIndex, usedRowIndexes);
      assert.ok(selected, `Invoice ${invoiceIndex + 1} must have a writable charge row`);
      usedRowIndexes.add(selected.rowIndex);
      return selected.rowIndex;
    });

    assert.deepEqual(selectedRows, [offset, offset + 4, offset + 9]);
    assert.equal(usedRowIndexes.size, 3);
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
  assert.doesNotMatch(resolverSource, /applyAsSelect\.isVisible/, "hidden controls must not shift business row ordinals");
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
});

test("selects the inline Adjustment Reason option before awaiting a popup", () => {
  const functionStart = workflowSource.indexOf("async function openReasonCatalogAndSelectCode(");
  const functionEnd = workflowSource.indexOf("async function resolveAdjustmentReasonLookup(", functionStart);
  assert.ok(functionStart >= 0, "Adjustment Reason selection function must exist");
  assert.ok(functionEnd > functionStart, "Adjustment Reason lookup resolver must follow selection");

  const functionSource = workflowSource.slice(functionStart, functionEnd);
  const inlineSelectionIndex = functionSource.indexOf(
    "const selectedInline = await clickReasonCodeInPageOrFrames(page",
  );
  const popupAwaitIndex = functionSource.indexOf("const popup = await popupPromise;");
  assert.ok(inlineSelectionIndex >= 0, "inline modal selection must be attempted");
  assert.ok(
    popupAwaitIndex > inlineSelectionIndex,
    "the fast inline path must run before waiting for a real popup",
  );
  assert.doesNotMatch(functionSource, /timeout:\s*3000/, "the old fixed 3-second popup wait must be removed");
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

test("retries a transient 500 response before saving the TC INV PDF", async () => {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "tc-inv-pdf-retry-"));
  const filePath = path.join(temporaryDirectory, "TC INV test.pdf");
  let requestCount = 0;
  const responses = [
    { status: 500, body: Buffer.from("<html>not ready</html>") },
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
      maxAttempts: 3,
      pdfUrl: "https://example.invalid/invoice.pdf",
      retryDelayMs: 0,
      runId: "test-run",
    });

    assert.equal(requestCount, 2);
    assert.equal(result.attemptCount, 2);
    assert.match((await readFile(filePath)).toString("utf8"), /^%PDF-/);
  } finally {
    await rm(temporaryDirectory, { force: true, recursive: true });
  }
});
