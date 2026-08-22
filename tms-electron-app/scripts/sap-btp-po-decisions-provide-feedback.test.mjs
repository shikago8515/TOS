import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const appRoot = fileURLToPath(
  new URL("../automation-apps/microsoft-login-n8n-demo/", import.meta.url)
);
const serverPath = path.join(appRoot, "server.mjs");
const moduleRoot = path.join(appRoot, "modules", "sap-btp-login");
const profilePath = path.join(appRoot, "shared", "po-decision-task-profile.mjs");
const checkpointPath = path.join(
  appRoot,
  "shared",
  "po-decision-batch-checkpoint.mjs"
);
const workbookPath = path.join(moduleRoot, "workbook.mjs");
const pageComponentPath = path.join(
  moduleRoot,
  "provide-feedback-reject-page.mjs"
);
const workflowComponentPath = path.join(
  moduleRoot,
  "provide-feedback-reject-workflow.mjs"
);
const taskCenterCaseActionPath = path.join(
  moduleRoot,
  "task-center-case-action.mjs"
);
const resultWorkbookPath = path.join(moduleRoot, "result-workbook.mjs");

const profile = await import(pathToFileURL(profilePath).href);
const checkpoint = await import(pathToFileURL(checkpointPath).href);
const workbook = await import(pathToFileURL(workbookPath).href);
const pageComponent = await import(pathToFileURL(pageComponentPath).href);
const workflow = await import(pathToFileURL(workflowComponentPath).href);
const taskCenterCaseAction = await import(
  pathToFileURL(taskCenterCaseActionPath).href
);
const resultWorkbook = await import(pathToFileURL(resultWorkbookPath).href);

test("result workbook creates only Task Type sheets present in this run", () => {
  const xlsxStub = {
    utils: {
      aoa_to_sheet: (rows) => ({ rows, "!ref": "A1:L2" }),
      decode_range: () => ({ s: { r: 0, c: 0 }, e: { r: 1, c: 11 } }),
      encode_range: () => "A1:L1",
      encode_cell: ({ r, c }) => `${String.fromCharCode(65 + c)}${r + 1}`,
      book_append_sheet: (workbook, worksheet, name) => {
        workbook.SheetNames.push(name);
        workbook.Sheets[name] = worksheet;
      },
    },
  };
  const workbook = { SheetNames: ["执行结果"], Sheets: {} };
  const appended = resultWorkbook.appendTaskTypeResultSheets(
    xlsxStub,
    workbook,
    [
      { rowIndex: 2, taskType: "Provide Feedback", status: "success" },
      { rowIndex: 3, taskType: "Provide Feedback", status: "failed" },
      { rowIndex: 4, taskType: "Handle Request", status: "skipped" },
      { rowIndex: 5, taskType: "", status: "failed" },
    ]
  );

  assert.deepEqual(
    appended.map((item) => [item.sheetName, item.taskType, item.rowCount]),
    [
      ["A-Provide Feedback", "Provide Feedback", 2],
      ["B-Handle Request", "Handle Request", 1],
    ]
  );
  assert.deepEqual(workbook.SheetNames, [
    "执行结果",
    "A-Provide Feedback",
    "B-Handle Request",
  ]);
  assert.equal(resultWorkbook.toExcelColumnLabel(26), "AA");
});

test("Task Center action controls bind to the current SAP UI5 clone row", () => {
  const rowId = "application-taskcenter-display-component---inboxTable--tableItem-__clone69";
  assert.equal(
    taskCenterCaseAction.extractTaskCenterRowBindingKey(rowId),
    "__clone69"
  );
  assert.equal(taskCenterCaseAction.isTaskCenterClaimLabel("Claim"), true);
  assert.equal(taskCenterCaseAction.isTaskCenterClaimLabel("\u9886\u53d6"), true);
  assert.equal(taskCenterCaseAction.isTaskCenterClaimLabel("Release"), false);
  assert.match(
    taskCenterCaseAction.buildTaskCenterCaseActionSelectors(rowId, "claim")[0],
    /responseOptionsButtonMenu-__clone69.*internalSplitBtn-textButton/
  );
  assert.match(
    taskCenterCaseAction.buildTaskCenterCaseActionSelectors(rowId, "menu")[0],
    /responseOptionsButtonMenu-__clone69.*internalSplitBtn-arrowButton/
  );
});

