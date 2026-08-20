import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const appRoot = path.resolve(path.dirname(__filename), "..");

async function source(relativePath) {
  return readFile(path.join(appRoot, relativePath), "utf8");
}

function assertContains(sourceText, needles, label) {
  for (const needle of needles) {
    assert.ok(
      sourceText.includes(needle),
      `${label} must contain ${JSON.stringify(needle)}`,
    );
  }
}

test("shipping executor covers the full migration matrix with shared run metadata", async () => {
  const server = await source("automation-apps/shipping-automation-demo/server.mjs");

  assertContains(server, [
    "const activeRuns = new Map();",
    "registerActiveRun,",
    "activeRuns: activeRunList",
    "activeRunCount: activeRunList.length",
    "manualSession: autoAddManualSessionManager.getSessionSummary()",
  ], "shipping server");

  for (const route of [
    "open-shipment-scan",
    "open-infornexus-home",
    "open-infornexus-auto-add-search",
    "run-infornexus-auto-add-file",
    "run-shipping-file",
    "run-xinlongtai-shipping-file",
  ]) {
    assert.ok(server.includes(route), `shipping server must expose ${route}`);
  }

  const activeRunRegistrationCount = (server.match(/registerActiveRun,/g) || []).length;
  assert.ok(
    activeRunRegistrationCount >= 6,
    `shipping server must inject active-run registration into all business modules, saw ${activeRunRegistrationCount}`,
  );
});

test("shipping business modules use active runs, shared browser sessions, and public metadata", async () => {
  const po = await source("automation-apps/shipping-automation-demo/po-auto-download/po-auto-download.mjs");
  const tcIndex = await source("automation-apps/shipping-automation-demo/modules/tc-inv-automation/index.mjs");
  const tcWorkflow = await source("automation-apps/shipping-automation-demo/modules/tc-inv-automation/workflow.mjs");
  const packingIndex = await source("automation-apps/shipping-automation-demo/modules/packing-list-auto-download/index.mjs");
  const packingWorkflow = await source("automation-apps/shipping-automation-demo/modules/packing-list-auto-download/workflow.mjs");
  const manualAutoAdd = await source("automation-apps/shipping-automation-demo/infornexus-auto-add-page.mjs");

  assertContains(po, [
    "registerActiveRun({",
    "browserMode: body?.browserMode || body?.browser_mode",
    "requestBody: body",
    "attachActiveRunMetadata(result, activeRun)",
    "unregisterActiveRun(activeRun.runId)",
    "createBrowserSession({",
    "attachActiveRunBrowserSession(options.activeRun",
  ], "PO auto-download");

  assertContains(tcIndex, [
    "registerActiveRun({",
    "automationId: moduleDefinition.frontendEntryId",
    "browserMode: body?.browserMode || body?.browser_mode",
    "requestBody: body",
    "attachActiveRunMetadata(result, activeRun)",
    "unregisterActiveRun(activeRun.runId)",
  ], "TC INV index");
  assertContains(tcWorkflow, [
    "createBrowserSession({",
    "runContext: activeRun?.browserRunContext || {",
    "attachActiveRunBrowserSession(activeRun",
  ], "TC INV workflow");

  assertContains(packingIndex, [
    "registerActiveRun({",
    "automationId: moduleDefinition.frontendEntryId",
    "browserMode: body?.browserMode || body?.browser_mode",
    "requestBody: body",
    "checkpoint: normalizeCheckpointConfig(body, activeRun.runId)",
    "resumeMode: normalizeResumeMode(body?.resumeMode)",
    "attachActiveRunMetadata(result, activeRun)",
    "unregisterActiveRun(activeRun.runId)",
  ], "packing list index");
  assertContains(packingWorkflow, [
    "createBrowserSession({",
    "attachActiveRunBrowserSession(activeRun",
    "closePackingListAutoDownloadBrowserSession",
  ], "packing list workflow");

  assertContains(manualAutoAdd, [
    "const sessions = new Map();",
    "createBrowserSession({",
    "browserMode: options.browserMode",
    "runContext: options.browserRunContext || {",
    "sessions.set(manualSessionId, session)",
    "getSessionSummaries",
    "closeAll",
  ], "Infor Nexus auto-add manual sessions");
});

