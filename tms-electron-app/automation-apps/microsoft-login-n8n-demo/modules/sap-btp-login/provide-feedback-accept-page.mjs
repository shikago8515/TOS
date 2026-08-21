import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const ACCEPT_ACTION_SELECTORS = Object.freeze([
  'button[id="__button19"]',
  "button:has(span.sapMBtnAccept)",
  "button.sapMBtn",
]);
const ACCEPT_DIALOG_SELECTOR = "div[id$='--actionDialog'][role='dialog'].sapMDialog";
const FEEDBACK_PODD_INPUT_SELECTOR = [
  "input[name='feedbackPODD']",
  "input[id$='--group-0-SmartField-datePicker-inner']",
].join(", ");
const FEEDBACK_LPD_INPUT_SELECTOR = [
  "input[name='feedbackLPD']",
  "input[id$='--group-1-SmartField-datePicker-inner']",
].join(", ");
const DRC_PODD_INPUT_SELECTOR = [
  "input[name='drcPODDVsPOSDD'][role='combobox']",
  "input[id$='--group-2-SmartField-comboBoxEdit-inner'][role='combobox']",
].join(", ");
const DRC_PODD_ARROW_SELECTOR =
  "span[id$='--group-2-SmartField-comboBoxEdit-arrow'][role='button']";
const DRC_LPD_INPUT_SELECTOR = [
  "input[name='drcLPDVsFPD'][role='combobox']",
  "input[id$='--group-3-SmartField-comboBoxEdit-inner'][role='combobox']",
].join(", ");
const DRC_LPD_ARROW_SELECTOR =
  "span[id$='--group-3-SmartField-comboBoxEdit-arrow'][role='button']";
const COST_INPUT_SELECTOR = [
  "input[name='cost']",
  "input[id$='--group-4-SmartField-input-inner']",
].join(", ");
const COMMENT_INPUT_SELECTOR = [
  "textarea[name='comment']",
  "textarea[id$='--group-5-SmartField-textArea-inner']",
].join(", ");
const ACCEPT_DIALOG_SUBMIT_SELECTOR =
  "button[id$='--dialogButtonSubmit']:has(bdi:text-is('Accept'))";
const ACCEPT_BLANK_DETAIL_REFRESH_LIMIT = 1;

