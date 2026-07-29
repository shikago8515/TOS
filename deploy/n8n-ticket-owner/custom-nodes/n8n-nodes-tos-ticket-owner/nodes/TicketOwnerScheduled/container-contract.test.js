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
  const dockerfile = await readFile(
    path.join(deploymentRoot, "Dockerfile.n8n-playwright"),
    "utf8"
  );
  const original = await readFile(sourcePath, "utf8");
  const { patchTaskCenterSource } = await import(pathToFileURL(patchPath).href);
  const patched = patchTaskCenterSource(original);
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
  assert.match(patched, /n8nDirectTaskCollection\.allTasks/);
  assert.match(patched, /SELECTED_TICKET_OWNER_TASK_TYPES/);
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
    /const combinedRows = mergeTicketOwnerRows\(odataRows, detailRows, n8nDirectRows\)/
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
    /directFieldType && n8nIsPurchaseOrderNumber\(codes\.string7\)/,
    "A/F/G PO values must be bound to their own task instead of inferred from unrelated numeric attributes"
  );
  assert.match(patched, /return \/\^\\d\{10\}\$\//);
  assert.match(patched, /named\["Type Of Process"\] = requestValue/);
  assert.match(patched, /named\["Request Area"\] = requestValue/);
  assert.equal(patchTaskCenterSource(patched), patched);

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
  assert.match(dockerfile, /patch-ticket-owner-task-center\.mjs/);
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
  assert.equal(workflow.settings.executionTimeout, 4500);
  assert.match(runner, /toBoundedPositiveInteger\([\s\S]*?4000000/);
  assert.ok(
    workflow.settings.executionTimeout * 1000 >= 4000000 + 300000,
    "workflow budget must exceed the capped browser timeout plus orchestration overhead"
  );
});
