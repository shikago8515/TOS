const ACTION_CONTROL_ID_MARKER = "responseOptionsButtonMenu";

export const TASK_CENTER_CLAIM_LABELS = Object.freeze([
  "claim",
  "\u9886\u53d6",
]);

export function extractTaskCenterRowBindingKey(rowId) {
  const normalized = String(rowId || "").trim();
  if (!normalized) return "";

  const match = normalized.match(/(?:tableItem-)?(__clone\d+)$/i);
  return match?.[1] || "";
}

export function isTaskCenterClaimLabel(value) {
  const normalized = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("en-US");
  return TASK_CENTER_CLAIM_LABELS.includes(normalized);
}

export function buildTaskCenterCaseActionSelectors(rowId, control) {
  const bindingKey = extractTaskCenterRowBindingKey(rowId);
  const suffix = control === "claim"
    ? "-internalSplitBtn-textButton"
    : "-internalSplitBtn-arrowButton";
  const selectors = [];

  if (bindingKey) {
    selectors.push(
      `button[id$='${ACTION_CONTROL_ID_MARKER}-${bindingKey}${suffix}']`
    );
  }

  if (control === "claim") {
    selectors.push(
      `button[id*='${ACTION_CONTROL_ID_MARKER}'][id$='-internalSplitBtn-textButton']`,
      `button[id*='${ACTION_CONTROL_ID_MARKER}'][class*='sapMSBText']`
    );
  } else {
    selectors.push(
      `button[id*='${ACTION_CONTROL_ID_MARKER}'][id$='-internalSplitBtn-arrowButton']`,
      `button[id*='${ACTION_CONTROL_ID_MARKER}'][id$='-arrowButton']`,
      `[id*='${ACTION_CONTROL_ID_MARKER}'] button[aria-haspopup='menu']`
    );
  }

  return selectors;
}

export function buildTaskCenterOpenInAppMenuSelectors(rowId) {
  const bindingKey = extractTaskCenterRowBindingKey(rowId);
  if (!bindingKey) return [];

  return [
    `[id$='ResponseOptionsMenu-${bindingKey}-menuWrapper'] li[role='menuitem']`,
    `[id$='ResponseOptionsMenu-${bindingKey}'] li[role='menuitem']`,
  ];
}

async function firstVisibleLocator(root, selectors) {
  for (const selector of selectors) {
    const candidates = root.locator(selector);
    const count = await candidates.count().catch(() => 0);
    for (let index = 0; index < Math.min(count, 20); index += 1) {
      const candidate = candidates.nth(index);
      if (await candidate.isVisible().catch(() => false)) {
        return { locator: candidate, selector };
      }
    }
  }
  return null;
}

export async function findTaskCenterCaseActionControl(matchedCaseRow, control) {
  if (!matchedCaseRow?.row || !matchedCaseRow?.target) return null;

  const rowId = matchedCaseRow.rowId
    || await matchedCaseRow.row.getAttribute("id").catch(() => "");
  const selectors = buildTaskCenterCaseActionSelectors(rowId, control);

  // SAP UI5 can render a responsive table action outside the <tr>. Search the
  // current row first, then use the shared __cloneNN binding key in its frame.
  const insideRow = await firstVisibleLocator(matchedCaseRow.row, selectors);
  if (insideRow) {
    return { ...insideRow, target: matchedCaseRow.target, scope: "row" };
  }

  const bindingKey = extractTaskCenterRowBindingKey(rowId);
  if (!bindingKey) return null;
  const exactFrameSelectors = selectors.filter((selector) => selector.includes(bindingKey));
  const insideFrame = await firstVisibleLocator(matchedCaseRow.target, exactFrameSelectors);
  if (!insideFrame) return null;

  return { ...insideFrame, target: matchedCaseRow.target, scope: "frame-binding" };
}

export async function findTaskCenterOpenInAppMenuItem(matchedCaseRow) {
  if (!matchedCaseRow?.target) return null;
  const rowId = matchedCaseRow.rowId
    || await matchedCaseRow.row?.getAttribute("id").catch(() => "");
  const selectors = buildTaskCenterOpenInAppMenuSelectors(rowId);

  for (const selector of selectors) {
    const candidates = matchedCaseRow.target.locator(selector);
    const count = await candidates.count().catch(() => 0);
    const enabledVisible = [];
    for (let index = 0; index < Math.min(count, 10); index += 1) {
      const candidate = candidates.nth(index);
      if (!await candidate.isVisible().catch(() => false)) continue;
      if (!await candidate.isEnabled().catch(() => true)) continue;
      enabledVisible.push(candidate);
    }
    if (enabledVisible.length === 1) {
      return {
        target: matchedCaseRow.target,
        selector,
        locator: enabledVisible[0],
        scope: "row-binding-menu-wrapper",
      };
    }
  }

  return null;
}

export async function claimTaskCenterCaseRowIfAvailable(matchedCaseRow) {
  const control = await findTaskCenterCaseActionControl(matchedCaseRow, "claim");
  if (!control) {
    return { clicked: false, reason: "claim-control-not-found" };
  }

  const activation = await control.locator.evaluate((element) => {
    const normalize = (value) => String(value || "")
      .replace(/\s+/g, " ")
      .trim();
    const label = normalize(
      element.innerText
      || element.textContent
      || element.value
      || element.getAttribute?.("aria-label")
      || element.getAttribute?.("title")
    );
    const normalized = label.toLocaleLowerCase("en-US");
    const id = normalize(element.id);
    const exactClaim = normalized === "claim" || normalized === "\u9886\u53d6";
    const exactPrimaryControl = id.includes("responseOptionsButtonMenu")
      && /-internalSplitBtn-textButton$/i.test(id);
    if (!exactClaim || !exactPrimaryControl) {
      return { clicked: false, label, id };
    }
    if (typeof element.click !== "function") {
      throw new Error("Exact Task Center Claim control cannot be activated.");
    }
    element.click();
    return { clicked: true, label, id };
  });
  if (!activation.clicked) {
    return {
      clicked: false,
      label: activation.label,
      reason: "already-claimed-or-other-action",
    };
  }
  return { clicked: true, label: activation.label, scope: control.scope };
}
