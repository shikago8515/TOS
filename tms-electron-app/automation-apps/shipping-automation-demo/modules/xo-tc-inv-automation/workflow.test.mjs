import assert from "node:assert/strict";
import test from "node:test";

import { readPreviewApproveAction } from "./workflow.mjs";

function createLocator(visible, element = {}) {
  return {
    first() {
      return this;
    },
    async isVisible() {
      return visible;
    },
    async evaluate() {
      return element;
    },
  };
}

function createPage(approveVisible) {
  const hidden = createLocator(false);
  const approve = createLocator(approveVisible, {
    tagName: "input",
    className: "styledActionButton",
    type: "button",
    value: "Approve",
  });
  return {
    locator() {
      return approve;
    },
    getByRole() {
      return hidden;
    },
    async waitForTimeout() {},
  };
}

test("records approve only when the real page action is visible", async () => {
  const visibleResult = await readPreviewApproveAction(createPage(true));
  assert.equal(visibleResult.becameApprove, true);
  assert.equal(visibleResult.visible, true);
  assert.equal(visibleResult.value, "Approve");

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
