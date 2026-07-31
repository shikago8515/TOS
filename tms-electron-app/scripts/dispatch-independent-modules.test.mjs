import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dispatchRoot = path.join(root, "automation-apps", "dispatch-automation");

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

test("Dispatch uses an executor port independent from Shipping", () => {
  const registry = JSON.parse(read("automation-apps/registry.json"));
  const shipping = registry.find((item) => item.id === "shipping-automation-demo");
  const dispatch = registry.find((item) => item.id === "dispatch-automation");
  const dispatchConfig = JSON.parse(read("automation-apps/dispatch-automation/executor.config.json"));
  const serverSource = read("automation-apps/dispatch-automation/server.mjs");

  assert.equal(shipping.defaultPort, 3003);
  assert.equal(dispatch.defaultPort, 3004);
  assert.equal(dispatchConfig.port, 3004);
  assert.notEqual(dispatch.defaultPort, shipping.defaultPort);
  assert.match(serverSource, /merged\.port \|\| 3004/);
});

test("Dispatch packing-list is a physical module copy with its own route and checkpoint path", () => {
  const moduleRoot = path.join(dispatchRoot, "modules", "packing-list-dispatch-automation");
  const requiredFiles = [
    "index.mjs",
    "request-session.mjs",
    "login.mjs",
    "goods-dispatch-workflow.mjs",
    "artifacts.mjs",
    "workbook.mjs",
    "progress-overlay.mjs",
    "langgraph-workflow.mjs",
  ];
  for (const fileName of requiredFiles) {
    assert.equal(fs.existsSync(path.join(moduleRoot, fileName)), true, `${fileName} must exist in the independent module`);
  }
  const indexSource = fs.readFileSync(path.join(moduleRoot, "index.mjs"), "utf8");
  const workflowSource = fs.readFileSync(path.join(moduleRoot, "goods-dispatch-workflow.mjs"), "utf8");
  const requestSessionSource = fs.readFileSync(path.join(moduleRoot, "request-session.mjs"), "utf8");
  const loginSource = fs.readFileSync(path.join(moduleRoot, "login.mjs"), "utf8");
  const serverSource = fs.readFileSync(path.join(dispatchRoot, "server.mjs"), "utf8");
  assert.match(indexSource, /id: "packing-list-dispatch-automation"/);
  assert.match(indexSource, /\/api\/run-packing-list-dispatch-automation-file/);
  assert.match(workflowSource, /\/api\/automation\/packing-list-dispatch-automation\/batches/);
  assert.match(workflowSource, /#navmenu__inprogressgoodsdispatch/);
  assert.match(workflowSource, /ensureDispatchLoggedIn/);
  assert.doesNotMatch(workflowSource, /\bensureLoggedIn\b/);
  assert.match(requestSessionSource, /createDispatchHomeRequestSession/);
  assert.match(requestSessionSource, /userToken/);
  assert.match(requestSessionSource, /JSESSIONID/);
  assert.match(requestSessionSource, /browser-login-fallback/);
  assert.match(loginSource, /packing-list-compatible-fill-click/);
  assert.match(loginSource, /getByRole\("button", \{ name \}\)/);
  assert.match(loginSource, /登录表单优先级必须高于/);
  assert.doesNotMatch(`${indexSource}\n${workflowSource}`, /\bpdf\b|downloadDirectory|PackingManifestView/i);
  assert.equal(fs.existsSync(path.join(moduleRoot, "workflow.mjs")), false);
  assert.equal(fs.existsSync(path.join(moduleRoot, "detail-request.mjs")), false);
  assert.equal(fs.existsSync(path.join(moduleRoot, "download-directory.mjs")), false);
  assert.doesNotMatch(
    `${indexSource}\n${workflowSource}\n${requestSessionSource}\n${loginSource}`,
    /modules\/packing-list-auto-download|shipping-automation-demo/,
  );
  assert.match(indexSource, /path\.join\(artifactsRoot, moduleDefinition\.id\)/);
  assert.match(indexSource, /resolveCheckpointBackendBaseUrl/);
  assert.match(serverSource, /packingListDispatchAutomation\.handleRequest\(body,\s*\{/);
  assert.match(serverSource, /origin:\s*req\.headers\.origin/);
  assert.match(serverSource, /\[dispatch-automation\]/);
  assert.doesNotMatch(serverSource, /\[shipping-automation\]/);
});

test("Sample automation is registered from its own multi-file module instead of the Shipping compatibility branch", () => {
  const moduleRoot = path.join(dispatchRoot, "modules", "sample-automation");
  const moduleFiles = [
    "index.mjs",
    "module-definition.mjs",
    "request.mjs",
    "workflow.mjs",
    "core-workflow.mjs",
    "result.mjs",
    "README.md",
  ];
  for (const fileName of moduleFiles) {
    assert.equal(fs.existsSync(path.join(moduleRoot, fileName)), true, `${fileName} must exist in the sample module`);
  }
  const serverSource = fs.readFileSync(path.join(dispatchRoot, "server.mjs"), "utf8");
  const moduleSource = moduleFiles
    .filter((fileName) => fileName !== "README.md")
    .map((fileName) => fs.readFileSync(path.join(moduleRoot, fileName), "utf8"))
    .join("\n");
  const coreSource = fs.readFileSync(path.join(moduleRoot, "core-workflow.mjs"), "utf8");
  assert.match(serverSource, /from "\.\/modules\/sample-automation\/index\.mjs"/);
  assert.match(serverSource, /isSampleAutomationRoute\(requestPath\)/);
  assert.doesNotMatch(serverSource, /isDispatchShippingFileRequest/);
  assert.doesNotMatch(serverSource, /function runSampleAutomationFile|function extractSamplePoRows|function persistSampleRunArtifacts/);
  assert.match(coreSource, /export async function runSampleAutomationCoreWorkflow/);
  assert.match(coreSource, /const SAMPLE_SHIPMENT_SCAN_ACTION = "Assign Equipment ID"/);
  assert.doesNotMatch(coreSource, /runShippingWorkflow|shipping2|releasedBulk|unreleasedBulk|xinlongtai/i);
  assert.doesNotMatch(moduleSource, /shipping-automation-demo|\.\.\/\.\.\/\.\.\/shipping-automation/);
});

test("Sample automation uses direct authenticated Preview PDF download with visible browser progress", () => {
  const serverSource = fs.readFileSync(path.join(dispatchRoot, "server.mjs"), "utf8");
  const coreSource = fs.readFileSync(
    path.join(dispatchRoot, "modules", "sample-automation", "core-workflow.mjs"),
    "utf8",
  );
  const directRequestIndex = serverSource.indexOf('source: "preview-page-direct-request"');
  const toolbarFallbackIndex = serverSource.indexOf("downloadCreateShipmentPreviewPdfFromToolbar", directRequestIndex);

  assert.match(coreSource, /const SAMPLE_AUTOMATION_BADGE_TITLE = "样品自动化"/);
  assert.match(coreSource, /batch\.preferDirectPreviewPdfRequest = Boolean\(downloadPreviewPdf\)/);
  assert.match(serverSource, /source: "preview-page-direct-request"/);
  assert.ok(directRequestIndex >= 0 && toolbarFallbackIndex > directRequestIndex);
  assert.match(coreSource, /phase: "preview-pdf-download"/);
  assert.match(serverSource, /"preview-pdf-download": 96/);
  assert.match(serverSource, /\\u6b63\\u5728\\u4e0b\\u8f7d Preview PDF/);
  assert.match(serverSource, /Preview PDF \\u4e0b\\u8f7d\\u6210\\u529f/);
});

test("Sample frontend is a physical VENT baseline copy wired to the sample route", () => {
  const samplePage = read("../tms-frontend/src/pages/sample-automation/SampleAutomationPage.vue");
  const sampleWorkspace = read("../tms-frontend/src/pages/sample-automation/components/SampleAutomationWorkspace.vue");

  assert.match(samplePage, /\.\/components\/SampleAutomationWorkspace\.vue/);
  assert.match(sampleWorkspace, /上传 Excel，或从多份 Shipping Order PDF 识别后执行/);
  assert.match(sampleWorkspace, /上传万代 Excel 并执行 Shipping/);
  assert.match(sampleWorkspace, /PDF 批量识别/);
  assert.match(sampleWorkspace, /confirmSampleAutomationPdfSummary/);
  assert.match(sampleWorkspace, /D:\\\\Downloads\\\\InforNexus\\\\VENT/);
  assert.match(sampleWorkspace, /\/api\/run-sample-automation-file/);
  assert.match(sampleWorkspace, /const SAMPLE_ENTRY_ID = 'dispatch-automation'/);
  assert.doesNotMatch(sampleWorkspace, /\.\.\/shipping-automation|ShippingAutomationWorkspace/);
});

test("Dispatch frontend and storage use only Dispatch-specific executor and batch identifiers", () => {
  const modelSource = read("../tms-frontend/src/pages/web-automation/webAutomationModel.ts");
  const workspaceSource = read("../tms-frontend/src/pages/packing-list-dispatch-automation/components/PackingListAutoDownloadWorkspace.vue");
  const apiSource = read("../tms-frontend/src/pages/packing-list-dispatch-automation/packingListDispatchAutomationApi.ts");
  const dispatchEntryStart = modelSource.indexOf("id: 'packing-list-dispatch-automation'");
  const dispatchEntry = modelSource.slice(dispatchEntryStart, dispatchEntryStart + 900);
  assert.match(dispatchEntry, /appId: 'dispatch-automation'/);
  assert.match(dispatchEntry, /buildAutomationProxyBaseUrl\('dispatch-automation'\)/);
  assert.doesNotMatch(dispatchEntry, /shipping-automation-demo/);
  assert.match(workspaceSource, /run-packing-list-dispatch-automation-file/);
  assert.match(apiSource, /\/api\/automation\/packing-list-dispatch-automation\/batches/);
  assert.doesNotMatch(`${workspaceSource}\n${apiSource}`, /\/api\/automation\/packing-list-auto-download\/batches/);
});