test("Task Center row resolves Provide Feedback with an exact Case boundary", () => {
  assert.equal(
    profile.extractTaskCenterTaskType(
      "10734443 - Provide Feedback",
      "10734443",
      ["Handle Request", "Provide Feedback", "Proceed with Request"]
    ),
    "Provide Feedback"
  );
  assert.equal(
    profile.extractTaskCenterTaskType(
      "107344430 - Provide Feedback",
      "10734443",
      ["Provide Feedback"]
    ),
    ""
  );
});

test("Provide Feedback uses one Case-level Accept or Reject action profile", () => {
  const taskProfile = profile.resolvePoDecisionTaskProfile("provide feedback");
  assert.equal(
    taskProfile.interactionMode,
    profile.PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_CASE_ACTION
  );
  assert.equal(taskProfile.columnRole, "Case Action");
  assert.equal(taskProfile.rowLevel, "");
  assert.equal(taskProfile.requiresParentExpansion, false);
  assert.deepEqual(taskProfile.availableOptions, ["Accept", "Reject"]);
  assert.deepEqual(
    taskProfile.requiredInputColumnsByDecision.Reject,
    ["Decision", "Rejection Reason", "Comment"]
  );
  assert.deepEqual(
    taskProfile.requiredInputColumnsByDecision.Accept,
    [
      "Decision",
      "Feedback PODD",
      "Feedback LPD",
      "DRCs (PODD vs POSDD)",
      "DRCs (LPD Vs FPD)",
      "Cost",
    ]
  );
  assert.equal(
    profile.resolvePoDecisionTaskUiValue("Provide Feedback", "rEjEcT"),
    "Reject"
  );
  assert.equal(
    profile.resolvePoDecisionTaskUiValue("Provide Feedback", "aCcEpT"),
    "Accept"
  );
  assert.equal(
    profile.resolvePoDecisionTaskActionProfile(taskProfile, "Accept").interactionMode,
    profile.PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_ACCEPT
  );
  assert.equal(
    profile.resolvePoDecisionTaskActionProfile(taskProfile, "Reject").interactionMode,
    profile.PO_DECISION_TASK_INTERACTION_MODES.PROVIDE_FEEDBACK_REJECT
  );
});

test("the final workbook columns normalize PO Number and Reject payload", () => {
  const rows = workbook.normalizeSapBtpTaskWorkbookRows([
    {
      __rowNum__: 1,
      "Case Number": "10734443",
      "Task Type": "Provide Feedback",
      "PO Number": "0903207439",
      Decision: "reject",
      "Rejection Reason": "Proposed PODD is not accepted",
      Comment: "Dear Customer,\nThe PODD is the best delivery date.",
    },
  ]);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].rowIndex, 2);
  assert.equal(rows[0].caseNumber, "10734443");
  assert.equal(rows[0].po, "0903207439");
  assert.equal(rows[0].decision, "Reject");
  assert.equal(rows[0].rejectionReason, "Proposed PODD is not accepted");
  assert.equal(
    rows[0].comment,
    "Dear Customer,\nThe PODD is the best delivery date."
  );

  const validation = workbook.validateSapBtpCaseEntriesForTaskProfile(
    rows,
    profile.resolvePoDecisionTaskProfile("Provide Feedback")
  );
  assert.equal(validation.ok, true);
});

