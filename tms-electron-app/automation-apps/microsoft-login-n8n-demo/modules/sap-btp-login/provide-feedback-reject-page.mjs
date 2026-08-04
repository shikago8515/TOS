import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const REJECT_ACTION_SELECTORS = Object.freeze([
  'button[id="__button20"]',
  "button:has(span.sapMBtnReject)",
  "button.sapMBtn",
]);
const REJECT_DIALOG_SELECTOR = "div[id$='--actionDialog'][role='dialog'].sapMDialog";
const REJECTION_REASON_INPUT_SELECTOR = [
  "input[name='RejectReason_ID'][role='combobox']",
  "input[id$='--group-0-SmartField-comboBoxEdit-inner'][role='combobox']",
].join(", ");
const REJECTION_REASON_ARROW_SELECTOR = [
  "span[id$='--group-0-SmartField-comboBoxEdit-arrow'][role='button']",
  "span[role='button'][title='Select Options']",
].join(", ");
const COMMENT_INPUT_SELECTOR = [
  "textarea[name='comment']",
  "textarea[id$='--group-1-SmartField-textArea-inner']",
].join(", ");
const REJECT_DIALOG_SUBMIT_SELECTOR =
  "button[id$='--dialogButtonSubmit']:has(bdi:text-is('Reject'))";

export async function submitProvideFeedbackReject(
  appPage,
  entry,
  options = {}
) {
  const caseNumber = normalizeText(options.caseNumber) || "unknown";
  const timeoutMs = normalizePositiveInteger(options.timeoutMs, 30000);
  const rejectionReason = normalizeText(entry?.rejectionReason);
  const comment = normalizeMultilineText(entry?.comment);
  let dialogEditor = await findRejectDialog(appPage);

  if (!dialogEditor) {
    const rejectButton = await waitForVisibleRejectButton(
      appPage,
      Math.min(timeoutMs, 30000)
    ).catch(() => null);
    if (!rejectButton) {
      const elementMapPath = await captureRejectElementMap(appPage, {
        artifactsDir: options.artifactsDir,
        caseNumber,
        reason: "reject-action-button-not-found",
      }).catch(() => "");
      throw new Error(
        `Provide Feedback Case ${caseNumber} 未找到页面 Reject 按钮。` +
        (elementMapPath ? ` Element map: ${elementMapPath}.` : "")
      );
    }
    await rejectButton.click();
    dialogEditor = await waitForRejectDialog(appPage, Math.min(timeoutMs, 15000));
  }

  const selectedReasonResult = await selectRejectionReason(
    dialogEditor,
    rejectionReason,
    Math.min(timeoutMs, 10000)
  );
  await fillAndVerifyComment(dialogEditor.commentInput, comment, caseNumber);

  if (!await dialogEditor.submitButton.isEnabled().catch(() => false)) {
    throw new Error(`Provide Feedback Case ${caseNumber} 的弹窗 Reject 按钮不可用。`);
  }

  let submissionAttempted = false;
  try {
    // 在 click 前置位，避免浏览器已收到点击但 Playwright 超时后重复提交。
    submissionAttempted = true;
    await dialogEditor.submitButton.click();
    const dialogClosed = await waitUntil(async () => {
      if (isPageClosed(appPage)) return true;
      return !await dialogEditor.dialog.isVisible().catch(() => false);
    }, Math.min(timeoutMs, 30000), 200).then(() => true).catch(() => false);
    if (!dialogClosed) {
      throw createSubmissionAttemptedError(
        `Provide Feedback Case ${caseNumber} 已点击弹窗 Reject，但未确认弹窗关闭；` +
        "为避免重复提交，系统不会自动再次点击。"
      );
    }
  } catch (error) {
    if (submissionAttempted) error.submissionAttempted = true;
    throw error;
  }

  return {
    clicked: true,
    submitted: true,
    submissionAttempted: true,
    verified: true,
    selectedDecision: "Reject",
    selectedReason: selectedReasonResult.selected,
    availableOptions: selectedReasonResult.availableOptions,
    commentLength: comment.length,
    verificationMode: "provide-feedback-reject-dialog-closed",
  };
}

async function findVisibleRejectButton(appPage) {
  for (const target of listSearchTargets(appPage)) {
    for (const selector of REJECT_ACTION_SELECTORS) {
      const candidates = target.locator(selector);
      const count = await candidates.count().catch(() => 0);
      for (let index = 0; index < count; index += 1) {
        const candidate = candidates.nth(index);
        if (!await candidate.isVisible().catch(() => false)) continue;
        const text = normalizeText(await candidate.innerText().catch(() => ""));
        if (text.toLowerCase() === "reject") return candidate;
      }
    }
  }
  return null;
}

async function waitForVisibleRejectButton(appPage, timeoutMs) {
  let rejectButton = null;
  await waitUntil(async () => {
    rejectButton = await findVisibleRejectButton(appPage);
    return Boolean(rejectButton);
  }, timeoutMs, 150);
  return rejectButton;
}

