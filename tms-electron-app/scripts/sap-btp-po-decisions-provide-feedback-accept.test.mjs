import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const appRoot = path.resolve(
  "tms-electron-app/automation-apps/microsoft-login-n8n-demo"
);
const moduleRoot = path.join(appRoot, "modules", "sap-btp-login");
const profilePath = path.join(appRoot, "shared", "po-decision-task-profile.mjs");
const checkpointPath = path.join(appRoot, "shared", "po-decision-batch-checkpoint.mjs");
const workbookPath = path.join(moduleRoot, "workbook.mjs");
const pagePath = path.join(moduleRoot, "provide-feedback-accept-page.mjs");
const workflowPath = path.join(moduleRoot, "provide-feedback-accept-workflow.mjs");
const serverPath = path.join(appRoot, "server.mjs");

const profile = await import(pathToFileURL(profilePath).href);
const checkpoint = await import(pathToFileURL(checkpointPath).href);
const workbook = await import(pathToFileURL(workbookPath).href);
const pageComponent = await import(pathToFileURL(pagePath).href);
const workflow = await import(pathToFileURL(workflowPath).href);

function createAcceptEntry(overrides = {}) {
  return {
    rowIndex: 2,
    caseNumber: "10740918",
    taskTypeHint: "Provide Feedback",
    po: "0902792977",
    decision: "Accept",
    rejectionReason: "",
    comment: "",
    feedbackPodd: "15 Aug 2026",
    feedbackLpd: "15 Aug 2026",
    drcPoddVsPosdd: "04    0064    OTHER CUSTOMER RELATED DELAY REASON",
    drcLpdVsFpd: "04    0064    OTHER CUSTOMER RELATED DELAY REASON",
    cost: "0",
    ...overrides,
  };
}

test("Accept workbook row normalizes the real Provide Feedback columns", () => {
  const rows = workbook.normalizeSapBtpTaskWorkbookRows([{
    __rowNum__: 1,
    "Case Number": "10740918",
    "Task Type": "Provide Feedback",
    "PO Number": "0902792977",
    Decision: "accept",
    "Feedback PODD": "15 Aug 2026",
    "Feedback LPD": "15 Aug 2026",
    "DRCs (PODD vs POSDD)": "04    0064    OTHER CUSTOMER RELATED DELAY REASON",
    "DRCs (LPD Vs FPD)": "04    0064    OTHER CUSTOMER RELATED DELAY REASON",
    Cost: "0",
    Comment: "",
  }]);

  assert.equal(rows.length, 1);
  const expected = createAcceptEntry();
  assert.deepEqual(
    {
      rowIndex: rows[0].rowIndex,
      caseNumber: rows[0].caseNumber,
      po: rows[0].po,
      decision: rows[0].decision,
      feedbackPodd: rows[0].feedbackPodd,
      feedbackLpd: rows[0].feedbackLpd,
      drcPoddVsPosdd: rows[0].drcPoddVsPosdd,
      drcLpdVsFpd: rows[0].drcLpdVsFpd,
      cost: rows[0].cost,
      comment: rows[0].comment,
    },
    {
      rowIndex: expected.rowIndex,
      caseNumber: expected.caseNumber,
      po: expected.po,
      decision: expected.decision,
      feedbackPodd: expected.feedbackPodd,
      feedbackLpd: expected.feedbackLpd,
      drcPoddVsPosdd: expected.drcPoddVsPosdd,
      drcLpdVsFpd: expected.drcLpdVsFpd,
      cost: expected.cost,
      comment: expected.comment,
    }
  );

  const taskProfile = profile.resolvePoDecisionTaskActionProfile(
    profile.resolvePoDecisionTaskProfile("Provide Feedback"),
    rows[0].decision
  );
  assert.equal(
    taskProfile.interactionMode,
    profile.PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_ACCEPT
  );
  assert.equal(
    workbook.validateSapBtpCaseEntriesForTaskProfile(rows, taskProfile).ok,
    true
  );
});

