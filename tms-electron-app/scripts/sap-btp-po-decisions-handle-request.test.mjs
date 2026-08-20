import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const appRoot = fileURLToPath(
  new URL("../automation-apps/microsoft-login-n8n-demo/", import.meta.url)
);
const serverPath = path.join(appRoot, "server.mjs");
const profilePath = path.join(appRoot, "shared", "po-decision-task-profile.mjs");
const profile = await import(pathToFileURL(profilePath).href);

test("Task Center row resolves Handle Request before Open in App", () => {
  assert.equal(
    profile.extractTaskCenterTaskType(
      "GTS86696-3 - Handle Request",
      "GTS86696-3",
      ["Provide Feedback", "Handle Request", "Review Sub-Ticket Resolution"]
    ),
    "Handle Request"
  );
  assert.equal(
    profile.extractTaskCenterTaskType(
      "GTS86696-30 - Handle Request",
      "GTS86696-3",
      ["Handle Request"]
    ),
    ""
  );
});

test("Handle Request maps Excel Accept to Feedback Resolved without expanding", () => {
  const taskProfile = profile.resolvePoDecisionTaskProfile("Handle Request");
  assert.equal(
    taskProfile.interactionMode,
    profile.PO_DECISION_TASK_INTERACTION_MODES.HANDLE_REQUEST_FEEDBACK_PARENT_ROW
  );
  assert.equal(taskProfile.columnRole, "Feedback");
  assert.equal(taskProfile.rowLevel, "1");
  assert.equal(taskProfile.requiresParentExpansion, false);
  assert.deepEqual(taskProfile.availableOptions, ["Reject", "Resolved"]);
  assert.equal(
    profile.resolvePoDecisionTaskUiValue("Handle Request", "Accept"),
    "Resolved"
  );
  assert.equal(
    profile.resolvePoDecisionTaskUiValue("Handle Request", "Resolved"),
    "Resolved"
  );
  assert.equal(
    profile.resolvePoDecisionTaskUiValue("Handle Request", "Reject"),
    "Reject"
  );
  assert.equal(
    profile.resolvePoDecisionTaskUiValue("Handle Request", "aCcEpT"),
    "Resolved"
  );
  assert.equal(
    profile.resolvePoDecisionTaskUiValue("Handle Request", "rEjEcT"),
    "Reject"
  );
});

test("other Task Types retain the existing child-row Decision flow", () => {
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
  assert.equal(
    profile.resolvePoDecisionTaskUiValue(
      "Review Sub-Ticket Resolution",
      "Resolved"
    ),
    "Accept"
  );
});

test("Handle Request production path targets parent Feedback and has bounded readback", () => {
  const serverSource = fs.readFileSync(serverPath, "utf8");
  const applyStart = serverSource.indexOf(
    "async function applyHandleRequestFeedbackInApp("
  );
  const applyEnd = serverSource.indexOf(
    "async function findHandleRequestFeedbackEditor("
  );
  const applySource = serverSource.slice(applyStart, applyEnd);
  const readbackStart = serverSource.indexOf(
    "async function readHandleRequestFeedbackBatchFromRealDom("
  );
  const readbackEnd = serverSource.indexOf(
    "async function verifyHandleRequestFeedbackCaseInBrowser("
  );
  const readbackSource = serverSource.slice(readbackStart, readbackEnd);

  assert.ok(applyStart > 0);
  assert.match(serverSource, /extractTaskCenterTaskType\(/);
  assert.match(serverSource, /taskTypeResolvedBeforeOpenInApp: true/);
  assert.match(serverSource, /HANDLE_REQUEST_FEEDBACK_PARENT_ROW/);
  assert.match(applySource, /findPoRowByLevel\(appPage, po, "1"/);
  assert.match(applySource, /resolvePoDecisionTaskUiValue\(taskType, decision\)/);
  assert.match(applySource, /selectExactPoDecisionOption\(editor, feedbackValue, 6000\)/);
  assert.doesNotMatch(applySource, /treeIcon|aria-expanded|ensurePoDecisionChildEditorInViewport/);
  assert.match(serverSource, /data-sap-ui-colid\*='feedback_ID'/);
  assert.match(serverSource, /optionTextsEqualIgnoreCase\(optionText, desiredValue\)/);
  assert.match(serverSource, /toLocaleLowerCase\("en-US"\)/);
  assert.match(readbackSource, /tr\[role='row'\]\[aria-level='1'\]/);
  assert.match(readbackSource, /semanticFeedbackColumn/);
  assert.doesNotMatch(readbackSource, /table\.expand\(|aria-level='2'/);
  assert.match(serverSource, /verifyHandleRequestFeedbackCaseInBrowser\(/);
  assert.match(serverSource, /repairHandleRequestFeedbackReadbackFailures\(/);
  assert.match(serverSource, /PO_DECISION_VIEWPORT_MAX_ATTEMPTS/);
});
