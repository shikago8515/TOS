import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { readPreviewApproveAction } from "./workflow.mjs";

const workflowSource = readFileSync(new URL("./workflow.mjs", import.meta.url), "utf8");

function createLocator(visible) {
  return {
    first() {
      return this;
    },
    async isVisible() {
      return visible;
    },
  };
}

function createPage(approveVisible) {
  const hidden = createLocator(false);
  const approve = createLocator(approveVisible);
  return {
    locator() {
      return approve;
    },
    getByRole() {
      return hidden;
    },
  };
}

test("records approve only when the real page action is visible", async () => {
  const visibleResult = await readPreviewApproveAction(createPage(true));
  assert.deepEqual(visibleResult, {
    becameApprove: true,
    visible: true,
    source: "approve-input",
  });

  const hiddenResult = await readPreviewApproveAction(createPage(false));
  assert.deepEqual(hiddenResult, {
    becameApprove: false,
    visible: false,
    source: "approve-action-not-visible",
  });

  const failedReadResult = await readPreviewApproveAction({
    locator() {
      throw new Error("page already closed");
    },
  });
  assert.deepEqual(failedReadResult, {
    becameApprove: false,
    visible: false,
    source: "approve-action-read-failed",
  });
});

test("keeps PDF download ahead of the reporting-only approve read", () => {
  const functionStart = workflowSource.indexOf("async function clickPreviewValidateButton(");
  const functionEnd = workflowSource.indexOf(
    "export async function readPreviewApproveAction(",
    functionStart,
  );
  assert.ok(functionStart >= 0, "Validate workflow function must exist");
  assert.ok(functionEnd > functionStart, "Approve reader must follow the Validate workflow");

  const functionSource = workflowSource.slice(functionStart, functionEnd);
  const downloadIndex = functionSource.indexOf(
    "result.previewPdfDownloadResult = await downloadTcInvPreviewPdfAfterValidate(",
  );
  const approveReadIndex = functionSource.indexOf(
    "result.approveResult = await readPreviewApproveAction(page);",
  );

  assert.ok(downloadIndex >= 0, "the existing PDF download call must remain present");
  assert.ok(
    approveReadIndex > downloadIndex,
    "Approve must be read only after the existing PDF download finishes",
  );
  assert.doesNotMatch(
    functionSource,
    /if\s*\([^)]*approveResult/,
    "Approve is report-only and must not gate download or workflow success",
  );
  assert.match(
    functionSource,
    /throw error;/,
    "the original download failure must still propagate",
  );
});

test("reads 500 independent approve page states without leaking failures", async () => {
  let approvedCount = 0;
  let hiddenCount = 0;
  let readFailureCount = 0;

  for (let index = 0; index < 500; index += 1) {
    let result;
    if (index % 25 === 0) {
      result = await readPreviewApproveAction({
        locator() {
          throw new Error("simulated page close");
        },
      });
    } else {
      result = await readPreviewApproveAction(createPage(index % 2 === 0));
    }

    if (result.source === "approve-action-read-failed") {
      readFailureCount += 1;
      assert.equal(result.becameApprove, false);
    } else if (result.becameApprove) {
      approvedCount += 1;
    } else {
      hiddenCount += 1;
    }
  }

  assert.equal(approvedCount + hiddenCount + readFailureCount, 500);
  assert.equal(readFailureCount, 20);
  assert.equal(approvedCount, 240);
  assert.equal(hiddenCount, 240);
});