test("Accept validation requires dates and Cost while allowing blank Comment and DRCs", () => {
  const taskProfile = profile.resolvePoDecisionTaskActionProfile(
    profile.resolvePoDecisionTaskProfile("Provide Feedback"),
    "Accept"
  );
  assert.equal(
    workbook.validateSapBtpCaseEntriesForTaskProfile(
      [createAcceptEntry({
        comment: "",
        drcPoddVsPosdd: "",
        drcLpdVsFpd: "",
      })],
      taskProfile
    ).ok,
    true
  );
  assert.match(
    workbook.validateSapBtpCaseEntriesForTaskProfile(
      [createAcceptEntry({ feedbackPodd: "", cost: "" })],
      taskProfile
    ).error,
    /Feedback PODD.*Cost/
  );
  assert.match(
    workbook.validateSapBtpCaseEntriesForTaskProfile(
      [
        createAcceptEntry(),
        createAcceptEntry({ rowIndex: 3, po: "0902792999", cost: "1" }),
      ],
      taskProfile
    ).error,
    /只能提交一次操作/
  );
});

test("Accept page matches real SAP date, DRC code, and numeric readback", () => {
  assert.equal(pageComponent.isDrcSelectionRequested(""), false);
  assert.equal(pageComponent.isDrcSelectionRequested("  "), false);
  assert.equal(pageComponent.isDrcSelectionRequested("04 0064 OTHER"), true);
  assert.equal(
    pageComponent.dateValuesEquivalent("2026年8月15日", "15 Aug 2026"),
    true
  );
  assert.equal(
    pageComponent.dateValuesEquivalent("15 Sept 2026", "2026-09-15"),
    true
  );
  assert.equal(
    pageComponent.formatDateForInputPlaceholder(
      "15 Aug 2026",
      "例如 2026年12月31日"
    ),
    "2026年8月15日"
  );
  assert.equal(
    pageComponent.formatDateForInputPlaceholder(
      "15 Aug 2026",
      "e.g. 31 Dec 2026"
    ),
    "15 Aug 2026"
  );
  assert.equal(
    pageComponent.drcOptionMatchesDisplayValue(
      "0064 (OTHER CUSTOMER RELATED DELAY REASON)",
      "04    0064    OTHER CUSTOMER RELATED DELAY REASON"
    ),
    true
  );
  assert.equal(
    pageComponent.drcOptionMatchesDisplayValue(
      "0090 (EARLY SHIPMENT - CUSTOMER REQUESTED OR A)",
      "04    0064    OTHER CUSTOMER RELATED DELAY REASON"
    ),
    false
  );
  assert.equal(pageComponent.numericValuesEquivalent("0.00", "0"), true);
});

test("blank Accept detail reloads the dedicated popup once before retrying selectors", async () => {
  const events = [];
  const acceptButton = { id: "accept" };
  let refreshed = false;
  const result = await pageComponent.recoverBlankProvideFeedbackAcceptPage(
    {
      isClosed: () => false,
      reload: async (options) => {
        events.push({ type: "reload", options });
        refreshed = true;
      },
    },
    {
      timeoutMs: 100,
      maxRefreshes: 1,
      wait: async () => {},
      findAcceptButton: async () => refreshed ? acceptButton : null,
      onSurfaceReloaded: async (details) => events.push({ type: "badge", details }),
    }
  );

  assert.equal(result.acceptButton, acceptButton);
  assert.equal(result.refreshCount, 1);
  assert.deepEqual(events, [
    {
      type: "reload",
      options: { waitUntil: "commit", timeout: 100 },
    },
    {
      type: "badge",
      details: { refreshCount: 1, maxRefreshes: 1 },
    },
  ]);
});

test("Accept checkpoint identity includes all submitted business values", () => {
  const source = [createAcceptEntry()];
  for (const [field, value] of [
    ["feedbackPodd", "16 Aug 2026"],
    ["feedbackLpd", "16 Aug 2026"],
    ["drcPoddVsPosdd", "04 0090 EARLY SHIPMENT"],
    ["drcLpdVsFpd", "04 0090 EARLY SHIPMENT"],
    ["cost", "1"],
  ]) {
    assert.notEqual(
      checkpoint.createPoDecisionCaseSignature({ caseNumber: "10740918", entries: source }),
      checkpoint.createPoDecisionCaseSignature({
        caseNumber: "10740918",
        entries: [{ ...source[0], [field]: value }],
      })
    );
  }
});

