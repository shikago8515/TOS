"use strict";

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");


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
  assert.ok(nodeTypes.has("n8n-nodes-base.executeWorkflowTrigger"));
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