async function waitForRejectDialog(appPage, timeoutMs) {
  let dialogEditor = null;
  await waitUntil(async () => {
    dialogEditor = await findRejectDialog(appPage);
    return Boolean(dialogEditor);
  }, timeoutMs, 150);
  return dialogEditor;
}

async function findRejectDialog(appPage) {
  for (const target of listSearchTargets(appPage)) {
    const dialogs = target.locator(REJECT_DIALOG_SELECTOR);
    const count = await dialogs.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const dialog = dialogs.nth(index);
      if (!await dialog.isVisible().catch(() => false)) continue;
      const title = normalizeText(
        await dialog.locator("[id$='--actionDialog-title-inner']").first()
          .innerText().catch(() => "")
      );
      if (title.toLowerCase() !== "reject") continue;

      const reasonInput = dialog.locator(REJECTION_REASON_INPUT_SELECTOR).first();
      const reasonArrow = dialog.locator(REJECTION_REASON_ARROW_SELECTOR).first();
      const commentInput = dialog.locator(COMMENT_INPUT_SELECTOR).first();
      const submitButton = dialog.locator(REJECT_DIALOG_SUBMIT_SELECTOR).first();
      const requiredElementsVisible = await Promise.all([
        reasonInput.isVisible().catch(() => false),
        commentInput.isVisible().catch(() => false),
        submitButton.isVisible().catch(() => false),
      ]);
      if (!requiredElementsVisible.every(Boolean)) continue;

      return {
        target,
        dialog,
        reasonInput,
        reasonArrow,
        commentInput,
        submitButton,
      };
    }
  }
  return null;
}

async function selectRejectionReason(editor, desiredValue, timeoutMs) {
  let observedValue = normalizeText(
    await editor.reasonInput.inputValue().catch(() => "")
  );
  if (rejectionReasonMatchesDisplayValue(observedValue, desiredValue)) {
    return { selected: observedValue, availableOptions: [] };
  }

  const deadline = Date.now() + timeoutMs;
  const availableOptions = new Set();
  let exactOption = null;
  for (let openAttempt = 1; openAttempt <= 3 && Date.now() < deadline; openAttempt += 1) {
    const popup = await openReasonPopup(editor, deadline).catch(() => null);
    if (popup) {
      const optionDeadline = Math.min(deadline, Date.now() + 3000);
      while (Date.now() < optionDeadline && !exactOption) {
        const options = popup.locator(
          "li[role='option'], li.sapMComboBoxBaseItem"
        );
        const optionCount = await options.count().catch(() => 0);
        for (let index = 0; index < optionCount; index += 1) {
          const option = options.nth(index);
          if (!await option.isVisible().catch(() => false)) continue;
          const optionText = normalizeText(
            await option.innerText().catch(() => "")
          );
          if (optionText) availableOptions.add(optionText);
          if (rejectionReasonMatchesDisplayValue(optionText, desiredValue)) {
            exactOption = option;
            break;
          }
        }
        if (!exactOption) await delay(150);
      }
    }
    if (exactOption) break;

    // SAP UI5 can transiently show "No data" before value-help binding settles.
    // Reopen the popup here instead of restarting the entire Case workflow.
    await editor.reasonInput.press("Escape").catch(() => {});
    await delay(150);
  }
  if (!exactOption) {
    throw new Error(
      `Rejection Reason ${desiredValue} 未找到。可用选项：` +
      `${[...availableOptions].join("、") || "无"}。`
    );
  }

  await exactOption.scrollIntoViewIfNeeded().catch(() => {});
  await exactOption.click({
    timeout: Math.max(250, Math.min(3000, deadline - Date.now())),
  });
  const committed = await waitUntil(async () => {
    observedValue = normalizeText(
      await editor.reasonInput.inputValue().catch(() => "")
    );
    return rejectionReasonMatchesDisplayValue(observedValue, desiredValue);
  }, Math.max(250, Math.min(3000, deadline - Date.now())), 100)
    .then(() => true)
    .catch(() => false);
  if (!committed) {
    throw new Error(
      `Rejection Reason ${desiredValue} 已点击但未写入控件；实际值：` +
      `${observedValue || "空"}。`
    );
  }

  return { selected: observedValue, availableOptions: [...availableOptions] };
}

async function openReasonPopup(editor, deadline) {
  const visiblePopup = await findVisibleReasonPopup(editor);
  if (visiblePopup) return visiblePopup;

  const clickTimeoutMs = Math.max(250, Math.min(2000, deadline - Date.now()));
  if (await editor.reasonArrow.isVisible().catch(() => false)) {
    await editor.reasonArrow.click({ timeout: clickTimeoutMs });
  } else {
    await editor.reasonInput.click({ timeout: clickTimeoutMs });
    await editor.reasonInput.press("Alt+ArrowDown").catch(() => {});
  }
  return waitForReasonPopup(
    editor,
    Math.max(250, Math.min(2000, deadline - Date.now()))
  );
}

