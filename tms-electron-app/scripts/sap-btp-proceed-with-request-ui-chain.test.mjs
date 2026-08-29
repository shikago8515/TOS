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
const uiMode = await import(pathToFileURL(
  path.join(moduleRoot, "proceed-with-request-ui-mode.mjs")
).href);
const sapModule = await import(pathToFileURL(
  path.join(moduleRoot, "index.mjs")
).href);
const taskCenterActions = await import(pathToFileURL(
  path.join(moduleRoot, "task-center-case-action.mjs")
).href);
const taskProfiles = await import(pathToFileURL(
  path.join(appRoot, "shared", "po-decision-task-profile.mjs")
).href);

test("exact Proceed with Request sheet selects the independent UI chain", () => {
  assert.equal(uiMode.isProceedWithRequestUiSheetName("Proceed with Request"), true);
  assert.equal(uiMode.isProceedWithRequestUiSheetName(" proceed  WITH request "), true);
  assert.equal(uiMode.isProceedWithRequestUiSheetName("PO Decision"), false);
  assert.equal(
    uiMode.findProceedWithRequestUiSheetName([
      "Instructions",
      "PO Decision",
      "Proceed with Request",
    ]),
    "Proceed with Request"
  );
});

test("independent UI chain reads only Case Number and ignores old PO fields", () => {
  const validation = uiMode.validateProceedWithRequestUiRows([
    { "Case Number": "10773307", PO: "", Decision: "" },
    { "case_number": "10773308", PO: "0900000001", Decision: "Reject" },
    { "Case Number": "" },
  ]);

  assert.equal(validation.ok, true);
  assert.deepEqual(
    validation.entries.map((entry) => ({
      rowIndex: entry.rowIndex,
      caseNumber: entry.caseNumber,
      po: entry.po,
      decision: entry.decision,
    })),
    [
      { rowIndex: 2, caseNumber: "10773307", po: "", decision: "" },
      { rowIndex: 3, caseNumber: "10773308", po: "", decision: "" },
    ]
  );
  const cloneOneSelectors = taskCenterActions.buildTaskCenterCaseActionSelectors(
    "application-taskcenter-display-component---inboxTable--tableItem-__clone1",
    "menu"
  );
  assert.equal(
    cloneOneSelectors[0],
    "button[id$='responseOptionsButtonMenu-__clone1-internalSplitBtn-arrowButton']"
  );
  assert.doesNotMatch(cloneOneSelectors[0], /id\*=/);
  assert.equal(uiMode.validateProceedWithRequestUiRows([
    { PO: "0900000001", Decision: "Accept" },
  ]).ok, false);
});

test("SAP module dispatches only the named sheet to the new workflow mode", async () => {
  const proceedRows = [{ "Case Number": "10773307" }];
  Object.defineProperty(proceedRows, "sourceSheetName", {
    value: "Proceed with Request",
  });
  const oldRows = [{ "Case Number": "10773308", PO: "1", Decision: "Accept" }];
  Object.defineProperty(oldRows, "sourceSheetName", {
    value: "PO Decision",
  });
  const capturedOptions = [];
  const handler = sapModule.createSapBtpLoginHandler(
    createHandlerDeps(capturedOptions)
  );

  await handler({ rows: proceedRows }, {});
  await handler({ rows: oldRows }, {});

  assert.equal(
    capturedOptions[0].workflowMode,
    uiMode.PROCEED_WITH_REQUEST_UI_WORKFLOW_MODE
  );
  assert.equal(
    capturedOptions[0].workflowLabel,
    uiMode.PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL
  );
  assert.equal(capturedOptions[1].workflowMode, undefined);
});

