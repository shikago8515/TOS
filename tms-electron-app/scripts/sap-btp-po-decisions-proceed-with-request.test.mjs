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
const workbookPath = path.join(
  appRoot,
  "modules",
  "sap-btp-login",
  "workbook.mjs"
);
const apiPath = path.join(
  appRoot,
  "modules",
  "sap-btp-login",
  "proceed-with-request-api.mjs"
);
const probePlanPath = path.join(
  appRoot,
  "modules",
  "sap-btp-login",
  "proceed-with-request-probe-plan.mjs"
);
const profile = await import(pathToFileURL(profilePath).href);
const workbook = await import(pathToFileURL(workbookPath).href);
const api = await import(pathToFileURL(apiPath).href);
const probePlan = await import(pathToFileURL(probePlanPath).href);

test("Task Center row resolves Proceed with Request with an exact Case boundary", () => {
  assert.equal(
    profile.extractTaskCenterTaskType(
      "10705397 - Proceed with Request",
      "10705397",
      ["Review Sub-Ticket Resolution", "Proceed with Request"]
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
  assert.equal(
    api.extractProceedWithRequestCaseNumber(
      "10705397 - Proceed with Request"
    ),
    "10705397"
  );
  assert.equal(
    api.extractProceedWithRequestCaseNumber(
      "10705397 - Review Sub-Ticket Resolution"
    ),
    ""
  );
});

test("Proceed with Request uses the discovered OData V2 action", () => {
  const requestId = "59c8785d-85b9-11f1-a0fc-eeee0a996138";
  const taskId = "979320d6-8749-11f1-a2f3-eeee0a8c4c39";
  const actionPath = api.buildProceedWithRequestActionPath(requestId, taskId);

  assert.equal(
    actionPath,
    "/zscpoadecfs.comadidasproductsupplyzscpoadecfs/v2/make-decisions/" +
      "ProcessRequests_Head_ProceedWithRequestAction?" +
      `RequestID=guid'${requestId}'&userTaskId=guid'${taskId}'`
  );
  assert.doesNotMatch(actionPath, /trackingNumber|documentHandoverDate/);
  assert.doesNotMatch(actionPath, /dialogButtonSubmit|__mbox|Open in App/);
  assert.equal(api.PROCEED_WITH_REQUEST_CONCURRENCY, 4);
  assert.equal(api.PROCEED_WITH_REQUEST_EXECUTION_MODE, "sap-odata-request");
});

test("Proceed with Request submits Case-level actions with a four-worker cap", async () => {
  const cases = Array.from({ length: 9 }, (_, index) => ({
    caseNumber: String(10710001 + index),
    taskId: makeGuid("10", index + 1),
    requestId: makeGuid("20", index + 1),
  }));
  const stateByTaskId = new Map(
    cases.map((item) => [item.taskId, "READY"])
  );
  const submittedPaths = [];
  const progressUpdates = [];
  let activeActions = 0;
  let maximumActiveActions = 0;

  const request = async (requestOptions) => {
    if (requestOptions.operation === "list-task-center-tasks") {
      return jsonResponse(200, cases.map((item) => ({
        subject: `${item.caseNumber} - Proceed with Request`,
        localId: item.taskId,
        status: "READY",
      })));
    }
    if (requestOptions.operation === "fetch-make-decisions-csrf") {
      return {
        status: 200,
        ok: true,
        text: "",
        csrfToken: "csrf-token",
      };
    }
    const item = cases.find((candidate) => requestOptions.path.includes(
      candidate.taskId
    ));
    assert.ok(item, `Expected a known task in ${requestOptions.path}`);
    if (requestOptions.operation === "read-workflow-task") {
      return jsonResponse(200, {
        d: {
          TaskDefinitionID: api.PROCEED_WITH_REQUEST_TASK_DEFINITION_ID,
          TaskDefinitionName: "Proceed with Request",
          Status: stateByTaskId.get(item.taskId),
          InstanceID: item.taskId,
          GUI_Link:
            "sapui5://zscpoadecfs.comadidasproductsupplyzscpoadecfs/" +
            `com.adidas.productsupply.zscpoadecfs?workflowId=${item.requestId}`,
        },
      });
    }
    if (requestOptions.operation === "read-process-request-head") {
      return jsonResponse(200, {
        d: {
          RequestID: item.requestId,
          BTPTicketNumber: item.caseNumber,
          userTaskId: item.taskId,
        },
      });
    }
    if (requestOptions.operation === "submit-proceed-with-request") {
      submittedPaths.push(requestOptions.path);
      assert.equal(requestOptions.method, "POST");
      assert.equal(requestOptions.csrfToken, "csrf-token");
      activeActions += 1;
      maximumActiveActions = Math.max(maximumActiveActions, activeActions);
      await new Promise((resolve) => setTimeout(resolve, 20));
      stateByTaskId.set(item.taskId, "COMPLETED");
      activeActions -= 1;
      return { status: 204, ok: true, text: "" };
    }
    if (requestOptions.operation === "verify-workflow-task-completion") {
      return jsonResponse(200, {
        d: {
          Status: stateByTaskId.get(item.taskId),
        },
      });
    }
    throw new Error(`Unexpected operation ${requestOptions.operation}`);
  };

  const result = await api.executeProceedWithRequestCasesByApi(
    null,
    cases.map((item) => ({
      caseNumber: item.caseNumber,
      entries: [{ rowIndex: 2, caseNumber: item.caseNumber }],
    })),
    {
      request,
      wait: async () => {},
      onProgress: async (progress) => {
        progressUpdates.push(progress);
      },
    }
  );

  assert.equal(result.completedCount, 9);
  assert.equal(result.failedCount, 0);
  assert.equal(result.concurrency, 4);
  assert.equal(submittedPaths.length, 9);
  assert.equal(maximumActiveActions, 4);
  assert.ok(
    progressUpdates.some((progress) => progress.currentTickets.length === 4)
  );
  assert.ok(
    progressUpdates.every(
      (progress) => progress.currentTickets.length <= 4
    )
  );
  assert.ok(result.results.every((item) => {
    return item.executionMode === "sap-odata-request" &&
      item.verificationMode === "proceed-with-request-odata-action";
  }));
});

test("Proceed action is not resubmitted after HTTP success while status propagates", async () => {
  const caseNumber = "10718438";
  const taskId = "979320d6-8749-11f1-a2f3-eeee0a8c4c39";
  const requestId = "59c8785d-85b9-11f1-a0fc-eeee0a996138";
  let submitCount = 0;
  const request = async (requestOptions) => {
    if (requestOptions.operation === "read-workflow-task") {
      return jsonResponse(200, {
        d: {
          TaskDefinitionID: api.PROCEED_WITH_REQUEST_TASK_DEFINITION_ID,
          TaskDefinitionName: "Proceed with Request",
          Status: "READY",
          InstanceID: taskId,
          GUI_Link: `sapui5://app?workflowId=${requestId}`,
        },
      });
    }
    if (requestOptions.operation === "read-process-request-head") {
      return jsonResponse(200, {
        d: {
          RequestID: requestId,
          BTPTicketNumber: caseNumber,
          userTaskId: taskId,
        },
      });
    }
    if (requestOptions.operation === "fetch-make-decisions-csrf") {
      return { status: 200, csrfToken: "token", text: "" };
    }
    if (requestOptions.operation === "submit-proceed-with-request") {
      submitCount += 1;
      return { status: 204, text: "" };
    }
    if (requestOptions.operation === "verify-workflow-task-completion") {
      return jsonResponse(200, { d: { Status: "READY" } });
    }
    throw new Error(`Unexpected operation ${requestOptions.operation}`);
  };

  const result = await api.executeProceedWithRequestCaseByApi(
    request,
    { caseNumber, entries: [{ caseNumber }] },
    { taskId },
    {
      maxAttempts: 3,
      verificationAttempts: 2,
      verificationWaitMs: 1,
      wait: async () => {},
    }
  );

  assert.equal(result.ok, false);
  assert.equal(result.accepted, true);
  assert.equal(submitCount, 1);
  assert.match(result.error, /不会再次发送动作请求/);
});

test("Proceed accepts Case Number-only while Review still requires PO and Decision", () => {
  const rows = workbook.normalizeSapBtpTaskWorkbookRows([
    { "Case Number": "10705397" },
    { "Case Number": "10705398", PO: "0012345678" },
  ]);
  const proceedProfile = profile.resolvePoDecisionTaskProfile(
    "Proceed with Request"
  );
  assert.equal(
    workbook.validateSapBtpCaseEntriesForTaskProfile(rows, proceedProfile).ok,
    true
  );

  const reviewRows = workbook.normalizeSapBtpTaskWorkbookRows([
    { "Case Number": "10705399" },
  ]);
  const reviewProfile = profile.resolvePoDecisionTaskProfile(
    "Review Sub-Ticket Resolution"
  );
  const validation = workbook.validateSapBtpCaseEntriesForTaskProfile(
    reviewRows,
    reviewProfile
  );
  assert.equal(validation.ok, false);
  assert.deepEqual(validation.missingRows, [
    {
      rowIndex: 2,
      missingColumns: ["PO", "Decision"],
    },
  ]);
});

test("Proceed API discovery is skipped when every Excel Task Type is explicitly non-Proceed", () => {
  const provideFeedbackRows = workbook.normalizeSapBtpTaskWorkbookRows([
    { "Case Number": "10734443", "Task Type": "Provide Feedback" },
    { "Case Number": "10734520", "Task Type": " provide   feedback " },
  ]);
  assert.equal(provideFeedbackRows[0].taskTypeHint, "Provide Feedback");
  assert.deepEqual(probePlan.planProceedWithRequestApiProbe(provideFeedbackRows), {
    required: false,
    reason: "all-explicitly-non-proceed",
    unknownCaseNumbers: [],
    proceedCaseNumbers: [],
  });

  assert.equal(
    probePlan.planProceedWithRequestApiProbe([
      { caseNumber: "10705397", taskTypeHint: "" },
    ]).required,
    true
  );
  assert.deepEqual(
    probePlan.planProceedWithRequestApiProbe([
      { caseNumber: "10705398", taskTypeHint: "PROCEED WITH REQUEST" },
      { caseNumber: "10705399", taskTypeHint: "Provide Feedback" },
    ]).proceedCaseNumbers,
    ["10705398"]
  );
});

test("main flow conditionally performs the API batch before Task Center and refuses UI fallback", () => {
  const serverSource = fs.readFileSync(serverPath, "utf8");
  const apiSource = fs.readFileSync(apiPath, "utf8");
  const flowStart = serverSource.indexOf(
    "async function runTaskCenterSearchFlow("
  );
  const flowEnd = serverSource.indexOf(
    "async function loadPoDecisionBatchCheckpoint("
  );
  const flowSource = serverSource.slice(flowStart, flowEnd);
  const directBatchIndex = flowSource.indexOf(
    "executeProceedWithRequestCasesByApi("
  );
  const openTaskCenterIndex = flowSource.indexOf(
    "await openTaskCenter("
  );

  assert.ok(flowStart > 0);
  assert.ok(directBatchIndex > 0);
  assert.ok(openTaskCenterIndex > directBatchIndex);
  assert.match(flowSource, /proceedWithRequestProbePlan\.required/);
  assert.match(
    flowSource,
    /concurrency:\s*PROCEED_WITH_REQUEST_CONCURRENCY/
  );
  assert.match(apiSource, /currentTickets/);
  assert.match(flowSource, /progressCompletedCount/);
  assert.match(flowSource, /系统不会打开子页面或回退到弹窗点击/);
  assert.doesNotMatch(
    flowSource,
    /proceedWithRequestResult = await processProceedWithRequestCase/
  );
  assert.match(
    flowSource,
    /validateSapBtpCaseEntriesForTaskProfile\(\s*orderedEntries,\s*taskProfile/
  );
});

function jsonResponse(status, payload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: JSON.stringify(payload),
  };
}

function makeGuid(prefix, value) {
  return `${prefix}000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}