test("Accept workflow retries only failures before final submission", async () => {
  const entry = createAcceptEntry();
  let submitCount = 0;
  const result = await workflow.processProvideFeedbackAcceptCase(
    {},
    { taskType: "Provide Feedback", appPage: {} },
    entry.caseNumber,
    [entry],
    30000,
    {
      maxAttempts: 3,
      ensureOpenInAppRunActive: async (_page, openInAppRun) => openInAppRun,
      submitAction: async () => {
        submitCount += 1;
        if (submitCount === 1) throw new Error("dialog not ready");
        return {
          submitted: true,
          submissionAttempted: true,
          verified: true,
          selectedDecision: "Accept",
          verificationMode: "provide-feedback-accept-dialog-closed",
        };
      },
    }
  );

  assert.equal(submitCount, 2);
  assert.equal(result.complete, true);
  assert.equal(result.rowResults[0].selectedDecision, "Accept");
  assert.equal(result.rowResults[0].attemptCount, 2);
  assert.equal(result.rowResults[0].feedbackPodd, "15 Aug 2026");
});

test("Accept workflow never retries after submission may have occurred", async () => {
  const entry = createAcceptEntry();
  let submitCount = 0;
  const result = await workflow.processProvideFeedbackAcceptCase(
    {},
    { taskType: "Provide Feedback", appPage: {} },
    entry.caseNumber,
    [entry],
    30000,
    {
      maxAttempts: 3,
      ensureOpenInAppRunActive: async (_page, openInAppRun) => openInAppRun,
      submitAction: async () => {
        submitCount += 1;
        const error = new Error("submission outcome is uncertain");
        error.submissionAttempted = true;
        throw error;
      },
    }
  );

  assert.equal(submitCount, 1);
  assert.equal(result.complete, false);
  assert.equal(result.rowResults[0].submissionAttempted, true);
});

test("Accept workflow owns checkpoint and popup finalization", async () => {
  const calls = [];
  const taskProfile = profile.resolvePoDecisionTaskActionProfile(
    profile.resolvePoDecisionTaskProfile("Provide Feedback"),
    "Accept"
  );
  const finalization = await workflow.finalizeProvideFeedbackAcceptCase(
    {
      openInAppRun: {
        taskType: "Provide Feedback",
        openedIn: "popup",
        appPage: {},
      },
      group: { caseNumber: "10740918" },
      rowResults: [{
        ...createAcceptEntry(),
        ok: true,
        selectedUiValue: "Accept",
      }],
      workflowResult: {
        actionResult: {
          submitted: true,
          verified: true,
          verificationMode: "provide-feedback-accept-dialog-closed",
        },
      },
      taskProfile,
      progress: {
        caseNumberCompletedCount: 1,
        caseNumberTotalCount: 1,
        completedCount: 1,
        totalCount: 1,
      },
    },
    {
      persistCheckpoint: async (saveResult) => calls.push(["checkpoint", saveResult.verified]),
      closeOpenInAppRun: async () => calls.push(["close-popup", true]),
    }
  );

  assert.equal(finalization.ok, true);
  assert.equal(finalization.saveResult.verified, true);
  assert.deepEqual(calls, [
    ["checkpoint", true],
    ["close-popup", true],
  ]);
});

test("Accept DOM selectors are isolated from server dispatch", () => {
  const pageSource = fs.readFileSync(pagePath, "utf8");
  const workflowSource = fs.readFileSync(workflowPath, "utf8");
  const serverSource = fs.readFileSync(serverPath, "utf8");

  assert.match(pageSource, /button\[id="__button19"\]/);
  assert.match(pageSource, /input\[name='feedbackPODD'\]/);
  assert.match(pageSource, /input\[name='feedbackLPD'\]/);
  assert.match(pageSource, /input\[name='drcPODDVsPOSDD'\]/);
  assert.match(pageSource, /input\[name='drcLPDVsFPD'\]/);
  assert.match(pageSource, /input\[name='cost'\]/);
  assert.match(pageSource, /textarea\[name='comment'\]/);
  assert.match(pageSource, /button\[id\$='--dialogButtonSubmit'\]/);
  assert.match(pageSource, /openAttempt <= 3/);
  assert.match(pageSource, /provide-feedback-accept-dialog-closed/);
  assert.doesNotMatch(pageSource, /findPoRowByLevel|aria-level='2'|treeIcon/);
  assert.match(workflowSource, /retryScheduled = !submissionAttempted/);
  assert.match(serverSource, /provide-feedback-accept-workflow\.mjs/);
  assert.match(serverSource, /processProvideFeedbackAcceptCase\(/);
  assert.match(serverSource, /finalizeProvideFeedbackAcceptCase\(/);
  assert.doesNotMatch(serverSource, /input\[name='feedbackPODD'\]/);
});