test("Provide Feedback rejects incomplete, unsupported, or conflicting Case payloads", () => {
  const taskProfile = profile.resolvePoDecisionTaskProfile("Provide Feedback");
  const valid = {
    rowIndex: 2,
    caseNumber: "10734443",
    po: "0903207439",
    decision: "Reject",
    rejectionReason: "Proposed PODD is not accepted",
    comment: "Comment A",
  };

  assert.match(
    workbook.validateSapBtpCaseEntriesForTaskProfile(
      [{ ...valid, rejectionReason: "" }],
      taskProfile
    ).error,
    /Rejection Reason/
  );
  assert.match(
    workbook.validateSapBtpCaseEntriesForTaskProfile(
      [{ ...valid, decision: "Pending" }],
      taskProfile
    ).error,
    /Accept 或 Reject/
  );
  assert.match(
    workbook.validateSapBtpCaseEntriesForTaskProfile(
      [valid, { ...valid, rowIndex: 3, po: "0903207794", comment: "Comment B" }],
      taskProfile
    ).error,
    /必须一致/
  );
});

test("worksheet scoring selects the actionable sheet contract", () => {
  const actionableScore = workbook.scoreSapBtpTaskWorksheetHeaders([
    "Case Number",
    "Task Type",
    "PO Number",
    "Decision",
    "Rejection Reason",
    "Comment",
  ]);
  const caseOnlyScore = workbook.scoreSapBtpTaskWorksheetHeaders([
    "Case Number",
    "Task Type",
  ]);
  assert.ok(actionableScore > caseOnlyScore);
  assert.equal(caseOnlyScore, 1);
  assert.equal(workbook.scoreSapBtpTaskWorksheetHeaders(["Ticket ID"]), -1);
});

test("Rejection Reason accepts only the exact option with an SAP code suffix", () => {
  assert.equal(
    pageComponent.rejectionReasonMatchesDisplayValue(
      "Proposed PODD is not accepted (0007)",
      "Proposed PODD is not accepted"
    ),
    true
  );
  assert.equal(
    pageComponent.rejectionReasonMatchesDisplayValue(
      "proposed podd is not accepted (0007)",
      "Proposed PODD is not accepted"
    ),
    true
  );
  assert.equal(
    pageComponent.rejectionReasonMatchesDisplayValue(
      "Other (0008)",
      "Proposed PODD is not accepted"
    ),
    false
  );

  const pageSource = fs.readFileSync(pageComponentPath, "utf8");
  assert.match(pageSource, /openAttempt <= 3/);
  assert.match(
    pageSource,
    /rejectionReasonMatchesDisplayValue\(optionText, desiredValue\)/
  );
  assert.match(pageSource, /li\.sapMComboBoxBaseItem/);
});

test("checkpoint signatures include Rejection Reason and Comment", () => {
  const source = [{
    caseNumber: "10734443",
    po: "0903207439",
    decision: "Reject",
    rejectionReason: "Proposed PODD is not accepted",
    comment: "Comment A",
  }];
  assert.equal(checkpoint.PO_DECISION_CHECKPOINT_SCHEMA_VERSION, 2);
  assert.notEqual(
    checkpoint.createPoDecisionBatchFingerprint(source),
    checkpoint.createPoDecisionBatchFingerprint([
      { ...source[0], comment: "Comment B" },
    ])
  );
  assert.notEqual(
    checkpoint.createPoDecisionCaseSignature({
      caseNumber: source[0].caseNumber,
      entries: source,
    }),
    checkpoint.createPoDecisionCaseSignature({
      caseNumber: source[0].caseNumber,
      entries: [{ ...source[0], rejectionReason: "Other" }],
    })
  );
});

test("workflow retries pre-submit failures and records a verified Case action", async () => {
  const entry = {
    rowIndex: 2,
    caseNumber: "10734443",
    po: "0903207439",
    decision: "Reject",
    rejectionReason: "Proposed PODD is not accepted",
    comment: "Comment A",
  };
  let submitCount = 0;
  const result = await workflow.processProvideFeedbackRejectCase(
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
          selectedDecision: "Reject",
          verificationMode: "provide-feedback-reject-dialog-closed",
        };
      },
    }
  );

  assert.equal(submitCount, 2);
  assert.equal(result.complete, true);
  assert.equal(result.completedCount, 1);
  assert.equal(result.failedCount, 0);
  assert.equal(result.rowResults[0].attemptCount, 2);
  assert.equal(result.rowResults[0].selectedDecision, "Reject");
});

