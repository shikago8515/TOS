"use strict";

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");


test("container exposes Debian Chromium through Playwright's Chrome channel path", async () => {
  const dockerfilePath = path.resolve(
    __dirname,
    "..",
    "..",
    "..",
    "..",
    "Dockerfile.n8n-playwright"
  );
  const dockerfile = await readFile(dockerfilePath, "utf8");

  assert.match(dockerfile, /\bchromium\b/);
  assert.match(
    dockerfile,
    /ln -s \/usr\/bin\/chromium \/opt\/google\/chrome\/chrome/
  );
  assert.match(dockerfile, /test -x \/opt\/google\/chrome\/chrome/);
  assert.doesNotMatch(
    dockerfile,
    /chown -R node:node [^\n]*\/opt\/(?:tos|n8n-custom-nodes)/,
    "read-only application trees must not be recursively copied into a new ownership layer"
  );
  assert.match(dockerfile, /chown -R node:node \/home\/node \/data/);
});

test("container patches Task Center request-first fallback without changing the desktop helper source", async () => {
  const deploymentRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const repositoryRoot = path.resolve(deploymentRoot, "..", "..");
  const patchPath = path.join(
    deploymentRoot,
    "patches",
    "patch-ticket-owner-task-center.mjs"
  );
  const sourcePath = path.join(
    repositoryRoot,
    "tms-electron-app",
    "automation-apps",
    "microsoft-login-n8n-demo",
    "modules",
    "ticket-owner-statistics",
    "task-center-page.mjs"
  );
  const odataSourcePath = path.join(path.dirname(sourcePath), "odata-lookups.mjs");
  const dockerfile = await readFile(
    path.join(deploymentRoot, "Dockerfile.n8n-playwright"),
    "utf8"
  );
  const original = await readFile(sourcePath, "utf8");
  const originalOData = await readFile(odataSourcePath, "utf8");
  const {
    patchTaskCenterSource,
    patchN8nODataSource,
    patchLegacyEarlyHoldDecisionHeadFallback,
  } = await import(
    pathToFileURL(patchPath).href
  );
  const { SELECTED_TICKET_OWNER_TASK_TYPES } = await import(
    pathToFileURL(odataSourcePath).href
  );
  const { createTicketOwnerLookupDeadlinePage } = await import(
    pathToFileURL(path.join(path.dirname(sourcePath), "lookup-deadline.mjs")).href
  );
  const patched = patchTaskCenterSource(original);
  const patchedOData = patchN8nODataSource(originalOData);
  const siblingFieldFillPattern = /    if \(includeProvideFeedbackFields\) \{\r?\n      const sharedFields = requestLookup\.provideFeedbackFields \|\| requestLookup;[\s\S]*?        crd: item\.crd \|\| sharedFields\.crd \|\| "",[\s\S]*?        requestedMot: item\.requestedMot \|\| sharedFields\.requestedMot \|\| "",[\s\S]*?        customerComments: item\.customerComments \|\| sharedFields\.customerComments \|\| "",\r?\n      \}\)\);\r?\n    \}\r?\n/;
  const originalReadyBlock = original.match(
    /const TASK_CENTER_READY_SELECTORS = \[(?<selectors>[\s\S]*?)\];/
  )?.groups?.selectors || "";
  const patchedReadyBlock = patched.match(
    /const TASK_CENTER_READY_SELECTORS = \[(?<selectors>[\s\S]*?)\];/
  )?.groups?.selectors || "";

  assert.match(originalReadyBlock, /\[id\*=['"]inboxTable['"]\]/);
  assert.match(original, /lowered\.includes\("go"\)/);
  assert.doesNotMatch(patchedReadyBlock, /\[id\*=['"]inboxTable['"]\]/);
  assert.match(patched, /\/\\bgo\\b\/i\.test\(bodyText\)/);
  assert.match(patched, /!await anyVisible\(page, filterArrowSelectors\)/);
  assert.doesNotMatch(original, /N8N_DIRECT_TASKS_PATH/);
  assert.doesNotMatch(original, /collectN8nDirectTaskCenterTasks/);
  assert.match(
    patched,
    /\/comsapbpminbox-service\.comsapbpmtcinbox\/task-center-service\/v1\/tasks/
  );
  assert.match(patched, /async function collectN8nDirectTaskCenterTasks/);
  assert.match(patched, /credentials: "include"/);
  assert.match(
    patched,
    /definitionRecords: await n8nWaitForTaskDefinitionRecords\(/,
    "the server adapter must wait for and reuse the Task Center field definitions captured by the desktop workflow"
  );
  assert.match(patched, /async function n8nWaitForTaskDefinitionRecords/);
  assert.match(patched, /includes\("\/taskDefinitions"\)/);
  assert.match(
    patched,
    /extractTaskCenterTasksFromRequestRecords\(\[\.\.\.definitionRecords, record\]\)/,
    "direct tasks must be decoded with their SAP task-definition field names"
  );
  assert.match(patched, /n8nDirectTaskCollection\.allTasks/);
  assert.match(patched, /SELECTED_TICKET_OWNER_TASK_TYPES/);
  assert.deepEqual(SELECTED_TICKET_OWNER_TASK_TYPES, [
    "Provide Feedback",
    "Review Main Ticket Resolution",
    "Review Sub-Ticket Resolution",
    "Handle Request",
    "Update System and Proceed with Request",
    "Proceed with Request",
    "Provide Information",
  ]);
  assert.match(
    originalOData,
    /const DEFAULT_REQUEST_LOOKUP_CONCURRENCY = 6;[\s\S]*?const MAX_REQUEST_LOOKUP_CONCURRENCY = 6;/
  );
  assert.match(
    patchedOData,
    /const DEFAULT_REQUEST_LOOKUP_CONCURRENCY = 6;[\s\S]*?const MAX_REQUEST_LOOKUP_CONCURRENCY = 6;/,
    "the isolated n8n executor must preserve the established six request workers"
  );
  assert.doesNotMatch(
    patchedOData,
    /const DEFAULT_REQUEST_LOOKUP_CONCURRENCY = 10;[\s\S]*?const MAX_REQUEST_LOOKUP_CONCURRENCY = 10;/
  );
  const decisionHelper = patchedOData.match(
    /async function lookupDecisionRequestItems[\s\S]*?(?=async function lookupDecisionRequestComments)/
  )?.[0] || "";
  assert.match(decisionHelper, /"\$expand": "Items"/);
  assert.doesNotMatch(decisionHelper, /N8N server split decision payload/);
  const splitDecisionFixture = originalOData.replace(
    "  const keyPath = `ProcessRequests_Head(guid'${escapeODataString(requestId)}')`;",
    [
      "  // N8N server split decision payload: legacy failed experiment",
      "  const keyPath = `ProcessRequests_Head(guid'${escapeODataString(requestId)}')`;",
    ].join("\n")
  );
  assert.notEqual(splitDecisionFixture, originalOData);
  const upgradedDecisionOData = patchN8nODataSource(splitDecisionFixture);
  const upgradedDecisionHelper = upgradedDecisionOData.match(
    /async function lookupDecisionRequestItems[\s\S]*?(?=async function lookupDecisionRequestComments)/
  )?.[0] || "";
  assert.match(upgradedDecisionHelper, /"\$expand": "Items"/);
  assert.doesNotMatch(upgradedDecisionHelper, /N8N server split decision payload/);
  assert.match(
    patchedOData,
    /if \(requestId\) \{\s*const requestLookup = isReviewMainTask/,
    "the transport-only fix must preserve the established task-type routing"
  );
  assert.match(
    originalOData,
    /if \(\s*!isReviewMainTask\s*&& base\.caseNumber\s*&& !resolvedRequestPoItems\s*\)/,
    "the shared module must only use the Case fallback when its request payload resolved no PO items"
  );
  assert.match(
    patchedOData,
    /if \(\s*!isReviewMainTask\s*&& base\.caseNumber\s*&& !resolvedRequestPoItems\s*\)/,
    "the n8n adapter must preserve the authoritative request-item guard"
  );
  assert.doesNotMatch(
    patchedOData,
    /if \(!isReviewMainTask && base\.caseNumber && \(!resolvedRequestPoItems \|\| poItems\.length <= 1\)\)/
  );
  assert.match(originalOData, /async function lookupReviewMainRequestItems/);
  assert.match(originalOData, /"MainAndSubProcessRequestItems"/);
  assert.match(originalOData, /async function lookupReviewMainWorkingNumbersByPo/);
  assert.match(originalOData, siblingFieldFillPattern);
  assert.match(originalOData, /isTransportModeChangeProvideFeedbackTask/);
  assert.match(originalOData, /extractProvideFeedbackRequestFieldsFromPayload/);
  const legacyDecisionHeadGuard =
    "if (includeEarlyHoldFields && !response?.ok && Number(response?.status || 0) === 400) {";
  const retryEveryFailedExpansionGuard =
    "if (includeEarlyHoldFields && !response?.ok) {";
  assert.equal(
    patchLegacyEarlyHoldDecisionHeadFallback(legacyDecisionHeadGuard),
    retryEveryFailedExpansionGuard,
    "an SAP 500 from Items,Comments must retry the same Head with Items only"
  );
  assert.equal(
    patchLegacyEarlyHoldDecisionHeadFallback(retryEveryFailedExpansionGuard),
    retryEveryFailedExpansionGuard,
    "the decision-head fallback upgrade must be idempotent"
  );
  const siblinglessOData = originalOData.replace(siblingFieldFillPattern, "");
  assert.notEqual(siblinglessOData, originalOData);
  assert.match(
    patchN8nODataSource(siblinglessOData),
    siblingFieldFillPattern,
    "the container patch must upgrade a running image that predates sibling PO field inheritance"
  );
  assert.match(
    originalOData,
    /export function requiresTicketOwnerDetailPage\(taskOrType\) \{[\s\S]*?void taskOrType;[\s\S]*?return false;/,
    "the shared collector must keep every supported type on the established request-only path"
  );
  assert.match(patchedOData, /N8N server request-only mode/);
  assert.match(
    patchedOData,
    /export function requiresTicketOwnerDetailPage\(\) \{[\s\S]*?return false;/,
    "the n8n adapter must keep every supported type on the authenticated request-only path"
  );
  assert.match(
    patchedOData,
    /async function lookupReviewSubRequestItems/,
    "the request-only patch must preserve the Review Sub-Ticket OData helper"
  );
  assert.doesNotMatch(
    patchedOData.match(
      /export function requiresTicketOwnerDetailPage[\s\S]*?(?=export function isReviewMainTicketResolutionTask)/
    )?.[0] || "",
    /isEarlyHoldShipmentProvideFeedbackTask|isReviewMainTicketResolutionTask/,
    "the scheduled n8n workflow must not route A or B into a child-page collector"
  );
  assert.match(patchedOData, /async function lookupReviewMainRequestItems/);
  assert.match(patchedOData, /"MainAndSubProcessRequestItems"/);
  assert.match(patchedOData, /"PurchaseOrdersExt"/);
  const exactPoHelper = patchedOData.match(
    /async function lookupWorkingNumberByPo[\s\S]*?(?=async function odataGetAllResults)/
  )?.[0] || "";
  assert.match(exactPoHelper, /N8N server exact PO lookup/);
  assert.match(exactPoHelper, /const entitySet = "PurchaseOrdersExt"/);
  assert.match(exactPoHelper, /`POContractNumber eq '\$\{escapedPo\}'`/);
  assert.doesNotMatch(exactPoHelper, /purchaseOrderNumber eq/);
  assert.doesNotMatch(exactPoHelper, /PurchaseOrderItems/);
  assert.match(patchedOData, /N8N server transient OData retry/);
  assert.doesNotMatch(originalOData, /N8N server OData auth bootstrap/);
  assert.match(patchedOData, /N8N server OData auth bootstrap/);
  assert.match(patchedOData, /N8N server Make Decisions app bootstrap/);
  assert.match(patchedOData, /await n8nEnsureODataAppShellSession\(page, supportedTasks\)/);
  assert.match(patchedOData, /normalizeComparable\(task\?\.taskType\) === normalizeComparable\("Provide Feedback"\)/);
  assert.doesNotMatch(patchedOData, /url\.hash\.indexOf\("&\/detail_deep\/"\)/);
  assert.match(patchedOData, /new URL\(`\$\{path\}\$metadata`, location\.origin\)/);
  assert.match(patchedOData, /Make Decisions metadata probe returned HTTP/);
  assert.match(patchedOData, /const n8nODataAppShellReadyContexts = new WeakSet/);
  assert.match(patchedOData, /const n8nODataAppShellPages = new WeakMap/);
  assert.match(patchedOData, /const n8nODataAppShellUrls = new WeakMap/);
  assert.match(patchedOData, /const n8nODataRequestOrigins = new WeakMap/);
  assert.match(patchedOData, /const n8nODataAuthBootstrapPromises = new WeakMap/);
  assert.match(patchedOData, /async function n8nEnsureODataAppShellSession/);
  assert.match(patchedOData, /function n8nResolveODataRequestPage/);
  assert.match(patchedOData, /function n8nResolveODataRequestOrigin/);
  assert.match(patchedOData, /async function n8nResetODataAppShellSession/);
  assert.match(patchedOData, /new URL\(path, requestOrigin \|\| window\.location\.origin\)/);
  assert.match(
    patchedOData,
    /async function n8nODataGetOnce[\s\S]*?page\.evaluate\(async \(\{ path, query, requestTimeoutMs, requestOrigin \}\)[\s\S]*?requestTimeoutMs: Math\.max\(1, Math\.min\(DEFAULT_ODATA_REQUEST_TIMEOUT_MS, n8nRemainingODataBudgetMs\(page\)\)\), requestOrigin/,
    "entity-set page fetch must pass its stable origin into the browser evaluation context"
  );
  assert.match(
    patchedOData,
    /async function n8nODataGetPathOnce[\s\S]*?page\.evaluate\(async \(\{ path, query, requestTimeoutMs, requestOrigin \}\)[\s\S]*?requestTimeoutMs: Math\.max\(1, Math\.min\(DEFAULT_ODATA_REQUEST_TIMEOUT_MS, n8nRemainingODataBudgetMs\(page\)\)\), requestOrigin/,
    "path page fetch must pass its stable origin into the browser evaluation context"
  );
  assert.match(
    patchedOData,
    /channel: response\?\.channel \|\| ""/,
    "archived diagnostics must record which request channel produced each attempt"
  );
  assert.match(patchedOData, /const url = new URL\(path, stableOrigin\)/);
  assert.match(patchedOData, /n8nODataGetOnce\([\s\S]*?page,[\s\S]*?basePath,[\s\S]*?entitySet/);
  assert.match(patchedOData, /n8nODataGetPathOnce\([\s\S]*?page,[\s\S]*?path/);
  assert.match(patchedOData, /async function n8nEnsureODataServiceSession/);
  assert.match(patchedOData, /No task child page is opened/);
  assert.match(
    patchedOData,
    /status === 0 \|\| status === 408 \|\| status === 425 \|\| status === 429 \|\| status >= 500/,
    "temporary SAP 5xx and throttling responses must retry before fields are treated as absent"
  );
  assert.match(patchedOData, /requestViaPage\(\{ timeoutMs: 30000 \}\)/);
  assert.doesNotMatch(patchedOData, /N8N server Make Decisions compatibility/);
  assert.doesNotMatch(patchedOData, /useTaskCenterPageOnly|useCallerPage|task-center-page-fetch/);
  assert.match(patchedOData, /force: true,[\s\S]*?timeoutMs: remainingMs,[\s\S]*?channel: "context-retry"/);
  assert.match(patchedOData, /Number\(options\?\.timeoutMs\) \|\| 15000/);
  assert.match(patchedOData, /const n8nODataContextCircuitBreakers = new WeakMap/);
  assert.match(patchedOData, /n8nResolveBudgetedODataRequestPage/);
  assert.match(patchedOData, /__tosTicketOwnerLookupRemainingMs/);
  assert.match(patchedOData, /n8nODataGetOnce/);
  assert.match(patchedOData, /n8nODataGetPathOnce/);
  const authHelperPattern =
    /const n8nODataAppShellReadyContexts[\s\S]*?(?=async function n8nODataGetOnce)/;
  const authHelperSource = patchedOData.match(authHelperPattern)?.[0] || "";
  const odataLineEnding = patchedOData.includes("\r\n") ? "\r\n" : "\n";
  assert.match(authHelperSource, /async function odataGet/);
  let requestCount = 0;
  let contextProbeCount = 0;
  const contextProbeTimeouts = [];
  const requestOrigins = [];
  const requestPages = [];
  const authHtml = {
    ok: true,
    status: 200,
    json: null,
    textSnippet: "<html>locationAfterLogin oauth/authorize authentication.example.test</html>",
  };
  const jsonResponse = {
    ok: true,
    status: 200,
    json: { value: [{ POContractNumber: "0902600671" }] },
    textSnippet: "",
  };
  const {
    odataGet: simulatedODataGet,
    n8nIsODataAuthHtml,
    n8nEnsureODataAppShellSession,
    n8nResolveODataRequestPage,
    n8nResolveODataRequestOrigin,
  } = new Function(
    "n8nODataGetOnce",
    "normalizeText",
    "normalizeComparable",
    "MAIN_SERVICE_BASE",
    "DECISIONS_SERVICE_BASE",
    "createTicketOwnerLookupDeadlinePage",
    `${authHelperSource}\nreturn { odataGet, n8nIsODataAuthHtml, n8nEnsureODataAppShellSession, n8nResolveODataRequestPage, n8nResolveODataRequestOrigin };`
  )(async (...args) => {
    requestCount += 1;
    requestPages.push(args[0]);
    requestOrigins.push(args[4]);
    return requestCount <= 2 ? authHtml : jsonResponse;
  }, (value) => String(value ?? "").trim(), (value) => String(value ?? "").trim().toLowerCase(), "/main-service/", "/make-decisions/", createTicketOwnerLookupDeadlinePage);

  let appShellPageCount = 0;
  let appShellCloseCount = 0;
  const appShellUrls = [];
  const appShellPages = [];
  const appShellContext = {
    request: {
      async get(_url, options) {
        contextProbeCount += 1;
        contextProbeTimeouts.push(options?.timeout);
        if (contextProbeCount <= 2) {
          throw new Error("context transport timeout");
        }
        return {
          ok: () => true,
          status: () => 200,
          text: async () => JSON.stringify(jsonResponse.json),
        };
      },
    },
    async newPage() {
      appShellPageCount += 1;
      let currentUrl = "about:blank";
      let closed = false;
      const createdPage = {
        context: () => appShellContext,
        url: () => currentUrl,
        isClosed: () => closed,
        setUrl(value) {
          currentUrl = value;
        },
        async goto(url) {
          currentUrl = url;
          appShellUrls.push(url);
        },
        async waitForFunction() {},
        async waitForTimeout() {},
        async evaluate() {
          return {
            ok: true,
            status: 200,
            contentType: "application/xml",
            json: true,
          };
        },
        async close() {
          closed = true;
          appShellCloseCount += 1;
        },
      };
      appShellPages.push(createdPage);
      return createdPage;
    },
  };
  let taskCenterUrl = "https://launchpad.example.test/site#taskcenter-display";
  const appShellPage = {
    __tosTicketOwnerLookupRemainingMs: 5000,
    context: () => appShellContext,
    url: () => taskCenterUrl,
  };
  const appShellTasks = [{
    taskType: "Provide Feedback",
    uiLink: "https://launchpad.example.test/site#WorkflowTask-DisplayMyInbox?app=1&/detail_deep/NA/task-1/TaskCollection(...)"
  }];
  await n8nEnsureODataAppShellSession(appShellPage, appShellTasks);
  await n8nEnsureODataAppShellSession(appShellPage, appShellTasks);
  assert.equal(appShellPageCount, 1, "the Make Decisions app must bootstrap once per context");
  assert.equal(appShellCloseCount, 0, "the Make Decisions page must stay alive for request-scoped SAP context");
  assert.match(appShellUrls[0], /WorkflowTask-DisplayMyInbox/);
  assert.match(appShellUrls[0], /detail_deep/);
  assert.notEqual(n8nResolveODataRequestPage(appShellPage), appShellPage);
  const staleAppShellPage = n8nResolveODataRequestPage(appShellPage);
  staleAppShellPage.setUrl("about:blank");
  taskCenterUrl = "about:blank";
  assert.equal(
    n8nResolveODataRequestOrigin(staleAppShellPage),
    "https://launchpad.example.test",
    "the app-shell origin must survive even if SAP later blanks the retained page URL"
  );
  const simulatedResponses = await Promise.all([
    simulatedODataGet(appShellPage, "/main-service/", "ProcessRequest_SubTicket", {}),
    simulatedODataGet(appShellPage, "/main-service/", "ProcessRequest_SubTicket", {}),
  ]);
  const circuitResponse = await simulatedODataGet(
    appShellPage,
    "/main-service/",
    "ProcessRequest_SubTicket",
    {}
  );
  assert.equal(n8nIsODataAuthHtml(authHtml), true);
  assert.equal(appShellPageCount, 1, "request retry must not rebuild the one read-only bootstrap page");
  assert.equal(appShellCloseCount, 0, "the retained App Shell must remain available");
  assert.equal(staleAppShellPage.isClosed(), false);
  assert.equal(n8nResolveODataRequestPage(appShellPage), staleAppShellPage);
  assert.equal(
    contextProbeCount,
    4,
    "the service circuit skips later fast probes while forced final retries still use the remaining budget"
  );
  assert.deepEqual(
    contextProbeTimeouts,
    [5000, 5000, 5000, 5000],
    "both the fast probes and final context retries must stay inside the per-ticket budget"
  );
  assert.equal(requestPages.length, 3);
  assert.ok(
    requestPages.every((requestPage) => (
      requestPage !== appShellPage
      && requestPage.context() === appShellContext
      && Number.isFinite(Number(requestPage.__tosTicketOwnerLookupRemainingMs))
    )),
    "page fetch must run in the authenticated App Shell while inheriting the caller's remaining budget"
  );
  assert.equal(requestCount, 3);
  assert.deepEqual(
    requestOrigins,
    Array(3).fill("https://launchpad.example.test"),
    "every OData retry must receive a stable absolute origin instead of relying on window.location.origin"
  );
  assert.deepEqual(simulatedResponses, [
    {
      ...jsonResponse,
      textSnippet: JSON.stringify(jsonResponse.json),
      channel: "context-retry",
      error: "",
    },
    {
      ...jsonResponse,
      textSnippet: JSON.stringify(jsonResponse.json),
      channel: "context-retry",
      error: "",
    },
  ]);
  assert.deepEqual(circuitResponse, { ...jsonResponse, channel: "page-fetch" });
  assert.match(
    patchedOData,
    /response = await requestViaContext\(\);[\s\S]*?response = await requestViaPage\(\{ timeoutMs: 30000 \}\)[\s\S]*?requestViaContext\(\{[\s\S]*?force: true/,
    "a failed context probe must immediately fall back to the authenticated page fetch"
  );
  assert.match(
    patchedOData,
    /workflow\|request\|url\|link\|custom\|step\|context\|application\|task\|item\|mode\|transport\|podd\|delivery\|reason\|comment\|outcome/,
    "server diagnostics must retain the business-field keys needed to verify Early/Hold responses"
  );
  assert.match(
    patchedOData,
    /async function n8nODataRequestViaContext[\s\S]*?context\?\.request[\s\S]*?request\.get\(url\.toString\(\)/,
    "server OData reads must use the browser context request client and shared login cookies"
  );
  assert.match(
    patchedOData,
    /async \(requestOptions = \{\}\) => n8nODataRequestViaContext[\s\S]*?async \(requestOptions = \{\}\) => \{[\s\S]*?n8nODataGetOnce/,
    "context and page channels must be explicit and independently retryable"
  );
  const previousAuthlessRetryBlock = [
    "function n8nIsTransientODataResponse(response) {",
    "  const status = Number(response?.status || 0);",
    "  return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;",
    "}",
    "",
    "async function n8nWaitBeforeODataRetry() {}",
    "",
    "async function odataGet(page, basePath, entitySet, params = {}) {",
    "  return n8nODataGetOnce(page, basePath, entitySet, params);",
    "}",
    "",
  ].join(odataLineEnding);
  const previousAuthlessOData = patchedOData.replace(
    authHelperPattern,
    previousAuthlessRetryBlock
  );
  assert.doesNotMatch(previousAuthlessOData, /N8N server OData auth bootstrap/);
  const upgradedAuthOData = patchN8nODataSource(previousAuthlessOData);
  assert.match(upgradedAuthOData, /N8N server OData auth bootstrap/);
  assert.equal(patchN8nODataSource(upgradedAuthOData), upgradedAuthOData);
  assert.equal(
    patchN8nODataSource(patchedOData),
    patchedOData,
    "the n8n OData patch must be idempotent"
  );
  const mixedLineEndingOData = originalOData.replace("\n", "\r\n");
  assert.match(
    patchN8nODataSource(mixedLineEndingOData),
    /N8N server exact PO lookup/,
    "an older image with mixed line endings must remain upgradeable"
  );
  assert.match(
    patched,
    /const requestRows = requestFirst && !n8nDirectTaskCollection\?\.tasks\?\.length/,
    "direct Task Center records must not be passed to the generic cross-object row guesser"
  );
  assert.match(
    patched,
    /if \(requestFirst && taskListCounts\.filteredCount > 0 && !n8nDirectTaskCollection\?\.tasks\?\.length\)/,
    "direct task summaries must not be overwritten by the legacy hydration pass"
  );
  assert.match(
    patched,
    /const shouldCollectAllDetailTasks = !n8nDirectTaskCollection\?\.tasks\?\.length && \(/,
    "server direct mode must never claim or open task child pages"
  );
  assert.match(patched, /function n8nBuildDirectTaskRows/);
  assert.match(patched, /normalizeTicketPoItems\(/);
  assert.match(
    patched,
    /const combinedRows = n8nApplyTicketOwnerFieldPolicy\([\s\S]*?n8nDropResolvedEmptyPoRows\([\s\S]*?mergeTicketOwnerRows\(odataRows, detailRows, n8nDirectRows\)/,
    "a resolved PO collection must replace the same ticket's empty direct placeholder"
  );
  assert.match(patched, /function n8nApplyTicketOwnerFieldPolicy/);
  assert.match(patched, /function n8nDropResolvedEmptyPoRows/);
  const previousFieldPolicyAdapter = patched.replace(
    /    const combinedRows = n8nApplyTicketOwnerFieldPolicy\(\r?\n      n8nDropResolvedEmptyPoRows\(\r?\n        mergeTicketOwnerRows\(odataRows, detailRows, n8nDirectRows\)\r?\n      \)\r?\n    \);/,
    [
      "    const combinedRows = n8nDropResolvedEmptyPoRows(",
      "      mergeTicketOwnerRows(odataRows, detailRows, n8nDirectRows)",
      "    );",
    ].join(patched.includes("\r\n") ? "\r\n" : "\n")
  );
  assert.notEqual(previousFieldPolicyAdapter, patched);
  const upgradedFieldPolicyAdapter = patchTaskCenterSource(previousFieldPolicyAdapter);
  assert.match(
    upgradedFieldPolicyAdapter,
    /const combinedRows = n8nApplyTicketOwnerFieldPolicy\([\s\S]*?n8nDropResolvedEmptyPoRows\(/
  );
  assert.equal(
    patchTaskCenterSource(upgradedFieldPolicyAdapter),
    upgradedFieldPolicyAdapter
  );
  const deployedWithoutFieldPolicy = patched.replace(
    /function n8nApplyTicketOwnerFieldPolicy[\s\S]*?(?=function n8nDropResolvedEmptyPoRows)/,
    ""
  );
  assert.doesNotMatch(
    deployedWithoutFieldPolicy,
    /function n8nApplyTicketOwnerFieldPolicy/
  );
  assert.match(deployedWithoutFieldPolicy, /function n8nBuildDirectTaskRows/);
  const repairedDeployedFieldPolicy = patchTaskCenterSource(
    deployedWithoutFieldPolicy
  );
  assert.match(
    repairedDeployedFieldPolicy,
    /function n8nApplyTicketOwnerFieldPolicy/
  );
  assert.equal(
    patchTaskCenterSource(repairedDeployedFieldPolicy),
    repairedDeployedFieldPolicy
  );
  assert.match(
    patched,
    /const n8nCanonicalTaskCenterTasks = n8nDirectTaskCollection\?\.tasks\?\.length[\s\S]*extractTaskCenterTasksFromRequestRecords\(requestRecorder\.records\)[\s\S]*\.map\(n8nNormalizeDirectTaskSummary\)/,
    "direct rows must decode the final Task Center records after field definitions arrive"
  );
  assert.match(
    patched,
    /n8nBuildDirectTaskRows\(\s*n8nCanonicalTaskCenterTasks\.filter\(\(task\) => isTicketOwnerCandidate\(task\)\),\s*maxTicketCount\s*\)/,
    "direct rows must use the final definition-aware canonical tasks"
  );
  assert.doesNotMatch(
    patched,
    /n8nBuildDirectTaskRows\(n8nDirectTaskCollection\.tasks, maxTicketCount\)/
  );
  assert.match(patched, /function n8nFilterRecoveredFailedTickets/);
  assert.match(
    patched,
    /direct Task Center request returned no exportable rows; skipped child-page fallback/
  );
  assert.match(patched, /\.map\(n8nNormalizeDirectTaskSummary\)/);
  assert.match(patched, /function n8nNormalizeDirectTaskSummary/);
  assert.match(
    patched,
    /Math\.min\(300000, normalizeBrowserPageTimeoutMs\(timeoutMs\)\)/,
    "slow Beijing pages may wait up to five minutes"
  );
  assert.doesNotMatch(
    patched,
    /Math\.min\((?:20000|45000), normalizeBrowserPageTimeoutMs\(timeoutMs\)\)/
  );
  assert.match(
    patched,
    /const maxPages = Math\.max\(1, Math\.ceil\(maxTaskCount \/ N8N_DIRECT_TASK_PAGE_SIZE\)\)/,
    "direct Task Center pagination must continue until the API returns its final page"
  );
  assert.doesNotMatch(
    patched,
    /Math\.min\(50, Math\.ceil\(maxTaskCount \/ N8N_DIRECT_TASK_PAGE_SIZE\)\)/,
    "the n8n adapter must not impose a fixed page cap"
  );
  assert.match(
    patched,
    /const poNumbers = n8nCollectPurchaseOrderNumbers\(named, layout\.poValues\)/,
    "every supported type must bind explicit named PO values from its own Task Center task"
  );
  assert.match(
    patched,
    /named\["S4 PO No"\],[\s\S]*named\["S4 Market PO No"\],[\s\S]*named\["PO Number"\],[\s\S]*\.\.\.explicitPoValues/,
    "task-definition field names must select the PO without treating LO Office as a PO"
  );
  assert.match(
    patched,
    /"proceed with request"[\s\S]*request: codes\.string1,[\s\S]*poValues: \[codes\.string6, codes\.string7\],[\s\S]*factory: codes\.string9/,
    "F/G raw fields must follow their explicit Task Center layout when definitions arrive late"
  );
  assert.doesNotMatch(
    patched,
    /const values = \[preferred, \.\.\.Object\.values\(codes\)/,
    "unrelated ten-digit custom attributes must never be guessed as extra POs"
  );
  assert.match(patched, /return \/\^\\d\{10\}\$\//);
  assert.match(patched, /function n8nFindWorkingNumber/);
  assert.match(patched, /named\["Working Number"\] = workingNumber/);
  assert.match(
    patched,
    /const selectedTasks = \(Array\.isArray\(tasks\) \? tasks : \[\]\)\.slice\(0, maxTasks\)/,
    "the ticket limit applies to tasks, not to expanded PO rows"
  );
  assert.doesNotMatch(
    patched,
    /mergeTicketOwnerRows\(rows\)\.slice\(0, maxRows\)/,
    "one ticket with multiple POs must keep every PO row"
  );
  assert.match(patched, /named\["Type Of Process"\] = requestValue/);
  assert.match(patched, /named\["Request Area"\] = requestValue/);
  assert.match(
    patched,
    /named\["Type Of Process"\][\s\S]*named\["Request Area"\][\s\S]*named\["Request Category"\][\s\S]*named\["Task Of Process"\][\s\S]*layout\.request/,
    "semantic task-definition fields must take precedence over type-specific string slots"
  );
  assert.match(
    patched,
    /const factoryCode = layout\.allowFactory[\s\S]*n8nNonNullText\(named\["Factory Code"\]\)/,
    "Factory must only come from an explicit SAP field on task types that own that source field"
  );
  assert.doesNotMatch(
    patched.match(/function n8nBuildDirectTaskRows[\s\S]*?(?=function n8nFilterRecoveredFailedTickets)/)?.[0] || "",
    /\|\| !normalizeText\(row\?\.Request\)/,
    "a missing Request value must not discard an otherwise explicit ticket/PO row"
  );
  assert.doesNotMatch(
    patched,
    /assert(?:HandleRequest|ProceedWithRequest|UpdateSystemAndProceedWithRequest|ProvideInformation)Coverage\(taskCenterTasks, combinedRows, combinedFailedTickets\)/,
    "an absent or incomplete task type must not abort export of the remaining rows"
  );
  assert.equal(patchTaskCenterSource(patched), patched);

  const previousDefinitionBlindAdapter = patched
    .replace(
      [
        "        maxTaskCount: maxAttemptCount,",
        "        requestTimeoutMs: Math.min(45000, normalizeBrowserPageTimeoutMs(timeoutMs)),",
        "        definitionRecords: await n8nWaitForTaskDefinitionRecords(",
        "          requestRecorder,",
        "          Math.min(10000, normalizeBrowserPageTimeoutMs(timeoutMs))",
        "        ),",
        "      });",
      ].join(patched.includes("\r\n") ? "\r\n" : "\n"),
      [
        "        maxTaskCount: maxAttemptCount,",
        "        requestTimeoutMs: Math.min(45000, normalizeBrowserPageTimeoutMs(timeoutMs)),",
        "      });",
      ].join(patched.includes("\r\n") ? "\r\n" : "\n")
    )
    .replace(
      /async function n8nWaitForTaskDefinitionRecords[\s\S]*?(?=async function collectN8nDirectTaskCenterTasks)/,
      ""
    )
    .replace(
      [
        "  const definitionRecords = (Array.isArray(options.definitionRecords)",
        "    ? options.definitionRecords",
        "    : [])",
        "    .filter((item) => !String(item?.url || \"\").includes(N8N_DIRECT_TASKS_PATH));",
      ].join(patched.includes("\r\n") ? "\r\n" : "\n"),
      ""
    )
    .replace(
      "  const allTasks = extractTaskCenterTasksFromRequestRecords([...definitionRecords, record])",
      "  const allTasks = extractTaskCenterTasksFromRequestRecords([record])"
    )
    .replace(
      [
        "  const requestValue = n8nNonNullText(",
        '    named["Type Of Process"]',
        '    || named["Request Area"]',
        '    || named["Request Category"]',
        "    || codes.string2",
        "  );",
      ].join(patched.includes("\r\n") ? "\r\n" : "\n"),
      "  const requestValue = n8nNonNullText(codes.string2);"
    )
    .replace(
      [
        '  const workingNumber = n8nNonNullText(named["Working Number"])',
        "    || n8nFindWorkingNumber(codes);",
      ].join(patched.includes("\r\n") ? "\r\n" : "\n"),
      "  const workingNumber = n8nFindWorkingNumber(codes);"
    )
    .replace(
      [
        '  const factoryCode = n8nNonNullText(named["Factory Code"])',
        "    || (directFieldType && n8nIsFactoryCode(codes.string10)",
        "      ? n8nNonNullText(codes.string10)",
        '      : "");',
      ].join(patched.includes("\r\n") ? "\r\n" : "\n"),
      [
        "  const factoryCode = directFieldType && n8nIsFactoryCode(codes.string10)",
        "    ? n8nNonNullText(codes.string10)",
        '    : "";',
      ].join(patched.includes("\r\n") ? "\r\n" : "\n")
    );
  const upgradedDefinitionAwareAdapter = patchTaskCenterSource(
    previousDefinitionBlindAdapter
  );
  assert.match(
    upgradedDefinitionAwareAdapter,
    /definitionRecords: await n8nWaitForTaskDefinitionRecords\(/
  );
  assert.match(
    upgradedDefinitionAwareAdapter,
    /async function n8nWaitForTaskDefinitionRecords/
  );
  assert.match(
    upgradedDefinitionAwareAdapter,
    /extractTaskCenterTasksFromRequestRecords\(\[\.\.\.definitionRecords, record\]\)/
  );
  assert.match(
    upgradedDefinitionAwareAdapter,
    /const factoryCode = layout\.allowFactory[\s\S]*n8nNonNullText\(named\["Factory Code"\]\)/
  );
  assert.equal(
    patchTaskCenterSource(upgradedDefinitionAwareAdapter),
    upgradedDefinitionAwareAdapter
  );

  const legacyPatched = patched
    .replace(
      /    const requestRows = requestFirst && !n8nDirectTaskCollection\?\.tasks\?\.length\r?\n      \? extractCompleteRowsFromRequestRecords\(requestRecorder\.records, maxTicketCount\)\r?\n      : \[\];/,
      [
        "    const requestRows = requestFirst",
        "      ? extractCompleteRowsFromRequestRecords(requestRecorder.records, maxTicketCount)",
        "      : [];",
      ].join("\n")
    )
    .replace(
      /  const allTasks = extractTaskCenterTasksFromRequestRecords\(\[record\]\)\r?\n    \.map\(n8nNormalizeDirectTaskSummary\);/,
      "  const allTasks = extractTaskCenterTasksFromRequestRecords([record]);"
    )
    .replace(
      /function n8nNormalizeDirectTaskSummary[\s\S]*?(?=function n8nNormalizeTaskCollection)/,
      ""
    )
    .replace(
      "    if (requestFirst && taskListCounts.filteredCount > 0 && !n8nDirectTaskCollection?.tasks?.length) {",
      "    if (requestFirst && taskListCounts.filteredCount > 0) {"
    )
    .replace(
      /    const shouldCollectAllDetailTasks = !n8nDirectTaskCollection\?\.tasks\?\.length && \(\r?\n      options\.detailFirst === true\r?\n      \|\| \(options\.detailFirst !== false && !hasODataRows\)\r?\n    \);/,
      [
        "    const shouldCollectAllDetailTasks = options.detailFirst === true",
        "      || (options.detailFirst !== false && !hasODataRows);",
      ].join("\n")
    );
  const upgraded = patchTaskCenterSource(legacyPatched);
  assert.match(upgraded, /\.map\(n8nNormalizeDirectTaskSummary\)/);
  assert.match(upgraded, /function n8nNormalizeDirectTaskSummary/);
  assert.match(
    upgraded,
    /const requestRows = requestFirst && !n8nDirectTaskCollection\?\.tasks\?\.length/
  );
  assert.match(
    upgraded,
    /if \(requestFirst && taskListCounts\.filteredCount > 0 && !n8nDirectTaskCollection\?\.tasks\?\.length\)/
  );
  assert.match(
    upgraded,
    /const shouldCollectAllDetailTasks = !n8nDirectTaskCollection\?\.tasks\?\.length && \(/
  );
  assert.equal(patchTaskCenterSource(upgraded), upgraded);

  const patchedEol = patched.includes("\r\n") ? "\r\n" : "\n";
  const broadCollectorAdapter = patched
    .replace(
      [
        "function n8nCollectPurchaseOrderNumbers(named = {}, codes = {}) {",
        "  const values = [",
        '    named["S4 PO No"],',
        '    named["S4 Market PO No"],',
        '    named["PO Number"],',
        "    codes.string7,",
        "  ].map(n8nNonNullText);",
        "  return [...new Set(values.filter(n8nIsPurchaseOrderNumber))];",
        "}",
      ].join(patchedEol),
      [
        "function n8nCollectPurchaseOrderNumbers(codes = {}) {",
        "  const preferred = n8nNonNullText(codes.string7);",
        "  const values = [preferred, ...Object.values(codes).map(n8nNonNullText)];",
        "  return [...new Set(values.filter(n8nIsPurchaseOrderNumber))];",
        "}",
      ].join(patchedEol)
    )
    .replace(
      [
        "      if (",
        '        !normalizeText(row?.["Case Number"])',
        '        || !normalizeText(row?.["Task Type"])',
        '        || !normalizeText(row?.["PO Number"])',
        "      ) {",
      ].join(patchedEol),
      [
        "      if (",
        '        !normalizeText(row?.["Case Number"])',
        '        || !normalizeText(row?.["Task Type"])',
        "        || !normalizeText(row?.Request)",
        '        || !normalizeText(row?.["PO Number"])',
        "      ) {",
      ].join(patchedEol)
    );
  const upgradedBroadCollectorAdapter = patchTaskCenterSource(broadCollectorAdapter);
  assert.doesNotMatch(
    upgradedBroadCollectorAdapter,
    /const values = \[preferred, \.\.\.Object\.values\(codes\)/
  );
  assert.doesNotMatch(
    upgradedBroadCollectorAdapter.match(/function n8nBuildDirectTaskRows[\s\S]*?(?=function n8nFilterRecoveredFailedTickets)/)?.[0] || "",
    /\|\| !normalizeText\(row\?\.Request\)/
  );
  assert.match(
    upgradedBroadCollectorAdapter.match(/function n8nBuildDirectTaskRows[\s\S]*?(?=function n8nFilterRecoveredFailedTickets)/)?.[0] || "",
    /\|\| !normalizeText\(row\?\.\["PO Number"\]\)/
  );
  assert.equal(
    patchTaskCenterSource(upgradedBroadCollectorAdapter),
    upgradedBroadCollectorAdapter
  );

  const previousDirectAdapter = patched
    .replace(
      [
        "  const poNumbers = n8nCollectPurchaseOrderNumbers(named, codes);",
        '  const poNumber = poNumbers[0] || "";',
        "  if (poNumber && !named[\"S4 PO No\"]) {",
        '    named["S4 PO No"] = poNumber;',
        "  }",
        "",
        "  const workingNumber = n8nFindWorkingNumber(codes);",
        "  if (workingNumber && !named[\"Working Number\"]) {",
        '    named["Working Number"] = workingNumber;',
        "  }",
      ].join(patchedEol),
      [
        "  const poNumber = directFieldType && n8nIsPurchaseOrderNumber(codes.string7)",
        "    ? n8nNonNullText(codes.string7)",
        '    : "";',
        "  if (poNumber && !named[\"S4 PO No\"]) {",
        '    named["S4 PO No"] = poNumber;',
        "  }",
      ].join(patchedEol)
    )
    .replace(
      [
        "    poNumbers: poNumbers.length ? poNumbers : (task.poNumbers || []),",
        "    workingNumber: workingNumber || task.workingNumber || \"\",",
      ].join(patchedEol),
      "    poNumbers: poNumber ? [poNumber] : (task.poNumbers || []),"
    )
    .replace(
      /function n8nCollectPurchaseOrderNumbers[\s\S]*?(?=function n8nIsFactoryCode)/,
      ""
    )
    .replace(
      "  const maxTasks = normalizePositiveInteger(maxTicketCount, 200);",
      "  const maxRows = normalizePositiveInteger(maxTicketCount, 200);"
    )
    .replace(
      [
        "  const selectedTasks = (Array.isArray(tasks) ? tasks : []).slice(0, maxTasks);",
        "  for (const task of selectedTasks) {",
      ].join(patchedEol),
      "  for (const task of Array.isArray(tasks) ? tasks : []) {"
    )
    .replace(
      "      rows.push(row);",
      [
        "      rows.push(row);",
        "      if (rows.length >= maxRows) {",
        "        return mergeTicketOwnerRows(rows).slice(0, maxRows);",
        "      }",
      ].join(patchedEol)
    )
    .replace(
      "  return mergeTicketOwnerRows(rows);",
      "  return mergeTicketOwnerRows(rows).slice(0, maxRows);"
    );
  const upgradedDirectAdapter = patchTaskCenterSource(previousDirectAdapter);
  assert.match(
    upgradedDirectAdapter,
    /const poNumbers = n8nCollectPurchaseOrderNumbers\(named, layout\.poValues\)/
  );
  assert.match(upgradedDirectAdapter, /function n8nResolveDirectTaskFieldLayout/);
  assert.match(upgradedDirectAdapter, /named\["S4 PO No"\]/);
  assert.match(upgradedDirectAdapter, /named\["S4 Market PO No"\]/);
  assert.match(upgradedDirectAdapter, /function n8nFindWorkingNumber/);
  assert.match(upgradedDirectAdapter, /workingNumber: workingNumber \|\| task\.workingNumber \|\| ""/);
  assert.match(upgradedDirectAdapter, /\.slice\(0, maxTasks\)/);
  assert.doesNotMatch(upgradedDirectAdapter, /slice\(0, maxRows\)/);
  assert.equal(patchTaskCenterSource(upgradedDirectAdapter), upgradedDirectAdapter);
  assert.match(dockerfile, /patch-ticket-owner-task-center\.mjs/);
});

test("server direct adapter decodes the real G-task field layout from SAP definitions", async () => {
  const deploymentRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const repositoryRoot = path.resolve(deploymentRoot, "..", "..");
  const patchPath = path.join(
    deploymentRoot,
    "patches",
    "patch-ticket-owner-task-center.mjs"
  );
  const moduleRoot = path.join(
    repositoryRoot,
    "tms-electron-app",
    "automation-apps",
    "microsoft-login-n8n-demo",
    "modules",
    "ticket-owner-statistics"
  );
  const sourcePath = path.join(moduleRoot, "task-center-page.mjs");
  const { patchTaskCenterSource } = await import(pathToFileURL(patchPath).href);
  const { extractTaskCenterTasksFromRequestRecords } = await import(pathToFileURL(
    path.join(moduleRoot, "request-first.mjs")
  ).href);
  const ticketFields = await import(pathToFileURL(
    path.join(moduleRoot, "ticket-fields.mjs")
  ).href);
  const original = await readFile(sourcePath, "utf8");
  const patched = patchTaskCenterSource(original);
  const definitionWaitSource = patched.match(
    /async function n8nWaitForTaskDefinitionRecords[\s\S]*?(?=async function collectN8nDirectTaskCenterTasks)/
  )?.[0] || "";
  const { n8nWaitForTaskDefinitionRecords } = new Function(
    `${definitionWaitSource}\nreturn { n8nWaitForTaskDefinitionRecords };`
  )();
  const delayedRecorder = { records: [] };
  setTimeout(() => {
    delayedRecorder.records.push({
      url: "https://sap.example.test/taskDefinitions",
      json: [{ name: "Update System and Proceed with Request" }],
    });
  }, 20);
  const waitedRecords = await n8nWaitForTaskDefinitionRecords(delayedRecorder, 500);
  assert.equal(waitedRecords, delayedRecorder.records);
  assert.equal(waitedRecords.length, 1);

  const definitionId =
    "urn:sap.odm.bpm.taskdefinition:WorkflowService:test:tenant:28";
  const definitionRecord = {
    url: "https://sap.example.test/taskDefinitions",
    json: [{
      name: "Update System and Proceed with Request",
      localId: "28",
      definitionId,
      customAttributes: [
        { code: "string1", name: "Type Of Process", type: "STRING" },
        { code: "string6", name: "S4 PO No", type: "STRING" },
        { code: "string7", name: "S4 Market PO No", type: "STRING" },
        { code: "string9", name: "Factory Code", type: "STRING" },
        { code: "string10", name: "LO Office", type: "STRING" },
      ],
    }],
  };
  const taskRecord = {
    url: "https://sap.example.test/task-center-service/v1/tasks",
    json: {
      value: [{
        urn: "urn:sap.odm.bpm.task:test-g",
        definitionId,
        subject: "10692729 - Update System and Proceed with Request",
        status: "READY",
        customAttributes: {
          string1: "Early/Hold Shipment",
          string6: "0902892250",
          string7: null,
          string9: "3LP001",
          string10: "0000000071",
        },
      }],
    },
  };
  const [task] = extractTaskCenterTasksFromRequestRecords([
    definitionRecord,
    taskRecord,
  ]);
  assert.equal(task.namedCustomAttributes["Type Of Process"], "Early/Hold Shipment");
  assert.equal(task.namedCustomAttributes["S4 PO No"], "0902892250");
  assert.equal(task.namedCustomAttributes["Factory Code"], "3LP001");
  assert.equal(task.namedCustomAttributes["LO Office"], "0000000071");

  const adapterSource = patched.match(
    /function n8nNormalizeDirectTaskSummary[\s\S]*?(?=function n8nNormalizeTaskCollection)/
  )?.[0] || "";
  const { n8nNormalizeDirectTaskSummary } = new Function(
    "normalizeText",
    `${adapterSource}\nreturn { n8nNormalizeDirectTaskSummary };`
  )((value) => String(value ?? "").trim());
  const normalized = n8nNormalizeDirectTaskSummary(task);

  assert.equal(normalized.request, "Early/Hold Shipment");
  assert.deepEqual(normalized.poNumbers, ["0902892250"]);
  assert.equal(normalized.poNumber, "0902892250");
  assert.equal(normalized.factoryCode, "3LP001");
  assert.notEqual(normalized.poNumber, "0000000071");

  const rawProceedWithRequest = n8nNormalizeDirectTaskSummary({
    caseNumber: "10728494",
    taskType: "Proceed with Request",
    customCodeValues: {
      string1: "Transport Mode Change",
      string3: "Proceed with Request",
      string4: "10728494",
      string6: "0902792779",
      string7: "null",
      string9: "3LP001",
      string10: "0000000071",
    },
    namedCustomAttributes: {
      string1: "Transport Mode Change",
      string3: "Proceed with Request",
      string4: "10728494",
      string6: "0902792779",
      string7: "null",
      string9: "3LP001",
      string10: "0000000071",
    },
  });
  assert.equal(rawProceedWithRequest.request, "Transport Mode Change");
  assert.deepEqual(rawProceedWithRequest.poNumbers, ["0902792779"]);
  assert.equal(rawProceedWithRequest.factoryCode, "3LP001");
  assert.notEqual(rawProceedWithRequest.poNumber, "0000000071");

  const reviewSubTicket = n8nNormalizeDirectTaskSummary({
    caseNumber: "GTS88782-9",
    taskType: "Review Sub-Ticket Resolution",
    customCodeValues: {
      string1: "GTS88782-9",
      string2: "Bulk - Delivery",
      string5: "0000000071",
      string7: "3LP001",
    },
    namedCustomAttributes: {
      "BTP Ticket No": "GTS88782-9",
      "Request Area": "Bulk - Delivery",
      "Factory Code": "3LP001",
    },
  });
  assert.equal(reviewSubTicket.request, "Bulk - Delivery");
  assert.deepEqual(reviewSubTicket.poNumbers, []);
  assert.equal(reviewSubTicket.workingNumber, "");
  assert.equal(reviewSubTicket.factoryCode, "");

  const directRowsSource = patched.match(
    /function n8nBuildDirectTaskRows[\s\S]*?(?=function n8nFilterRecoveredFailedTickets)/
  )?.[0] || "";
  const {
    n8nBuildDirectTaskRows,
    n8nApplyTicketOwnerFieldPolicy,
    n8nAppendProvideFeedbackFieldFailures,
  } = new Function(
    "normalizePositiveInteger",
    "normalizeTicketPoItems",
    "resolveTicketOwnerRows",
    "normalizeText",
    "normalizeComparable",
    "mergeTicketOwnerRows",
    "n8nNonNullText",
    `${directRowsSource}\nreturn { n8nBuildDirectTaskRows, n8nApplyTicketOwnerFieldPolicy, n8nAppendProvideFeedbackFieldFailures };`
  )(
    (value, fallback) => {
      const number = Number(value);
      return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
    },
    ticketFields.normalizeTicketPoItems,
    ticketFields.resolveTicketOwnerRows,
    ticketFields.normalizeText,
    (value) => String(value ?? "").trim().toLowerCase(),
    (rows) => rows,
    (value) => String(value ?? "").trim()
  );
  const [directRow] = n8nBuildDirectTaskRows([normalized], 5);
  assert.equal(directRow["Case Number"], "10692729");
  assert.equal(directRow.Request, "Early/Hold Shipment");
  assert.equal(directRow["PO Number"], "0902892250");
  assert.equal(directRow.Factory, "3LP001");

  const [rawProceedWithRequestRow] = n8nBuildDirectTaskRows([rawProceedWithRequest], 5);
  assert.equal(rawProceedWithRequestRow["Case Number"], "10728494");
  assert.equal(rawProceedWithRequestRow.Request, "Transport Mode Change");
  assert.equal(rawProceedWithRequestRow["PO Number"], "0902792779");
  assert.equal(rawProceedWithRequestRow.Factory, "3LP001");

  const policyRows = n8nApplyTicketOwnerFieldPolicy([
    {
      "Case Number": "GTS88782-9",
      "Task Type": "Review Sub-Ticket Resolution",
      Request: "Bulk - Delivery",
      "PO Number": "0902600557",
      "Working Number": "RC2608OW000",
      Factory: "3LP001",
      Merch: "Wrong supplement",
    },
    {
      "Case Number": "GTS88895",
      "Task Type": "Review Main Ticket Resolution",
      Request: "All other Order Management requests",
      "PO Number": "4502136323",
      "Working Number": "AF27INSPM401",
      Factory: "3LP001",
      Merch: "Wrong supplement",
    },
    {
      "Case Number": "10696568",
      "Task Type": "Provide Feedback",
      Request: "Early/Hold Shipment",
      "PO Number": "4501928710",
      "Working Number": "RC2703OW005",
      Factory: "1L8012",
      Merch: "Wrong supplement",
    },
    {
      "Case Number": "GTS88782-3",
      "Task Type": "Review Sub-Ticket Resolution",
      Request: "Bulk - Delivery",
      "PO Number": "",
      Factory: "3LP001",
    },
  ]);
  assert.deepEqual(policyRows, [
    {
      "Case Number": "GTS88782-9",
      "Task Type": "Review Sub-Ticket Resolution",
      Request: "Bulk - Delivery",
      "PO Number": "0902600557",
      "Working Number": "",
      Factory: "",
      Merch: "",
    },
    {
      "Case Number": "GTS88895",
      "Task Type": "Review Main Ticket Resolution",
      Request: "All other Order Management requests",
      "PO Number": "4502136323",
      "Working Number": "AF27INSPM401",
      Factory: "",
      Merch: "",
    },
    {
      "Case Number": "10696568",
      "Task Type": "Provide Feedback",
      Request: "Early/Hold Shipment",
      "PO Number": "4501928710",
      "Working Number": "RC2703OW005",
      Factory: "1L8012",
      Merch: "",
    },
  ]);

  const partialProvideFeedbackRow = {
    "Case Number": "10733839",
    "Task Type": "Provide Feedback",
    Request: "Early/Hold Shipment",
    "PO Number": "0903189019",
    "Working Number": "",
    Factory: "",
    Merch: "",
  };
  const [preservedPartialRow] = n8nApplyTicketOwnerFieldPolicy([
    partialProvideFeedbackRow,
  ]);
  assert.deepEqual(
    preservedPartialRow,
    partialProvideFeedbackRow,
    "an A row with available core fields must still be exported"
  );
  const incompleteFailures = n8nAppendProvideFeedbackFieldFailures(
    [],
    [partialProvideFeedbackRow],
    {
      lookupDiagnostics: [{
        caseNumber: "10733839",
        taskType: "Provide Feedback",
        attempts: [{ kind: "decision-head", ok: true, status: 200 }],
      }],
    }
  );
  assert.equal(incompleteFailures.length, 1);
  assert.equal(incompleteFailures[0].ok, false);
  assert.equal(incompleteFailures[0].incomplete, true);
  assert.equal(incompleteFailures[0].retryExhausted, true);
  assert.deepEqual(incompleteFailures[0].missingFields, [
    "Working Number",
    "Factory",
  ]);
  assert.match(incompleteFailures[0].message, /incomplete after retry/);
  const mergedIncompleteFailures = n8nAppendProvideFeedbackFieldFailures([
    {
      ok: false,
      caseNumber: "10733839",
      taskType: "Provide Feedback",
      poNumber: "0903189019",
      missingFields: ["Working Number"],
      message: "OData authentication redirect HTML returned",
    },
  ], [
    partialProvideFeedbackRow,
    {
      ...partialProvideFeedbackRow,
      "Case Number": "GTS88782-9",
      "Task Type": "Review Sub-Ticket Resolution",
    },
  ], {
    lookupDiagnostics: [{
      caseNumber: "10733839",
      taskType: "Provide Feedback",
      attempts: [{ kind: "decision-head", ok: true, status: 200 }],
    }],
  });
  assert.equal(mergedIncompleteFailures.length, 1);
  assert.deepEqual(mergedIncompleteFailures[0].missingFields, [
    "Working Number",
    "Factory",
  ]);
  const extensionFailures = n8nAppendProvideFeedbackFieldFailures([], [{
    ...partialProvideFeedbackRow,
    "Working Number": "RC2703OW005",
    Factory: "1L8012",
  }], {
    lookupDiagnostics: [{
      caseNumber: "10733839",
      taskType: "Provide Feedback",
      attempts: [{
        kind: "decision-head",
        ok: false,
        status: 0,
        error: "page-fetch: ticket lookup budget exhausted",
      }],
    }],
  });
  assert.equal(extensionFailures.length, 1);
  assert.equal(extensionFailures[0].failureCode, "PROVIDE_FEEDBACK_FIELDS_UNAVAILABLE");
  assert.deepEqual(extensionFailures[0].missingFields, [
    "Provide Feedback extension fields",
  ]);
  assert.match(
    patched,
    /const combinedFailedTickets = n8nAppendProvideFeedbackFieldFailures\(/,
    "A field lookup failures must remain in final unfinished statistics"
  );

  const resolvedEmptyPoSource = patched.match(
    /function n8nDropResolvedEmptyPoRows[\s\S]*?(?=function n8nFilterRecoveredFailedTickets)/
  )?.[0] || "";
  const { n8nDropResolvedEmptyPoRows } = new Function(
    "normalizeText",
    "normalizeComparable",
    `${resolvedEmptyPoSource}\nreturn { n8nDropResolvedEmptyPoRows };`
  )(
    (value) => String(value ?? "").trim(),
    (value) => String(value ?? "").trim().toLowerCase()
  );
  const cleanedRows = n8nDropResolvedEmptyPoRows([
    {
      "Case Number": "GTS86677-1",
      "Task Type": "Review Sub-Ticket Resolution",
      "PO Number": "",
    },
    {
      "Case Number": "GTS86677-1",
      "Task Type": "Review Sub-Ticket Resolution",
      "PO Number": "4501928719",
    },
    {
      "Case Number": "GTS88782-3",
      "Task Type": "Review Sub-Ticket Resolution",
      "PO Number": "",
    },
  ]);
  assert.deepEqual(cleanedRows.map((row) => row["PO Number"]), [
    "4501928719",
    "",
  ]);

  const missingPoTask = {
    caseNumber: "GTS88782-3",
    taskType: "Review Sub-Ticket Resolution",
    request: "Bulk - Delivery",
    poItems: [],
    poNumbers: [],
    namedCustomAttributes: {},
  };
  assert.deepEqual(n8nBuildDirectTaskRows([missingPoTask], 5), []);
});

test("container disables only the isolated executor HTTP request timeout", async () => {
  const deploymentRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const repositoryRoot = path.resolve(deploymentRoot, "..", "..");
  const patchPath = path.join(
    deploymentRoot,
    "patches",
    "patch-n8n-executor-server-timeout.mjs"
  );
  const sourcePath = path.join(
    repositoryRoot,
    "tms-electron-app",
    "automation-apps",
    "microsoft-login-n8n-demo",
    "server.mjs"
  );
  const dockerfile = await readFile(
    path.join(deploymentRoot, "Dockerfile.n8n-playwright"),
    "utf8"
  );
  const original = await readFile(sourcePath, "utf8");
  const { patchExecutorServerTimeout } = await import(pathToFileURL(patchPath).href);
  const patched = patchExecutorServerTimeout(original);

  assert.doesNotMatch(original, /server\.requestTimeout = 0;/);
  assert.match(patched, /server\.requestTimeout = 0;/);
  assert.equal(patchExecutorServerTimeout(patched), patched);
  assert.match(dockerfile, /patch-n8n-executor-server-timeout\.mjs/);
});


test("workflow timeout leaves room for executor startup, archive, and cleanup", async () => {
  const deploymentRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const workflow = JSON.parse(await readFile(
    path.join(
      deploymentRoot,
      "workflows",
      "ticket-owner-scheduled-collection.json"
    ),
    "utf8"
  ));
  const runner = await readFile(path.join(__dirname, "runner.js"), "utf8");

  const nodeTypes = new Set(workflow.nodes.map((node) => node.type));
  assert.ok(nodeTypes.has("n8n-nodes-base.scheduleTrigger"));
  assert.ok(nodeTypes.has("n8n-nodes-base.manualTrigger"));
  assert.equal(
    workflow.connections["手动执行入口"].main[0][0].node,
    "领取任务并执行 Playwright"
  );
  assert.equal(workflow.settings.executionTimeout, 46800);
  assert.match(
    runner,
    /DEFAULT_EXECUTION_TIMEOUT_MS = 12 \* 60 \* 60 \* 1000/
  );
  assert.match(
    runner,
    /MAX_EXECUTION_TIMEOUT_MS = 24 \* 60 \* 60 \* 1000/
  );
  assert.match(
    runner,
    /toBoundedPositiveInteger\([\s\S]*?DEFAULT_EXECUTION_TIMEOUT_MS[\s\S]*?MAX_EXECUTION_TIMEOUT_MS/
  );
  assert.ok(
    workflow.settings.executionTimeout * 1000 >= 43200000 + 300000,
    "workflow budget must exceed the capped browser timeout plus orchestration overhead"
  );
});