export async function submitProvideFeedbackAccept(
  appPage,
  entry,
  options = {}
) {
  const caseNumber = normalizeText(options.caseNumber) || "unknown";
  const timeoutMs = normalizePositiveInteger(options.timeoutMs, 30000);
  const expected = {
    feedbackPodd: normalizeText(entry?.feedbackPodd),
    feedbackLpd: normalizeText(entry?.feedbackLpd),
    drcPoddVsPosdd: normalizeText(entry?.drcPoddVsPosdd),
    drcLpdVsFpd: normalizeText(entry?.drcLpdVsFpd),
    cost: normalizeText(entry?.cost),
    comment: normalizeMultilineText(entry?.comment),
  };
  let dialogEditor = await findAcceptDialog(appPage);

  if (!dialogEditor) {
    let acceptButton = await waitForVisibleAcceptButton(
      appPage,
      Math.min(timeoutMs, 15000)
    ).catch(() => null);
    if (!acceptButton) {
      const recovery = await recoverBlankProvideFeedbackAcceptPage(appPage, {
        timeoutMs,
        onSurfaceReloaded: options.onSurfaceReloaded,
      });
      acceptButton = recovery.acceptButton;
    }
    if (!acceptButton) {
      const elementMapPath = await captureAcceptElementMap(appPage, {
        artifactsDir: options.artifactsDir,
        caseNumber,
        reason: "accept-action-button-not-found",
      }).catch(() => "");
      throw new Error(
        `Provide Feedback Case ${caseNumber} 未找到页面 Accept 按钮。` +
        (elementMapPath ? ` Element map: ${elementMapPath}.` : "")
      );
    }
    await acceptButton.click();
    dialogEditor = await waitForAcceptDialog(appPage, Math.min(timeoutMs, 15000));
  }

  const observedFeedbackPodd = await fillAndVerifyDate(
    dialogEditor.feedbackPoddInput,
    expected.feedbackPodd,
    caseNumber,
    "Feedback PODD"
  );
  const observedFeedbackLpd = await fillAndVerifyDate(
    dialogEditor.feedbackLpdInput,
    expected.feedbackLpd,
    caseNumber,
    "Feedback LPD"
  );
  const selectedDrcPodd = await selectDrcOption(
    dialogEditor.drcPoddEditor,
    expected.drcPoddVsPosdd,
    Math.min(timeoutMs, 10000),
    "DRCs (PODD vs POSDD)"
  );
  const selectedDrcLpd = await selectDrcOption(
    dialogEditor.drcLpdEditor,
    expected.drcLpdVsFpd,
    Math.min(timeoutMs, 10000),
    "DRCs (LPD vs FPD)"
  );
  const observedCost = await fillAndVerifyCost(
    dialogEditor.costInput,
    expected.cost,
    caseNumber
  );
  await fillAndVerifyComment(dialogEditor.commentInput, expected.comment, caseNumber);

  if (!await dialogEditor.submitButton.isEnabled().catch(() => false)) {
    throw new Error(`Provide Feedback Case ${caseNumber} 的弹窗 Accept 按钮不可用。`);
  }

  let submissionAttempted = false;
  try {
    // 在 click 前置位，避免浏览器已收到点击但 Playwright 超时后重复提交。
    submissionAttempted = true;
    await dialogEditor.submitButton.click();
    const dialogClosed = await waitUntil(async () => {
      if (isPageClosed(appPage)) return true;
      return !await dialogEditor.dialog.isVisible().catch(() => false);
    }, Math.min(timeoutMs, 60000), 200).then(() => true).catch(() => false);
    if (!dialogClosed) {
      const validationMessages = await readAcceptDialogValidationMessages(
        dialogEditor.dialog
      );
      throw createSubmissionAttemptedError(
        `Provide Feedback Case ${caseNumber} 已点击弹窗 Accept，但未确认弹窗关闭；` +
        "为避免重复提交，系统不会自动再次点击。" +
        (validationMessages.length > 0
          ? ` SAP 页面提示：${validationMessages.join("；")}。`
          : "")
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
    selectedDecision: "Accept",
    feedbackPodd: observedFeedbackPodd,
    feedbackLpd: observedFeedbackLpd,
    drcPoddVsPosdd: selectedDrcPodd.selected,
    drcLpdVsFpd: selectedDrcLpd.selected,
    availableDrcPoddOptions: selectedDrcPodd.availableOptions,
    availableDrcLpdOptions: selectedDrcLpd.availableOptions,
    cost: observedCost,
    commentLength: expected.comment.length,
    verificationMode: "provide-feedback-accept-dialog-closed",
  };
}

export async function recoverBlankProvideFeedbackAcceptPage(appPage, options = {}) {
  const timeoutMs = normalizePositiveInteger(options.timeoutMs, 30000);
  const maxRefreshes = normalizeNonNegativeInteger(
    options.maxRefreshes,
    ACCEPT_BLANK_DETAIL_REFRESH_LIMIT
  );
  const findAcceptButton = typeof options.findAcceptButton === "function"
    ? options.findAcceptButton
    : findVisibleAcceptButton;
  const wait = typeof options.wait === "function" ? options.wait : delay;
  let acceptButton = await findAcceptButton(appPage);
  let refreshCount = 0;

  while (!acceptButton && refreshCount < maxRefreshes) {
    refreshCount += 1;
    // 刷新整个 Open in App 详情标签，让 SAP 重新创建缺失的业务 iframe。
    await appPage.reload({
      waitUntil: "commit",
      timeout: Math.min(timeoutMs, 60000),
    }).catch((error) => {
      if (isPageClosed(appPage)) throw error;
    });
    await wait(2500);
    if (typeof options.onSurfaceReloaded === "function") {
      await options.onSurfaceReloaded({ refreshCount, maxRefreshes });
    }
    await waitUntil(async () => {
      acceptButton = await findAcceptButton(appPage);
      return Boolean(acceptButton);
    }, Math.min(timeoutMs, 30000), 200).catch(() => {});
  }

  return { acceptButton, refreshCount };
}

async function findVisibleAcceptButton(appPage) {
  for (const target of listSearchTargets(appPage)) {
    for (const selector of ACCEPT_ACTION_SELECTORS) {
      const candidates = target.locator(selector);
      const count = await candidates.count().catch(() => 0);
      for (let index = 0; index < count; index += 1) {
        const candidate = candidates.nth(index);
        if (!await candidate.isVisible().catch(() => false)) continue;
        const text = normalizeText(await candidate.innerText().catch(() => ""));
        if (text.toLowerCase() === "accept") return candidate;
      }
    }
  }
  return null;
}

async function waitForVisibleAcceptButton(appPage, timeoutMs) {
  let acceptButton = null;
  await waitUntil(async () => {
    acceptButton = await findVisibleAcceptButton(appPage);
    return Boolean(acceptButton);
  }, timeoutMs, 150);
  return acceptButton;
}

async function waitForAcceptDialog(appPage, timeoutMs) {
  let dialogEditor = null;
  await waitUntil(async () => {
    dialogEditor = await findAcceptDialog(appPage);
    return Boolean(dialogEditor);
  }, timeoutMs, 150);
  return dialogEditor;
}

async function findAcceptDialog(appPage) {
  for (const target of listSearchTargets(appPage)) {
    const dialogs = target.locator(ACCEPT_DIALOG_SELECTOR);
    const count = await dialogs.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const dialog = dialogs.nth(index);
      if (!await dialog.isVisible().catch(() => false)) continue;
      const title = normalizeText(
        await dialog.locator("[id$='--actionDialog-title-inner']").first()
          .innerText().catch(() => "")
      );
      if (title.toLowerCase() !== "accept") continue;

      const feedbackPoddInput = dialog.locator(FEEDBACK_PODD_INPUT_SELECTOR).first();
      const feedbackLpdInput = dialog.locator(FEEDBACK_LPD_INPUT_SELECTOR).first();
      const drcPoddInput = dialog.locator(DRC_PODD_INPUT_SELECTOR).first();
      const drcPoddArrow = dialog.locator(DRC_PODD_ARROW_SELECTOR).first();
      const drcLpdInput = dialog.locator(DRC_LPD_INPUT_SELECTOR).first();
      const drcLpdArrow = dialog.locator(DRC_LPD_ARROW_SELECTOR).first();
      const costInput = dialog.locator(COST_INPUT_SELECTOR).first();
      const commentInput = dialog.locator(COMMENT_INPUT_SELECTOR).first();
      const submitButton = dialog.locator(ACCEPT_DIALOG_SUBMIT_SELECTOR).first();
      const requiredElementsVisible = await Promise.all([
        feedbackPoddInput.isVisible().catch(() => false),
        feedbackLpdInput.isVisible().catch(() => false),
        drcPoddInput.isVisible().catch(() => false),
        drcLpdInput.isVisible().catch(() => false),
        costInput.isVisible().catch(() => false),
        commentInput.isVisible().catch(() => false),
        submitButton.isVisible().catch(() => false),
      ]);
      if (!requiredElementsVisible.every(Boolean)) continue;

      return {
        target,
        dialog,
        feedbackPoddInput,
        feedbackLpdInput,
        drcPoddEditor: { target, input: drcPoddInput, arrow: drcPoddArrow },
        drcLpdEditor: { target, input: drcLpdInput, arrow: drcLpdArrow },
        costInput,
        commentInput,
        submitButton,
      };
    }
  }
  return null;
}

async function fillAndVerifyDate(input, desiredValue, caseNumber, fieldName) {
  const placeholder = normalizeText(
    await input.getAttribute("placeholder").catch(() => "")
  );
  const localizedValue = formatDateForInputPlaceholder(desiredValue, placeholder);
  await input.fill(localizedValue);
  await input.press("Enter").catch(() => {});
  await input.press("Tab").catch(() => {});
  let observedValue = "";
  let ariaInvalid = "";
  const committed = await waitUntil(async () => {
    observedValue = normalizeText(await input.inputValue().catch(() => ""));
    ariaInvalid = String(await input.getAttribute("aria-invalid").catch(() => "") || "");
    return ariaInvalid !== "true" && dateValuesEquivalent(observedValue, desiredValue);
  }, 3000, 100).then(() => true).catch(() => false);
  if (!committed) {
    throw new Error(
      `Provide Feedback Case ${caseNumber} 的 ${fieldName} 未正确写入；` +
      `期望：${desiredValue || "空"}，实际：${observedValue || "空"}` +
      (ariaInvalid === "true" ? "，SAP 日期控件判定为无效值。" : "。")
    );
  }
  return observedValue;
}

async function readAcceptDialogValidationMessages(dialog) {
  const text = normalizeMultilineText(
    await dialog.innerText().catch(() => "")
  );
  return Array.from(new Set(text.split("\n")
    .map((line) => normalizeText(line))
    .filter((line) => /required field|invalid|must be|is required/i.test(line))))
    .slice(0, 8);
}

async function selectDrcOption(editor, desiredValue, timeoutMs, fieldName) {
  let observedValue = normalizeText(
    await editor.input.inputValue().catch(() => "")
  );
  if (!isDrcSelectionRequested(desiredValue)) {
    return { selected: observedValue, availableOptions: [], skipped: true };
  }
  if (drcOptionMatchesDisplayValue(observedValue, desiredValue)) {
    return { selected: observedValue, availableOptions: [] };
  }

  const deadline = Date.now() + timeoutMs;
  const availableOptions = new Set();
  let exactOption = null;
  for (let openAttempt = 1; openAttempt <= 3 && Date.now() < deadline; openAttempt += 1) {
    const popup = await openComboBoxPopup(editor, deadline).catch(() => null);
    if (popup) {
      const optionDeadline = Math.min(deadline, Date.now() + 3000);
      while (Date.now() < optionDeadline && !exactOption) {
        const options = popup.locator("li[role='option'], li.sapMComboBoxBaseItem");
        const optionCount = await options.count().catch(() => 0);
        for (let index = 0; index < optionCount; index += 1) {
          const option = options.nth(index);
          if (!await option.isVisible().catch(() => false)) continue;
          const optionText = normalizeText(await option.innerText().catch(() => ""));
          if (optionText) availableOptions.add(optionText);
          if (drcOptionMatchesDisplayValue(optionText, desiredValue)) {
            exactOption = option;
            break;
          }
        }
        if (!exactOption) await delay(150);
      }
    }
    if (exactOption) break;

    // SAP UI5 的 value-help 可能短暂显示 No data，只重开当前下拉，不重跑整个 Case。
    await editor.input.press("Escape").catch(() => {});
    await delay(150);
  }
  if (!exactOption) {
    throw new Error(
      `${fieldName} ${desiredValue} 未找到。可用选项：` +
      `${[...availableOptions].join("、") || "无"}。`
    );
  }

  await exactOption.scrollIntoViewIfNeeded().catch(() => {});
  await exactOption.click({
    timeout: Math.max(250, Math.min(3000, deadline - Date.now())),
  });
  const committed = await waitUntil(async () => {
    observedValue = normalizeText(await editor.input.inputValue().catch(() => ""));
    return drcOptionMatchesDisplayValue(observedValue, desiredValue);
  }, Math.max(250, Math.min(3000, deadline - Date.now())), 100)
    .then(() => true)
    .catch(() => false);
  if (!committed) {
    throw new Error(
      `${fieldName} ${desiredValue} 已点击但未写入控件；实际值：` +
      `${observedValue || "空"}。`
    );
  }

  return { selected: observedValue, availableOptions: [...availableOptions] };
}

async function openComboBoxPopup(editor, deadline) {
  const visiblePopup = await findVisibleComboBoxPopup(editor);
  if (visiblePopup) return visiblePopup;

  const clickTimeoutMs = Math.max(250, Math.min(2000, deadline - Date.now()));
  if (await editor.arrow.isVisible().catch(() => false)) {
    await editor.arrow.click({ timeout: clickTimeoutMs });
  } else {
    await editor.input.click({ timeout: clickTimeoutMs });
    await editor.input.press("Alt+ArrowDown").catch(() => {});
  }
  return waitForComboBoxPopup(
    editor,
    Math.max(250, Math.min(2000, deadline - Date.now()))
  );
}

async function waitForComboBoxPopup(editor, timeoutMs) {
  let popup = null;
  await waitUntil(async () => {
    popup = await findVisibleComboBoxPopup(editor);
    return Boolean(popup);
  }, timeoutMs, 100);
  return popup;
}

async function findVisibleComboBoxPopup(editor) {
  const comboBoxId = await editor.input.evaluate((node) => (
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
    if (await candidate.isVisible().catch(() => false)) return candidate;
  }
  return null;
}

async function fillAndVerifyCost(input, desiredValue, caseNumber) {
  await input.fill(desiredValue);
  await input.press("Tab").catch(() => {});
  let observedValue = "";
  const committed = await waitUntil(async () => {
    observedValue = normalizeText(await input.inputValue().catch(() => ""));
    return numericValuesEquivalent(observedValue, desiredValue);
  }, 3000, 100).then(() => true).catch(() => false);
  if (!committed) {
    throw new Error(
      `Provide Feedback Case ${caseNumber} 的 Cost 未正确写入；` +
      `期望：${desiredValue || "空"}，实际：${observedValue || "空"}。`
    );
  }
  return observedValue;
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

async function captureAcceptElementMap(appPage, options = {}) {
  if (!options.artifactsDir) return "";
  const elementMaps = [];
  for (const target of listSearchTargets(appPage)) {
    const elements = await target.evaluate(() => {
      const selectors = [
        "button[id='__button19']",
        "button.sapMBtn",
        "div[id$='--actionDialog'][role='dialog']",
        "input[name='feedbackPODD']",
        "input[name='feedbackLPD']",
        "input[name='drcPODDVsPOSDD']",
        "input[name='drcLPDVsFPD']",
        "input[name='cost']",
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
        ariaLabelledBy: node.getAttribute("aria-labelledby") || "",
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

export function drcOptionMatchesDisplayValue(observedValue, desiredValue) {
  const observedCode = extractDrcCode(observedValue);
  const desiredCode = extractDrcCode(desiredValue);
  if (observedCode || desiredCode) {
    return Boolean(observedCode && desiredCode && observedCode === desiredCode);
  }
  return textsEqualIgnoreCase(observedValue, desiredValue);
}

export function isDrcSelectionRequested(value) {
  return Boolean(normalizeText(value));
}

export function dateValuesEquivalent(observedValue, desiredValue) {
  const observedDate = normalizeDateKey(observedValue);
  const desiredDate = normalizeDateKey(desiredValue);
  if (observedDate || desiredDate) {
    return Boolean(observedDate && desiredDate && observedDate === desiredDate);
  }
  return textsEqualIgnoreCase(observedValue, desiredValue);
}

export function formatDateForInputPlaceholder(value, placeholder) {
  const dateKey = normalizeDateKey(value);
  if (!dateKey) return normalizeText(value);
  if (/年.*月.*日/.test(normalizeText(placeholder))) {
    const [year, month, day] = dateKey.split("-").map(Number);
    return `${year}年${month}月${day}日`;
  }
  return normalizeText(value);
}

export function numericValuesEquivalent(observedValue, desiredValue) {
  const observedNumber = normalizeNumericValue(observedValue);
  const desiredNumber = normalizeNumericValue(desiredValue);
  if (observedNumber !== null || desiredNumber !== null) {
    return observedNumber !== null && desiredNumber !== null &&
      Math.abs(observedNumber - desiredNumber) < Number.EPSILON;
  }
  return textsEqualIgnoreCase(observedValue, desiredValue);
}

function extractDrcCode(value) {
  return normalizeText(value).match(/(?:^|\D)(\d{4})(?=\D|$)/)?.[1] || "";
}

function normalizeDateKey(value) {
  const text = normalizeText(value);
  if (!text) return "";

  let match = text.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
  if (match) return buildDateKey(match[1], match[2], match[3]);

  match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return buildDateKey(match[1], match[2], match[3]);

  match = text.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s*,?\s*(\d{4})$/);
  if (match) return buildDateKey(match[3], resolveMonthNumber(match[2]), match[1]);

  match = text.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (match) return buildDateKey(match[3], resolveMonthNumber(match[1]), match[2]);

  match = text.match(/^(\d{1,4})[/.](\d{1,2})[/.](\d{1,4})$/);
  if (match) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const third = Number(match[3]);
    if (match[1].length === 4) return buildDateKey(first, second, third);
    if (match[3].length === 4) {
      return first > 12
        ? buildDateKey(third, second, first)
        : second > 12
          ? buildDateKey(third, first, second)
          : buildDateKey(third, second, first);
    }
  }
  return "";
}

function resolveMonthNumber(value) {
  const month = String(value || "").replace(/\./g, "").toLocaleLowerCase("en-US");
  return {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    august: 8,
    sep: 9,
    sept: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
  }[month] || 0;
}

function buildDateKey(yearValue, monthValue, dayValue) {
  const year = Number(yearValue);
  const month = Number(monthValue);
  const day = Number(dayValue);
  if (!Number.isInteger(year) || year < 1900 || year > 9999) return "";
  if (!Number.isInteger(month) || month < 1 || month > 12) return "";
  if (!Number.isInteger(day) || day < 1 || day > 31) return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return "";
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-` +
    String(day).padStart(2, "0");
}

function normalizeNumericValue(value) {
  const normalized = normalizeText(value).replace(/,/g, "");
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeNonNegativeInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function escapeCssAttribute(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function createSubmissionAttemptedError(message) {
  const error = new Error(message);
  error.submissionAttempted = true;
  return error;
}