test("microsoft and SAP modules use shared runners, active-run registry, queue, and browser metadata", async () => {
  const server = await source("automation-apps/microsoft-login-n8n-demo/server.mjs");
  const localRunner = await source("automation-apps/microsoft-login-n8n-demo/shared/local-file-runner.mjs");
  const directRunner = await source("automation-apps/microsoft-login-n8n-demo/shared/direct-runner.mjs");
  const sapModule = await source("automation-apps/microsoft-login-n8n-demo/modules/sap-btp-login/index.mjs");
  const ticketModule = await source("automation-apps/microsoft-login-n8n-demo/modules/ticket-owner-statistics/index.mjs");

  assertContains(server, [
    "const activeRuns = new Map();",
    "const moduleRouteHandlers = new Map();",
    "const runCancelRouteMatch = requestPath.match(",
    "cancelActiveRunBrowserSession(",
    "moduleRouteHandlers.set(routePath, handler)",
    "registerActiveRun({",
    "activeRuns: activeRunList",
    "activeRunCount: activeRunList.length",
  ], "Microsoft/SAP server");

  assertContains(localRunner, [
    "requestBody: body",
    "browserMode: runOptions.browserMode",
    "const activeRun = registerRun(deps, {",
    "activeRun,",
    "deps.attachActiveRunMetadata(result, activeRun)",
    "deps.attachActiveRunMetadata(lastRun, activeRun)",
  ], "Microsoft local workbook runner");

  assertContains(directRunner, [
    "requestBody: body",
    "browserMode: runOptions.browserMode",
    "const activeRun = registerRun(deps, {",
    "activeRun,",
    "deps.attachActiveRunMetadata(result, activeRun)",
    "deps.attachActiveRunMetadata(lastRun, activeRun)",
  ], "Microsoft direct runner");

  assertContains(sapModule, [
    "createLocalWorkbookRouteHandler(deps",
    "/api/run-login-file",
    "id: \"sap-btp-login\"",
  ], "SAP/BTP login module");
  assertContains(ticketModule, [
    "createDirectRouteHandler(deps",
    "/api/run-ticket-owner-statistics",
    "id: \"ticket-owner-statistics\"",
  ], "ticket owner statistics module");
});

test("checkpoint-capable modules keep resume and interruption hooks wired", async () => {
  const packingGraph = await source("automation-apps/shipping-automation-demo/modules/packing-list-auto-download/langgraph-workflow.mjs");
  const ticketGraph = await source("automation-apps/microsoft-login-n8n-demo/modules/ticket-owner-statistics/langgraph-workflow.mjs");
  const ticketCheckpoint = await source("automation-apps/microsoft-login-n8n-demo/modules/ticket-owner-statistics/checkpoint.mjs");

  assertContains(packingGraph, [
    "mode: \"concurrent-worker-pool\"",
    "currentNode: \"process-groups-concurrently\"",
    "checkpointEnabled: Boolean(options?.checkpoint?.enabled)",
    "processedGroupCount:",
    "downloadConcurrency,",
  ], "packing list LangGraph worker pool");

  assertContains(ticketGraph, [
    "loadCheckpointNode",
    "write-final-checkpoint",
    "handle-interruption",
    "browser-interrupted",
    "writeItemResult",
  ], "ticket owner checkpoint workflow");

  assertContains(ticketCheckpoint, [
    "/api/automation/ticket-owner-statistics/batches/",
    "checkpoint.enabled !== false",
    "body.resumeMode || \"new\"",
    "item-checkpointed",
    "interrupted",
  ], "ticket owner checkpoint writer");
});

test("playwright-console routes browser execution through the shared browser session factory", async () => {
  const runner = await source("automation-apps/playwright-console/lib/workflows/workflow-runner.js");
  const server = await source("automation-apps/playwright-console/lib/server/index.js");

  assertContains(runner, [
    "loadBrowserSessionFactory",
    "loadBrowserRunContext",
    "browserMetadataFromRunContext",
    "loadBrowserSessionFactory(),",
    "const browserSession = await createBrowserSession({",
    "browserMode: badgeOptions.browserMode",
    "runContext: options.browserRunContext",
    "browserMetadata: browserMetadataFromRunContext(browserSession.runContext || {})",
    "...(browserMetadata || {})",
  ], "playwright-console workflow runner");

  assertContains(server, [
    "request.body.browserMode || request.body.browser_mode || 'local'",
    "browserMode",
    "browserRunContext",
    "...(error?.browserMetadata || {})",
  ], "playwright-console server");
});
