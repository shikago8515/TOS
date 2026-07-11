const DEFAULT_FILL_ATTEMPTS = 3;
const DEFAULT_STABLE_READS = 2;

export async function fillLocatorAndVerify(locator, expectedValue, options = {}) {
  const expected = String(expectedValue ?? "");
  const attempts = Math.max(1, Number(options.attempts || DEFAULT_FILL_ATTEMPTS));
  const stableReads = Math.max(1, Number(options.stableReads || DEFAULT_STABLE_READS));
  const timeoutMs = Math.max(500, Number(options.timeoutMs || 8000));
  const settleMs = Math.max(0, Number(options.settleMs ?? 120));
  const label = String(options.label || "input").trim() || "input";
  const normalize = typeof options.normalize === "function"
    ? options.normalize
    : (value) => String(value ?? "").trim();
  let lastActual = "";
  let lastError = null;

  await locator.waitFor({ state: "visible", timeout: timeoutMs });
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await locator.scrollIntoViewIfNeeded().catch(() => {});
      await locator.focus().catch(() => {});
      await locator.fill(expected, { timeout: timeoutMs });
      await locator.evaluate((element) => {
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
        element.blur();
      }).catch(() => {});

      let matchingReads = 0;
      for (let readAttempt = 0; readAttempt < stableReads + 2; readAttempt += 1) {
        if (settleMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, settleMs));
        }
        lastActual = await locator.inputValue({ timeout: timeoutMs }).catch(() => "");
        if (normalize(lastActual) === normalize(expected)) {
          matchingReads += 1;
          if (matchingReads >= stableReads) {
            return { ok: true, attempt, expected, actual: lastActual };
          }
        } else {
          matchingReads = 0;
        }
      }
    } catch (error) {
      lastError = error;
    }
  }

  const detail = lastError instanceof Error && lastError.message
    ? ` ${lastError.message}`
    : "";
  throw new Error(`${label} did not retain the expected value after ${attempts} attempts. Expected "${expected}", current "${lastActual}".${detail}`);
}

export async function verifyLocatorValueStable(locator, expectedValue, options = {}) {
  const expected = String(expectedValue ?? "");
  const stableReads = Math.max(1, Number(options.stableReads || DEFAULT_STABLE_READS));
  const readAttempts = Math.max(stableReads, Number(options.readAttempts || stableReads + 2));
  const settleMs = Math.max(0, Number(options.settleMs ?? 120));
  const timeoutMs = Math.max(500, Number(options.timeoutMs || 5000));
  const label = String(options.label || "input").trim() || "input";
  const normalize = typeof options.normalize === "function"
    ? options.normalize
    : (value) => String(value ?? "").trim();
  let matchingReads = 0;
  let actual = "";

  for (let readAttempt = 0; readAttempt < readAttempts; readAttempt += 1) {
    if (settleMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, settleMs));
    }
    actual = await locator.inputValue({ timeout: timeoutMs }).catch(() => "");
    if (normalize(actual) === normalize(expected)) {
      matchingReads += 1;
      if (matchingReads >= stableReads) {
        return { ok: true, expected, actual };
      }
    } else {
      matchingReads = 0;
    }
  }

  throw new Error(`${label} did not remain stable. Expected "${expected}", current "${actual}".`);
}

export async function closeOwnedPage(candidatePage, ownerPage = null) {
  if (!candidatePage || candidatePage === ownerPage || candidatePage.isClosed?.()) {
    return false;
  }
  await candidatePage.close({ runBeforeUnload: false }).catch(() => {});
  return true;
}