test("workflow never retries after a Reject submission may have occurred", async () => {
  const entry = {
    rowIndex: 2,
    caseNumber: "10734443",
    decision: "Reject",
    rejectionReason: "Other",
    comment: "Comment A",
  };
  let submitCount = 0;
  const result = await workflow.processProvideFeedbackRejectCase(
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
  assert.equal(result.failedCount, 1);
  assert.equal(result.rowResults[0].attemptCount, 1);
  assert.equal(result.rowResults[0].submissionAttempted, true);
});

test("workflow component owns checkpoint and popup finalization", async () => {
  const calls = [];
  const finalization = await workflow.finalizeProvideFeedbackRejectCase(
    {
      openInAppRun: {
        taskType: "Provide Feedback",
        openedIn: "popup",
        appPage: {},
      },
      group: { caseNumber: "10734443" },
      rowResults: [{
        rowIndex: 2,
        po: "0903207439",
        ok: true,
        selectedUiValue: "Reject",
        rejectionReason: "Other",
        comment: "Comment A",
      }],
      workflowResult: {
        actionResult: {
          submitted: true,
          verified: true,
          verificationMode: "provide-feedback-reject-dialog-closed",
        },
      },
      taskProfile: profile.resolvePoDecisionTaskProfile("Provide Feedback"),
      progress: {
        caseNumberCompletedCount: 1,
        caseNumberTotalCount: 2,
        completedCount: 1,
        totalCount: 2,
      },
    },
    {
      persistCheckpoint: async (saveResult) => {
        calls.push(["checkpoint", saveResult.verified]);
      },
      closeOpenInAppRun: async () => {
        calls.push(["close-popup", true]);
      },
    }
  );

  assert.equal(finalization.ok, true);
  assert.equal(finalization.preSaveReadback.complete, true);
  assert.equal(finalization.saveResult.verified, true);
  assert.deepEqual(calls, [
    ["checkpoint", true],
    ["close-popup", true],
  ]);
});

test("Provide Feedback DOM logic is isolated from server dispatch", () => {
  const serverSource = fs.readFileSync(serverPath, "utf8");
  const pageSource = fs.readFileSync(pageComponentPath, "utf8");
  const workflowSource = fs.readFileSync(workflowComponentPath, "utf8");
  const taskCenterActionSource = fs.readFileSync(taskCenterCaseActionPath, "utf8");

  assert.match(serverSource, /provide-feedback-reject-workflow\.mjs/);
  assert.match(serverSource, /task-center-case-action\.mjs/);
  assert.match(serverSource, /finalizeProvideFeedbackRejectCase\(/);
  assert.doesNotMatch(serverSource, /function applyProvideFeedbackRejectInApp/);
  assert.doesNotMatch(serverSource, /input\[name='RejectReason_ID'\]/);
  assert.doesNotMatch(serverSource, /phase: "provide-feedback-reject-confirmed"/);
  assert.match(pageSource, /button\[id=\"__button20\"\]/);
  assert.match(pageSource, /input\[name='RejectReason_ID'\]/);
  assert.match(pageSource, /textarea\[name='comment'\]/);
  assert.match(pageSource, /button\[id\$='--dialogButtonSubmit'\]/);
  assert.match(pageSource, /provide-feedback-reject-dialog-closed/);
  assert.match(pageSource, /textsEqualIgnoreCase/);
  assert.match(pageSource, /waitForVisibleRejectButton/);
  assert.match(pageSource, /rejectionReasonMatchesDisplayValue/);
  assert.doesNotMatch(pageSource, /findPoRowByLevel|aria-level='2'|treeIcon/);
  assert.match(workflowSource, /submissionAttempted/);
  assert.match(workflowSource, /retryScheduled = !submissionAttempted/);
  assert.match(taskCenterActionSource, /extractTaskCenterRowBindingKey/);
  assert.match(taskCenterActionSource, /frame-binding/);
});