test("new chain uses row-bound UI5 menu DOM and disables Claim", () => {
  assert.deepEqual(
    taskCenterActions.buildTaskCenterOpenInAppMenuSelectors(
      "application-taskcenter-display-component---inboxTable--tableItem-__clone100"
    ),
    [
      "[id$='ResponseOptionsMenu-__clone100-menuWrapper'] li[role='menuitem']",
      "[id$='ResponseOptionsMenu-__clone100'] li[role='menuitem']",
    ]
  );

  const serverSource = fs.readFileSync(serverPath, "utf8");
  const newFlowStart = serverSource.indexOf("async function runProceedWithRequestUiFlow(");
  const oldFlowStart = serverSource.indexOf("async function runTaskCenterSearchFlow(");
  const newFlowSource = serverSource.slice(newFlowStart, oldFlowStart);
  assert.ok(newFlowStart > 0);
  assert.match(newFlowSource, /claimTaskCenter:\s*false/);
  assert.match(newFlowSource, /claimDetail:\s*false/);
  assert.match(newFlowSource, /translationSafeMenuOnly:\s*true/);
  assert.match(newFlowSource, /processProceedWithRequestCase\(/);
  assert.doesNotMatch(newFlowSource, /executeProceedWithRequestCasesByApi\(/);
  assert.match(serverSource, /submissionMayHaveOccurred/);
  assert.match(
    serverSource,
    /!submissionMayHaveOccurred\s*&&\s*attempt < PROCEED_WITH_REQUEST_MAX_ATTEMPTS/
  );
});

test("Proceed action steps use original structural UI5 selectors", () => {
  const profile = taskProfiles.resolvePoDecisionTaskProfile(
    "Proceed with Request"
  );
  assert.equal(profile.actionSteps.length, 3);
  assert.equal(profile.actionSteps[0].matchStrategy, "exact-text");
  assert.ok(profile.actionSteps.slice(1).every((step) => {
    return step.matchStrategy === "selector-only";
  }));
  const selectors = profile.actionSteps.flatMap((step) => step.selectors).join("\n");
  assert.match(selectors, /#__bar1/);
  assert.match(selectors, /--dialogButtonSubmit/);
  assert.match(selectors, /__mbox-btn-/);
  assert.doesNotMatch(selectors, /在应用中打开|确定|领取/);
  assert.deepEqual(profile.actionSteps[2].requiredUi5TextTokens, [
    "proceed with request",
    "successfully performed",
  ]);
});

test("old PO Decision flow remains the OData-first flow", () => {
  const serverSource = fs.readFileSync(serverPath, "utf8");
  const oldFlowStart = serverSource.indexOf("async function runTaskCenterSearchFlow(");
  const oldFlowEnd = serverSource.indexOf(
    "async function loadPoDecisionBatchCheckpoint(",
    oldFlowStart
  );
  const oldFlowSource = serverSource.slice(oldFlowStart, oldFlowEnd);
  assert.match(oldFlowSource, /executeProceedWithRequestCasesByApi\(/);
  assert.match(oldFlowSource, /系统不会打开子页面或回退到弹窗点击/);
  assert.doesNotMatch(
    oldFlowSource,
    /proceedWithRequestResult = await processProceedWithRequestCase/
  );
});

function createHandlerDeps(capturedOptions) {
  let runSequence = 0;
  return {
    readJsonBody: async (req) => ({ rows: req.rows }),
    authorize: () => {},
    extractRowsFromWorkbookPayload: (body) => body.rows,
    normalizeRunOptions: () => ({}),
    normalizeUploadFileName: () => "test.xlsx",
    createRunId: () => `run-${++runSequence}`,
    registerActiveRun: (run) => run,
    unregisterActiveRun: () => {},
    setActiveRun: (run) => run,
    runLogin: async (rows, options) => {
      capturedOptions.push(options);
      return {
        ok: true,
        loginSuccess: true,
        generatedAt: new Date().toISOString(),
        uploadedRowCount: rows.length,
        finalUrl: "https://example.invalid/",
        taskCenter: null,
      };
    },
    persistRunArtifacts: async () => ({}),
    attachActiveRunMetadata: () => ({}),
    setLastRun: () => {},
    sendJson: () => {},
  };
}
