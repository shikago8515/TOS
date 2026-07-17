import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = path.resolve(
  "tms-electron-app/automation-apps/microsoft-login-n8n-demo/shared/po-decision-viewport-batch.mjs"
);
const viewport = await import(pathToFileURL(modulePath).href);

test("PO Decision viewport groups at most ten visible parent rows", () => {
  const entries = buildEntries(24);
  const batches = viewport.createPoDecisionViewportBatches(entries);

  assert.equal(viewport.PO_DECISION_VIEWPORT_BATCH_SIZE, 10);
  assert.deepEqual(batches.map((batch) => batch.length), [10, 10, 4]);
  assert.deepEqual(batches.flat(), entries);
});

test("the last viewport uses its actual count instead of forcing ten", () => {
  const entries = buildEntries(7);
  const batches = viewport.createPoDecisionViewportBatches(entries);

  assert.deepEqual(batches.map((batch) => batch.length), [7]);
  const state = viewport.createPoDecisionViewportBatchState(batches[0], 0);
  assert.equal(viewport.summarizePoDecisionViewportBatch(state).totalCount, 7);
});

test("atomic expansion is complete only when every actual PO has a click outcome", () => {
  const entries = buildEntries(4);
  const preparation = {
    atomicBrowserTask: true,
    requestedCount: 4,
    expandedCount: 4,
    clickedCount: 4,
    alreadyExpandedCount: 0,
    clickOutcomes: entries.map((entry) => ({
      po: entry.po,
      clicked: true,
      alreadyExpanded: false,
      method: "ui5-expand",
    })),
  };

  assert.deepEqual(
    viewport.summarizePoDecisionViewportExpansion(preparation, entries),
    {
      expectedCount: 4,
      requestedCount: 4,
      expandedCount: 4,
      clickedCount: 4,
      alreadyExpandedCount: 0,
      verifiedCount: 4,
      complete: true,
      expectedPos: entries.map((entry) => entry.po),
      verifiedPos: entries.map((entry) => entry.po),
      missingPos: [],
      failedPos: [],
    }
  );

  preparation.clickOutcomes = preparation.clickOutcomes.slice(0, 3);
  const incomplete = viewport.summarizePoDecisionViewportExpansion(preparation, entries);
  assert.equal(incomplete.complete, false);
  assert.deepEqual(incomplete.missingPos, [entries[3].po]);
});

test("Accept and legacy Resolved both select the real Accept option", () => {
  assert.equal(viewport.resolvePoDecisionUiValue("Accept"), "Accept");
  assert.equal(viewport.resolvePoDecisionUiValue("Resolved"), "Accept");
  assert.equal(viewport.resolvePoDecisionUiValue("Resolve"), "Accept");
  assert.equal(viewport.resolvePoDecisionUiValue("Reject"), "Reject");
});

test("a failed item retries without re-clicking the nine verified items", () => {
  const entries = buildEntries(10);
  const state = viewport.createPoDecisionViewportBatchState(entries, 0);

  for (const [index, entry] of entries.entries()) {
    viewport.markPoDecisionViewportEntryProcessing(state, entry);
    viewport.recordPoDecisionViewportEntryResult(state, entry, index === 4
      ? { selectionVerified: false, error: "injected first-attempt failure" }
      : {
          selectionVerified: true,
          selectedDecision: entry.decision,
          verificationMode: "decision-input-value",
          availableOptions: ["Accept", "Reject"],
        });
  }

  assert.equal(viewport.isPoDecisionViewportBatchComplete(state), false);
  const retryEntries = viewport.listPoDecisionViewportRetryEntries(state, entries);
  assert.deepEqual(retryEntries.map((entry) => entry.po), [entries[4].po]);
  assert.equal(state.entries.filter((entry) => entry.attempts === 1).length, 10);

  viewport.markPoDecisionViewportEntryProcessing(state, retryEntries[0]);
  viewport.recordPoDecisionViewportEntryResult(state, retryEntries[0], {
    selectionVerified: true,
    selectedDecision: retryEntries[0].decision,
    verificationMode: "decision-input-value",
    availableOptions: ["Accept", "Reject"],
  });

  assert.equal(viewport.isPoDecisionViewportBatchComplete(state), true);
  assert.equal(state.entries[4].attempts, 2);
  assert.equal(state.entries.filter((entry) => entry.attempts === 1).length, 9);
  assert.deepEqual(viewport.listPoDecisionViewportRetryEntries(state, entries), []);
});

test("retry exhaustion is bounded and never waits forever", () => {
  const entries = buildEntries(1);
  const state = viewport.createPoDecisionViewportBatchState(entries, 2);

  for (let attempt = 1; attempt <= viewport.PO_DECISION_VIEWPORT_MAX_ATTEMPTS; attempt += 1) {
    const retryEntries = viewport.listPoDecisionViewportRetryEntries(state, entries);
    assert.equal(retryEntries.length, 1);
    viewport.markPoDecisionViewportEntryProcessing(state, retryEntries[0]);
    viewport.recordPoDecisionViewportEntryResult(state, retryEntries[0], {
      selectionVerified: false,
      error: `injected failure ${attempt}`,
    });
  }

  assert.deepEqual(viewport.listPoDecisionViewportRetryEntries(state, entries), []);
  assert.equal(viewport.isPoDecisionViewportBatchComplete(state), false);
  assert.deepEqual(viewport.summarizePoDecisionViewportBatch(state), {
    batchIndex: 2,
    batchNumber: 3,
    maxBatchSize: 10,
    totalCount: 1,
    verifiedCount: 0,
    failedCount: 1,
    pendingCount: 0,
    retryableCount: 0,
    exhaustedCount: 1,
    maxAttempts: 3,
    complete: false,
    failedPos: [entries[0].po],
    pendingPos: [],
    retryablePos: [],
    exhaustedPos: [entries[0].po],
  });
});

function buildEntries(count) {
  return Array.from({ length: count }, (_, index) => ({
    rowIndex: index + 2,
    caseNumber: "GTS-VIEWPORT-1",
    po: String(4502161000 + index),
    decision: index % 2 === 0 ? "Accept" : "Reject",
  }));
}
