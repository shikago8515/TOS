import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const appRoot = path.resolve(
  "tms-electron-app/automation-apps/microsoft-login-n8n-demo"
);
const serverPath = path.join(appRoot, "server.mjs");
const profilePath = path.join(appRoot, "shared", "po-decision-task-profile.mjs");
const workbookPath = path.join(
  appRoot,
  "modules",
  "sap-btp-login",
  "workbook.mjs"
);
const profile = await import(pathToFileURL(profilePath).href);
const workbook = await import(pathToFileURL(workbookPath).href);

test("Task Center row resolves Proceed with Request before Open in App", () => {
  assert.equal(
    profile.extractTaskCenterTaskType(
      "10705397 - Proceed with Request",
      "10705397",
      [
        "Review Sub-Ticket Resolution",
        "Proceed with Request",
        "Handle Request",
      ]
    ),
    "Proceed with Request"
  );
  assert.equal(
    profile.extractTaskCenterTaskType(
      "107053970 - Proceed with Request",
      "10705397",
      ["Proceed with Request"]
    ),
    ""
  );
});

test("Proceed with Request has an independent three-step page profile", () => {
  const taskProfile = profile.resolvePoDecisionTaskProfile(
    "pRoCeEd WiTh ReQuEsT"
  );

  assert.equal(taskProfile.taskType, "Proceed with Request");
  assert.equal(
    taskProfile.interactionMode,
    profile.PO_DECISION_TASK_INTERACTION_MODES
      .PROCEED_WITH_REQUEST_CONFIRMATION
  );
  assert.equal(taskProfile.columnRole, "Case Action");
  assert.equal(taskProfile.requiresParentExpansion, false);
  assert.deepEqual(
    taskProfile.actionSteps.map((step) => step.text),
    ["Proceed With Request", "Proceed with Request", "OK"]
  );
  assert.ok(
    taskProfile.actionSteps[0].selectors.includes(
      '[id="__button16-content"]'
    )
  );
  assert.ok(
    taskProfile.actionSteps[1].selectors.includes(
      '[id="__component1---ObjectPage--dialogButtonSubmit-content"]'
    )
  );
  assert.ok(
    taskProfile.actionSteps[2].selectors.includes(
      '[id="__mbox-btn-0-content"]'
    )
  );
  assert.equal(taskProfile.actionSteps[2].waitTimeoutMs, 120000);
});

test("Review Sub-Ticket Resolution retains the existing Decision flow", () => {
  const taskProfile = profile.resolvePoDecisionTaskProfile(
    "Review Sub-Ticket Resolution"
  );

  assert.equal(
    taskProfile.interactionMode,
    profile.PO_DECISION_TASK_INTERACTION_MODES.DECISION_CHILD_ROW
  );
  assert.equal(taskProfile.columnRole, "Decision");
  assert.equal(taskProfile.rowLevel, "2");
  assert.equal(taskProfile.requiresParentExpansion, true);
  assert.equal(taskProfile.actionSteps, undefined);
});

test("Proceed with Request accepts Case Number-only and optional PO workbook rows", () => {
  const rows = workbook.normalizeSapBtpTaskWorkbookRows([
    { "Case Number": "10705397" },
    { "Case Number": "10705398", PO: "0012345678" },
  ]);
  const taskProfile = profile.resolvePoDecisionTaskProfile(
    "Proceed with Request"
  );

  assert.deepEqual(
    rows.map(({ rowIndex, caseNumber, po, decision }) => ({
      rowIndex,
      caseNumber,
      po,
      decision,
    })),
    [
      {
        rowIndex: 2,
        caseNumber: "10705397",
        po: "",
        decision: "",
      },
      {
        rowIndex: 3,
        caseNumber: "10705398",
        po: "0012345678",
        decision: "",
      },
    ]
  );
  assert.deepEqual(
    workbook.validateSapBtpCaseEntriesForTaskProfile(rows, taskProfile),
    {
      ok: true,
      missingRows: [],
      error: "",
    }
  );
});

test("Decision-based Task Types still require PO and Decision", () => {
  const rows = workbook.normalizeSapBtpTaskWorkbookRows([
    { "Case Number": "10705397" },
  ]);
  const taskProfile = profile.resolvePoDecisionTaskProfile(
    "Review Sub-Ticket Resolution"
  );
  const validation = workbook.validateSapBtpCaseEntriesForTaskProfile(
    rows,
    taskProfile
  );

  assert.equal(validation.ok, false);
  assert.deepEqual(validation.missingRows, [
    {
      rowIndex: 2,
      missingColumns: ["PO", "Decision"],
    },
  ]);
  assert.match(validation.error, /PO 和 Decision/);
  assert.match(validation.error, /Proceed with Request 类型仅需要 Case Number/);
});

test("Proceed with Request uses bounded UI5 confirmation retries and no PO expansion", () => {
  const serverSource = fs.readFileSync(serverPath, "utf8");
  const processStart = serverSource.indexOf(
    "async function processProceedWithRequestCase("
  );
  const processEnd = serverSource.indexOf(
    "async function processHandleRequestFeedbackCase("
  );
  const processSource = serverSource.slice(processStart, processEnd);

  assert.ok(processStart > 0);
  assert.match(
    serverSource,
    /PROCEED_WITH_REQUEST_MAX_ATTEMPTS = 3/
  );
  assert.match(
    serverSource,
    /const proceedWithRequestFlow = taskProfile\.interactionMode ===\s*PO_DECISION_TASK_INTERACTION_MODES\.PROCEED_WITH_REQUEST_CONFIRMATION/
  );
  assert.match(
    serverSource,
    /const caseEntries = normalizeSapBtpTaskWorkbookRows\(rows\)/
  );
  assert.match(
    serverSource,
    /validateSapBtpCaseEntriesForTaskProfile\(\s*orderedEntries,\s*taskProfile/
  );
  assert.match(
    serverSource,
    /if \(proceedWithRequestFlow\) \{\s*proceedWithRequestResult = await processProceedWithRequestCase/
  );
  assert.match(processSource, /findExactVisibleTextTarget\(/);
  assert.match(processSource, /actionSteps\.length - 1/);
  assert.match(processSource, /waitForTaskProfileActionStepHidden\(/);
  assert.match(
    processSource,
    /verificationMode: "proceed-with-request-final-ok-dismissed"/
  );
  assert.match(processSource, /showAutomationBadge\(appPage/);
  assert.match(processSource, /progressCompletedCount/);
  assert.doesNotMatch(processSource, /preparePoDecisionViewportBatch/);
  assert.doesNotMatch(processSource, /findPoRowByLevel/);
  assert.doesNotMatch(processSource, /treeIcon|aria-expanded/);
  assert.doesNotMatch(processSource, /saveOpenInAppChanges/);
  assert.doesNotMatch(processSource, /collapsePoDecision/);
});

test("Proceed with Request completion checkpoints the Case and returns to the shared loop", () => {
  const serverSource = fs.readFileSync(serverPath, "utf8");

  assert.match(
    serverSource,
    /Proceed with Request finished after the final OK dialog was dismissed/
  );
  assert.match(
    serverSource,
    /await persistPoDecisionCaseCheckpoint\(checkpointContext, group, saveResult\)/
  );
  assert.match(
    serverSource,
    /Case \$\{group\.caseNumber\} 已完成 Proceed with Request，正在进入下一个 Case/
  );
  assert.match(
    serverSource,
    /if \(index < caseGroups\.length - 1\) \{\s*await restoreTaskCenterAfterOpen/
  );
});
