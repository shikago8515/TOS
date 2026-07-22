import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildGoodsDispatchResultWorkbookRows,
  persistGoodsDispatchApprovalArtifacts,
} from "./artifacts.mjs";
import {
  GOODS_DISPATCH_WORKFLOW_ID,
  GOODS_DISPATCH_WORKFLOW_VERSION,
  mergeGoodsDispatchGroupResults,
  prepareGoodsDispatchApprovalRun,
} from "./goods-dispatch-workflow.mjs";
import { createPackingListDispatchAutomationRequestSession } from "./request-session.mjs";

const workbook = {
  groups: [
    { no: "INV-001", poNumbers: ["PO-001"] },
    { no: "INV-002", poNumbers: ["PO-002"] },
    { no: "INV-003", poNumbers: ["PO-003"] },
  ],
  poNumbers: ["PO-001", "PO-002", "PO-003"],
};

const checkpoint = {
  workflowId: GOODS_DISPATCH_WORKFLOW_ID,
  workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
  mode: "continue",
  items: [
    { no: "INV-001", status: "success" },
    { no: "INV-002", status: "failed" },
    { no: "INV-003", status: "success" },
  ],
  groupResults: [
    {
      workflowId: GOODS_DISPATCH_WORKFLOW_ID,
      workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
      no: "INV-001",
      ok: true,
      found: true,
      validateClicked: true,
      approveClicked: true,
    },
    {
      workflowId: GOODS_DISPATCH_WORKFLOW_ID,
      workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
      no: "INV-002",
      ok: false,
      found: true,
      validateClicked: true,
      approveClicked: false,
      error: "Approve not found",
    },
    {
      workflowId: GOODS_DISPATCH_WORKFLOW_ID,
      workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
      no: "INV-003",
      ok: true,
      found: false,
      validateClicked: null,
      approveClicked: null,
    },
  ],
};

function prepareWithMode(resumeMode, snapshot = checkpoint) {
  const activeRun = { runId: `run-${resumeMode}` };
  const result = prepareGoodsDispatchApprovalRun({
    activeRun,
    workbook,
    resumeMode,
    checkpoint: { snapshot },
  });
  return { activeRun, result };
}

const continued = prepareWithMode("continue");
assert.deepEqual(continued.result.groups.map((item) => item.no), ["INV-002"]);
assert.equal(continued.result.skippedGroupResults.length, 2);
assert.equal(continued.activeRun.progress.pendingGroupCount, 1);
assert.equal(continued.activeRun.progress.skippedGroupCount, 2);

const retryFailed = prepareWithMode("retry-failed");
assert.deepEqual(retryFailed.result.groups.map((item) => item.no), ["INV-002"]);
assert.equal(retryFailed.result.skippedGroupResults.length, 2);

const restarted = prepareWithMode("restart");
assert.deepEqual(restarted.result.groups.map((item) => item.no), ["INV-001", "INV-002", "INV-003"]);
assert.equal(restarted.result.skippedGroupResults.length, 0);

const legacyCheckpoint = {
  items: [{ no: "INV-001", status: "success" }],
  groupResults: [{ no: "INV-001", ok: true, filePath: "legacy-packing-list.file" }],
};
const legacyResume = prepareWithMode("continue", legacyCheckpoint);
assert.deepEqual(legacyResume.result.groups.map((item) => item.no), ["INV-001", "INV-002", "INV-003"]);

const resumedClicks = mergeGoodsDispatchGroupResults(workbook.groups, [
  checkpoint.groupResults[1],
  {
    workflowId: GOODS_DISPATCH_WORKFLOW_ID,
    workflowVersion: GOODS_DISPATCH_WORKFLOW_VERSION,
    no: "INV-002",
    ok: true,
    found: true,
    validateClicked: false,
    approveClicked: true,
  },
]);
assert.equal(resumedClicks[0].validateClicked, true);
assert.equal(resumedClicks[0].approveClicked, true);

const loginRun = { runId: "request-session-test" };
const requestSession = await createPackingListDispatchAutomationRequestSession({
  activeRun: loginRun,
  browserEngines: { chromium: {} },
  config: {
    browser: "chromium",
    loginUrl: "https://network.infornexus.com",
  },
  ensureLoggedIn: async () => {},
});
assert.equal(requestSession.authMethod, "browser-login-fallback");
assert.deepEqual(requestSession.cookieMap, {});
assert.equal(requestSession.loginOrigin, "https://network.infornexus.com");
assert.equal(loginRun.progress.phase, "登录 Infor Nexus");

assert.deepEqual(buildGoodsDispatchResultWorkbookRows({ groupResults: checkpoint.groupResults }), [
  { "单号": "INV-001", "是否点击validate": "是", "是否点击approve": "是" },
  { "单号": "INV-002", "是否点击validate": "是", "是否点击approve": "否" },
  { "单号": "INV-003", "是否点击validate": "", "是否点击approve": "" },
]);

const workflowSource = await readFile(new URL("./goods-dispatch-workflow.mjs", import.meta.url), "utf8");
const indexSource = await readFile(new URL("./index.mjs", import.meta.url), "utf8");
const productionModuleFiles = (await readdir(new URL(".", import.meta.url)))
  .filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"));
const productionModuleSource = (await Promise.all(
  productionModuleFiles.map((name) => readFile(new URL(`./${name}`, import.meta.url), "utf8")),
)).join("\n");
assert.match(workflowSource, /#navmenu__inprogressgoodsdispatch/);
assert.match(workflowSource, /\/en\/trade\/GoodsDispatchView\.jsp/);
assert.match(workflowSource, /acceptDownloads:\s*false/);
assert.match(workflowSource, /"Validate"/);
assert.match(workflowSource, /"Approve"/);
assert.doesNotMatch(workflowSource, /waitForEvent\(["']download["']|\.pdf\b/i);
assert.doesNotMatch(indexSource, /downloadDirectory|preparePackingListRunDownloadDirectory|\.pdf\b/i);
assert.doesNotMatch(
  productionModuleSource,
  /\bpdf\b|downloadDirectory|PackingManifestView|downloadPackingManifest|waitForEvent\(["']download["']/i,
);
assert.equal(productionModuleFiles.includes("detail-request.mjs"), false);
assert.equal(productionModuleFiles.includes("download-directory.mjs"), false);
assert.equal(productionModuleFiles.includes("workflow.mjs"), false);

const requireShared = createRequire(new URL("../../../playwright-console/package.json", import.meta.url));
const xlsx = requireShared("xlsx");
const artifactDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-dispatch-result-"));
try {
  const artifacts = await persistGoodsDispatchApprovalArtifacts({
    artifactsDir: artifactDirectory,
    result: { runId: "dispatch-test", groupResults: checkpoint.groupResults },
    runId: "dispatch-test",
    xlsx,
  });
  const workbookResult = xlsx.readFile(artifacts.resultExcelPath);
  assert.deepEqual(workbookResult.SheetNames, ["结果"]);
  assert.deepEqual(
    xlsx.utils.sheet_to_json(workbookResult.Sheets["结果"], { defval: "" }),
    buildGoodsDispatchResultWorkbookRows({ groupResults: checkpoint.groupResults }),
  );
} finally {
  await rm(artifactDirectory, { recursive: true, force: true });
}

console.log("packing-list-dispatch-automation Dispatch resume and result-row tests passed");