async function waitForReasonPopup(editor, timeoutMs) {
  let popup = null;
  await waitUntil(async () => {
    popup = await findVisibleReasonPopup(editor);
    return Boolean(popup);
  }, timeoutMs, 100);
  return popup;
}

async function findVisibleReasonPopup(editor) {
  const comboBoxId = await editor.reasonInput.evaluate((node) => (
    node.closest(".sapMComboBox, .sapMComboBoxBase")?.id ||
    String(node.id || "").replace(/-inner$/, "")
  )).catch(() => "");
  const popupSelector = comboBoxId
    ? `[id="${escapeCssAttribute(comboBoxId)}-popup-list-listUl"][role='listbox']`
    : "ul[id$='popup-list-listUl'][role='listbox']";
  const candidates = editor.target.locator(popupSelector);
  const count = await candidates.count().catch(() => 0);
  for (let index = 0; index < count; index += 1) {
    const candidate = candidates.nth(index);
    if (await candidate.isVisible().catch(() => false)) {
      return candidate;
    }
  }
  return null;
}

async function fillAndVerifyComment(commentInput, comment, caseNumber) {
  await commentInput.fill(comment);
  const observedComment = normalizeMultilineText(
    await commentInput.inputValue().catch(() => "")
  );
  if (observedComment !== comment) {
    throw new Error(`Provide Feedback Case ${caseNumber} 的 Comment 未正确写入。`);
  }
}

async function captureRejectElementMap(appPage, options = {}) {
  if (!options.artifactsDir) return "";
  const elementMaps = [];
  for (const target of listSearchTargets(appPage)) {
    const elements = await target.evaluate(() => {
      const selectors = [
        "button[id='__button20']",
        "button.sapMBtn",
        "div[id$='--actionDialog'][role='dialog']",
        "input[name='RejectReason_ID']",
        "textarea[name='comment']",
        "button[id$='--dialogButtonSubmit']",
      ];
      return selectors.flatMap((selector) => Array.from(
        document.querySelectorAll(selector)
      ).slice(0, 8).map((node) => ({
        selector,
        tagName: node.tagName,
        id: node.id || "",
        name: node.getAttribute("name") || "",
        role: node.getAttribute("role") || "",
        ariaLabel: node.getAttribute("aria-label") || "",
        text: String(node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 240),
        outerHTML: String(node.outerHTML || "").slice(0, 1200),
      })));
    }).catch(() => []);
    elementMaps.push({
      url: typeof target.url === "function" ? target.url() : "",
      elements,
    });
  }

  await mkdir(options.artifactsDir, { recursive: true });
  const safeCaseNumber = String(options.caseNumber || "unknown")
    .replace(/[^A-Za-z0-9._-]+/g, "-");
  const safeReason = String(options.reason || "diagnostic")
    .replace(/[^A-Za-z0-9._-]+/g, "-");
  const outputPath = path.join(
    options.artifactsDir,
    `${safeCaseNumber}-provide-feedback-${safeReason}-element-map.json`
  );
  await writeFile(
    outputPath,
    JSON.stringify({
      caseNumber: options.caseNumber,
      reason: options.reason,
      elementMaps,
    }, null, 2)
  );
  return outputPath;
}

function listSearchTargets(appPage) {
  const targets = [appPage];
  if (typeof appPage?.frames !== "function") return targets;
  const mainFrame = typeof appPage.mainFrame === "function"
    ? appPage.mainFrame()
    : null;
  for (const frame of appPage.frames()) {
    if (frame !== mainFrame) targets.push(frame);
  }
  return targets;
}

function waitUntil(predicate, timeoutMs, intervalMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = async () => {
      try {
        if (await predicate()) return resolve(true);
      } catch {
        // 页面切换期间允许短暂读取失败，直至超时。
      }
      if (Date.now() >= deadline) {
        return reject(new Error(`Timed out after ${timeoutMs}ms.`));
      }
      setTimeout(poll, intervalMs);
    };
    poll();
  });
}

function delay(waitMs) {
  return new Promise((resolve) => setTimeout(resolve, waitMs));
}

function isPageClosed(appPage) {
  return typeof appPage?.isClosed === "function" && appPage.isClosed();
}

function normalizeText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function normalizeMultilineText(value) {
  return String(value ?? "").replace(/\r\n/g, "\n").trim();
}

function textsEqualIgnoreCase(left, right) {
  return normalizeText(left).toLocaleLowerCase("en-US") ===
    normalizeText(right).toLocaleLowerCase("en-US");
}

export function rejectionReasonMatchesDisplayValue(observedValue, desiredValue) {
  const observed = normalizeText(observedValue);
  const desired = normalizeText(desiredValue);
  if (textsEqualIgnoreCase(observed, desired)) return true;
  if (!observed || !desired) return false;
  const escapedDesired = escapeRegExp(desired);
  return new RegExp(
    `^${escapedDesired}\\s+\\([A-Z0-9._-]{1,40}\\)$`,
    "i"
  ).test(observed);
}

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function escapeCssAttribute(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createSubmissionAttemptedError(message) {
  const error = new Error(message);
  error.submissionAttempted = true;
  return error;
}
