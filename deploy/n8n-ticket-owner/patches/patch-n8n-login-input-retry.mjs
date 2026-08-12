import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DEFAULT_TARGET =
  "/opt/tos/tms-electron-app/automation-apps/microsoft-login-n8n-demo/server.mjs";

const HELPER = `async function fillLoginInputWithRetry(
  page,
  selectors,
  value,
  timeoutMs = 30000,
  skipSelectors = [],
  submitSelectors = []
) {
  const maxInputAttempts = 3;
  const configuredTimeoutMs = Math.max(
    5000,
    Math.min(Number(timeoutMs) || 30000, 60000)
  );
  const deadline = Date.now() + (
    Array.isArray(submitSelectors) && submitSelectors.length > 0
      ? Math.max(configuredTimeoutMs, 60000)
      : configuredTimeoutMs
  );
  let lastError = null;
  let inputAttempt = 0;

  while (Date.now() < deadline && inputAttempt < maxInputAttempts) {
    const skipMatch = Array.isArray(skipSelectors) && skipSelectors.length > 0
      ? await firstStableVisibleTarget(page, skipSelectors, 400, selectors).catch(() => null)
      : null;
    if (skipMatch) {
      recordN8nLoginTrace(page, "next-state-visible-before-fill", {
        inputAttempt,
        selector: skipMatch.selector,
      });
      return false;
    }
    const match = await firstVisibleTarget(page, selectors).catch((error) => {
      lastError = error;
      return null;
    });
    if (match) {
      try {
        const input = resolveMatchLocator(match);
        if (inputAttempt === 0) {
          await input.fill(value, { timeout: 3000 });
        } else {
          await input.click({ timeout: 3000 });
          await input.fill("", { timeout: 3000 });
          await input.pressSequentially(String(value), { delay: 35, timeout: 10000 });
        }
        inputAttempt += 1;
        await pageWait(page, 100);
        const liveLocator = await firstUsableLocator(match.target, match.selector);
        const liveValue = liveLocator
          ? await liveLocator.inputValue({ timeout: 1000 }).catch(() => "")
          : "";
        if (liveValue === String(value)) {
          recordN8nLoginTrace(page, "input-confirmed", { inputAttempt });
          if (Array.isArray(submitSelectors) && submitSelectors.length > 0) {
            let submitted = false;
            if (inputAttempt > 1 && liveLocator && typeof liveLocator.press === "function") {
              try {
                await liveLocator.press("Enter", { timeout: 3000 });
                submitted = true;
                recordN8nLoginTrace(page, "submitted-with-enter", { inputAttempt });
              } catch (error) {
                lastError = error;
              }
            }
            if (!submitted) {
              for (const selector of submitSelectors) {
                const submit = await firstUsableLocator(match.target, selector);
                if (submit) {
                  await submit.click();
                  submitted = true;
                  recordN8nLoginTrace(page, "submitted-with-button", {
                    inputAttempt,
                    selector,
                  });
                  break;
                }
              }
            }
            if (!submitted) {
              throw new Error("Login input was confirmed but its submit control was not found.");
            }
            const transitionDeadline = Math.min(deadline, Date.now() + 10000);
            for (
              let transitionCheck = 0;
              transitionCheck < 40 && Date.now() < transitionDeadline;
              transitionCheck += 1
            ) {
              const transitionMatch = Array.isArray(skipSelectors) && skipSelectors.length > 0
                ? await firstStableVisibleTarget(page, skipSelectors, 400, selectors).catch(() => null)
                : null;
              if (transitionMatch) {
                recordN8nLoginTrace(page, "next-state-visible", {
                  inputAttempt,
                  selector: transitionMatch.selector,
                });
                return match;
              }
              const remainingInput = await firstUsableLocator(match.target, match.selector);
              if (!remainingInput) {
                recordN8nLoginTrace(page, "submitted-input-disappeared", { inputAttempt });
                if (!Array.isArray(skipSelectors) || skipSelectors.length === 0) {
                  return match;
                }
                const replacementState = await waitForLoginStateAfterInputReplacement(
                  page,
                  selectors,
                  skipSelectors,
                  transitionDeadline,
                  inputAttempt
                );
                if (replacementState.status === "advanced") {
                  return match;
                }
                if (replacementState.status === "absent") {
                  recordN8nLoginTrace(page, "submitted-input-stayed-absent", { inputAttempt });
                  return match;
                }
                lastError = new Error(
                  "Login page returned to the same input after the submitted element was replaced."
                );
                break;
              }
              const remainingValue = await remainingInput
                .inputValue({ timeout: 1000 })
                .catch(() => "");
              if (remainingValue !== String(value)) {
                recordN8nLoginTrace(page, "submitted-input-replaced-or-cleared", { inputAttempt });
                const replacementState = await waitForLoginStateAfterInputReplacement(
                  page,
                  selectors,
                  skipSelectors,
                  transitionDeadline,
                  inputAttempt
                );
                if (replacementState.status === "advanced") {
                  return match;
                }
                if (replacementState.status === "absent") {
                  recordN8nLoginTrace(page, "submitted-input-stayed-absent", { inputAttempt });
                  return match;
                }
                lastError = new Error(
                  "Login page returned a fresh input after replacing or clearing the submitted input."
                );
                break;
              }
              const validationMatch = await firstVisibleTarget(
                page,
                ["#usernameError", "#passwordError", "[role='alert']"]
              );
              const validationError = validationMatch
                ? resolveMatchLocator(validationMatch)
                : null;
              const validationText = validationError
                ? String(await validationError.textContent().catch(() => "")).trim()
                : "";
              if (validationText) {
                recordN8nLoginTrace(page, "login-validation-error", { inputAttempt });
                const validationFailure = new Error("Login page rejected the submitted input.");
                if (!Array.isArray(skipSelectors) || skipSelectors.length === 0) {
                  throw validationFailure;
                }
                lastError = validationFailure;
                break;
              }
              lastError = new Error("Login page stayed on the same input after submission.");
              await pageWait(page, 250);
            }
            if (inputAttempt >= maxInputAttempts) {
              throw lastError || new Error("Login page did not advance after three submissions.");
            }
            await pageWait(page, 250);
            continue;
          }
          return match;
        }
        lastError = new Error("Login input was replaced before its value could be confirmed.");
      } catch (error) {
        lastError = error;
        if (/target page.*closed|browser has been closed|context has been closed/i.test(String(error?.message || ""))) {
          throw error;
        }
      }
    }
    await pageWait(page, 250);
  }

  if (lastError) {
    throw lastError;
  }
  throw new Error("Login input disappeared before it could be filled.");
}

async function waitForLoginStateAfterInputReplacement(
  page,
  selectors,
  skipSelectors,
  transitionDeadline,
  inputAttempt
) {
  for (
    let replacementCheck = 0;
    replacementCheck < 40 && Date.now() < transitionDeadline;
    replacementCheck += 1
  ) {
    const replacementTransitionMatch =
      Array.isArray(skipSelectors) && skipSelectors.length > 0
        ? await firstStableVisibleTarget(page, skipSelectors, 400, selectors).catch(() => null)
        : null;
    if (replacementTransitionMatch) {
      recordN8nLoginTrace(page, "next-state-visible-after-input-replacement", {
        inputAttempt,
        selector: replacementTransitionMatch.selector,
      });
      return { status: "advanced", match: replacementTransitionMatch };
    }

    const replacementInput = replacementCheck >= 4
      ? await firstStableVisibleTarget(page, selectors, 400).catch(() => null)
      : null;
    if (replacementInput) {
      recordN8nLoginTrace(page, "replacement-input-ready-for-retry", {
        inputAttempt,
        selector: replacementInput.selector,
      });
      return { status: "retry", match: replacementInput };
    }
    await pageWait(page, 250);
  }

  return { status: "absent", match: null };
}

async function firstStableVisibleTarget(
  page,
  selectors,
  stableMs = 400,
  absentSelectors = []
) {
  const firstMatch = await firstVisibleTarget(page, selectors).catch(() => null);
  if (!firstMatch) {
    return null;
  }
  await pageWait(page, Math.max(200, Math.min(Number(stableMs) || 400, 1000)));
  const stableMatch = await firstVisibleTarget(page, [firstMatch.selector]).catch(() => null);
  if (!stableMatch) {
    return null;
  }
  if (
    Array.isArray(absentSelectors)
    && absentSelectors.length > 0
    && await firstVisibleTarget(page, absentSelectors).catch(() => null)
  ) {
    return null;
  }
  return stableMatch;
}

function recordN8nLoginTrace(page, event, details = {}) {
  if (!page || !event) {
    return;
  }
  const trace = Array.isArray(page.__tosN8nLoginTrace)
    ? page.__tosN8nLoginTrace
    : [];
  trace.push({
    event: String(event),
    inputAttempt: Number(details.inputAttempt) || 0,
    selector: String(details.selector || ""),
  });
  page.__tosN8nLoginTrace = trace.slice(-30);
}

async function captureN8nLoginDiagnostics(page) {
  if (!page) {
    return { controls: [] };
  }

  const controls = [];
  const targets = listSearchTargets(page);
  for (let targetIndex = 0; targetIndex < targets.length; targetIndex += 1) {
    const locator = targets[targetIndex].locator("input, button, [role='button']");
    const count = await locator.count().catch(() => 0);
    for (let controlIndex = 0; controlIndex < Math.min(count, 50); controlIndex += 1) {
      const control = locator.nth(controlIndex);
      controls.push({
        targetIndex,
        tag: await control.evaluate((node) => node.tagName.toLowerCase()).catch(() => ""),
        id: await control.getAttribute("id").catch(() => ""),
        name: await control.getAttribute("name").catch(() => ""),
        type: await control.getAttribute("type").catch(() => ""),
        role: await control.getAttribute("role").catch(() => ""),
        ariaHidden: await control.getAttribute("aria-hidden").catch(() => ""),
        tabIndex: await control.getAttribute("tabindex").catch(() => ""),
        autoComplete: await control.getAttribute("autocomplete").catch(() => ""),
        visible: await control.isVisible().catch(() => false),
        enabled: await control.isEnabled().catch(() => false),
      });
    }
  }

  return {
    targetCount: targets.length,
    controls,
    trace: Array.isArray(page.__tosN8nLoginTrace)
      ? page.__tosN8nLoginTrace.slice(-30)
      : [],
  };
}

`;

const MICROSOFT_EMAIL_BLOCK = `  if (await firstVisibleTarget(page, microsoftEmailSelectors)) {
    const microsoftEmailFilled = await fillLoginInputWithRetry(
      page,
      microsoftEmailSelectors,
      username,
      30000,
      [
        ...microsoftPasswordSelectors,
        ...adidasPasswordSelectors,
        "#KmsiDescription",
        ...signedInSelectors,
      ],
      ["#idSIButton9", "input[type='submit']"]
    );
    if (microsoftEmailFilled) {
      await page.waitForLoadState("domcontentloaded").catch(() => {});
    }
  }`;

const MICROSOFT_POST_EMAIL_BLOCK = `  for (let transitionAttempt = 0; transitionAttempt < 6; transitionAttempt += 1) {
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await waitForAny(page, [
      ...microsoftEmailSelectors,
      ...microsoftPasswordSelectors,
      ...adidasPasswordSelectors,
      "#passwordError",
      "#usernameError",
      "#KmsiDescription",
      ...microsoftAccountPickerSelectors,
      ...signedInSelectors,
    ], options.navigationTimeoutMs);

    await selectMicrosoftAccountIfPresent(page, username, options);

    if (await firstVisibleTarget(page, microsoftEmailSelectors)) {
      await fillLoginInputWithRetry(
        page,
        microsoftEmailSelectors,
        username,
        30000,
        [
          ...microsoftPasswordSelectors,
          ...adidasPasswordSelectors,
          "#KmsiDescription",
          ...signedInSelectors,
        ],
        ["#idSIButton9", "input[type='submit']"]
      );
      continue;
    }

    if (await firstVisibleTarget(page, microsoftPasswordSelectors)) {
      const microsoftPasswordFilled = await fillLoginInputWithRetry(
        page,
        microsoftPasswordSelectors,
        password,
        30000,
        [
          ...microsoftEmailSelectors,
          "#KmsiDescription",
          ...signedInSelectors,
        ],
        ["#idSIButton9", "input[type='submit']"]
      );
      if (microsoftPasswordFilled) {
        await page.waitForLoadState("domcontentloaded").catch(() => {});
      }
      continue;
    }

    if (await anyVisible(page, [
      ...adidasPasswordSelectors,
      "#passwordError",
      "#usernameError",
      "#KmsiDescription",
      ...signedInSelectors,
    ])) {
      break;
    }

    await pageWait(page, 400);
  }

  await handleStaySignedInPrompt(page, options);`;

const ADIDAS_EMAIL_BLOCK = `    const email = await firstVisibleTarget(page, emailSelectors);
    if (email) {
      const emailFilled = await fillLoginInputWithRetry(
        page,
        emailSelectors,
        username,
        30000,
        passwordSelectors,
        nextButtonSelectors
      );
      if (emailFilled) {
        handled = true;
        await page.waitForLoadState("domcontentloaded").catch(() => {});
        await pageWait(page, 800);
        continue;
      }
    }

`;

const ADIDAS_PASSWORD_BLOCK = `    const passwordInput = await firstVisibleTarget(page, passwordSelectors);
    if (passwordInput) {
      await fillLoginInputWithRetry(
        page,
        passwordSelectors,
        password,
        30000,
        [],
        submitButtonSelectors
      );
      handled = true;
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await pageWait(page, 1000);
      continue;
    }

`;

export function patchLoginInputRetrySource(input) {
  let source = String(input || "");

  const legacyMicrosoftEmailSelectors =
    `const microsoftEmailSelectors = ["input[name='loginfmt']"];`;
  const interactiveMicrosoftEmailSelectors = `const microsoftEmailSelectors = [
    "input[name='loginfmt']:not([aria-hidden='true']):not([tabindex='-1']):not(.moveOffScreen)",
  ];`;
  if (source.includes(legacyMicrosoftEmailSelectors)) {
    source = source.replace(
      legacyMicrosoftEmailSelectors,
      interactiveMicrosoftEmailSelectors
    );
  } else if (
    source.includes("async function fillMicrosoftLogin")
    && !source.includes(interactiveMicrosoftEmailSelectors)
  ) {
    throw new Error("n8n login patch: interactive Microsoft email selector was not found.");
  }
  source = replaceRequired(
    source,
    `const microsoftPasswordSelectors = ["input[name='passwd']"];`,
    `const microsoftPasswordSelectors = [
    "input[name='passwd']:not([aria-hidden='true']):not([tabindex='-1']):not(.moveOffScreen)",
  ];`,
    "interactive Microsoft password selector"
  );
  source = replacePatternRequired(
    source,
    /  const adidasPasswordSelectors = \[\r?\n    "input\[type='password'\]",\r?\n    "input\[name='password'\]",\r?\n    "input\[id\*='password'\]",\r?\n  \];/,
    `  const adidasPasswordSelectors = [
    "input[type='password']:not([aria-hidden='true']):not([tabindex='-1']):not(.moveOffScreen)",
    "input[name='password']:not([aria-hidden='true']):not([tabindex='-1']):not(.moveOffScreen)",
    "input[id*='password']:not([aria-hidden='true']):not([tabindex='-1']):not(.moveOffScreen)",
  ];`,
    "interactive enterprise password selectors"
  );
  if (!/\.\.\.microsoftPasswordSelectors,\r?\n\s+\.\.\.adidasPasswordSelectors,/.test(source)) {
    source = replacePatternRequired(
      source,
      /    "input\[name='passwd'\]",\r?\n    \.\.\.adidasPasswordSelectors,/,
      `    ...microsoftPasswordSelectors,
    ...adidasPasswordSelectors,`,
      "Microsoft password wait selector"
    );
  }
  source = replaceAnyPatternRequired(
    source,
    [
      /  await waitForAny\(page, \[\r?\n    \.\.\.microsoftPasswordSelectors,\r?\n    \.\.\.adidasPasswordSelectors,\r?\n    "#passwordError",\r?\n    "#usernameError",\r?\n    "#idRichContext_DisplaySign",\r?\n    "#KmsiDescription",\r?\n    "#idBtn_Back",\r?\n    \.\.\.signedInSelectors,\r?\n  \], options\.navigationTimeoutMs\);\r?\n\r?\n  await handleStaySignedInPrompt\(page, options\);/,
      /  await waitForAny\(page, \[\r?\n    \.\.\.microsoftPasswordSelectors,\r?\n    \.\.\.adidasPasswordSelectors,\r?\n    "#passwordError",\r?\n    "#usernameError",\r?\n    "#KmsiDescription",\r?\n    \.\.\.microsoftAccountPickerSelectors,\r?\n    \.\.\.signedInSelectors,\r?\n  \], options\.navigationTimeoutMs\);\r?\n\r?\n  await selectMicrosoftAccountIfPresent\(page, username, options\);\r?\n  await handleStaySignedInPrompt\(page, options\);/,
      /  for \(let transitionAttempt = 0; transitionAttempt < 4; transitionAttempt \+= 1\) \{[\s\S]*?\r?\n  await handleStaySignedInPrompt\(page, options\);/,
    ],
    MICROSOFT_POST_EMAIL_BLOCK,
    "Microsoft post-email state wait"
  );

  const helperMarker = "async function fillLoginInputWithRetry(";
  if (!source.includes(helperMarker)) {
    const insertionMarker = "async function fillAdidasLoginIfPresent(";
    const insertionAt = source.indexOf(insertionMarker);
    if (insertionAt < 0) {
      throw new Error("n8n login patch: login helper insertion point was not found.");
    }
    source = source.slice(0, insertionAt) + HELPER + source.slice(insertionAt);
  } else if (
    !source.includes("skipSelectors = []")
    || !source.includes("Login input was replaced before its value could be confirmed.")
    || !source.includes("submitSelectors = []")
    || !source.includes("maxInputAttempts = 3")
    || !source.includes("Math.max(configuredTimeoutMs, 60000)")
    || !source.includes("transitionDeadline = Math.min(deadline, Date.now() + 10000)")
    || !source.includes("transitionCheck < 40 && Date.now() < transitionDeadline")
    || !source.includes("if (!Array.isArray(skipSelectors) || skipSelectors.length === 0)")
    || !source.includes("waitForLoginStateAfterInputReplacement(")
    || !source.includes("replacementCheck < 40 && Date.now() < transitionDeadline")
    || !source.includes("replacementCheck >= 4")
    || !source.includes('recordN8nLoginTrace(page, "replacement-input-ready-for-retry"')
    || !source.includes('recordN8nLoginTrace(page, "submitted-with-enter"')
    || !source.includes('recordN8nLoginTrace(page, "next-state-visible-before-fill"')
    || !source.includes("absentSelectors = []")
    || !source.includes("pressSequentially(String(value)")
    || !source.includes("captureN8nLoginDiagnostics(page)")
  ) {
    source = source.replace(
      /async function fillLoginInputWithRetry[\s\S]*?(?=async function fillAdidasLoginIfPresent)/,
      HELPER
    );
  }

  source = replacePatternRequired(
    source,
    /  if \(await (?:isVisible\(page, "input\[name='loginfmt'\]"\)|firstVisibleTarget\(page, microsoftEmailSelectors\))\) \{[\s\S]*?\n  \}(?=\r?\n\r?\n  await page\.waitForLoadState)/,
    MICROSOFT_EMAIL_BLOCK,
    "Microsoft email branch"
  );
  source = replaceRequired(
    source,
    'if (!(await isVisible(page, "input[name=\'passwd\']")))',
    "if (!(await firstVisibleTarget(page, microsoftPasswordSelectors)))",
    "Microsoft password visibility"
  );
  source = replacePatternRequired(
    source,
    /    (?:await page\.fill\("input\[name='passwd'\]", password\);|await fillLoginInputWithRetry\(page, microsoftPasswordSelectors, password, 30000\);)\r?\n    await clickFirstVisible\(page, \["#idSIButton9", "input\[type='submit'\]"\]\);/,
    [
      "    await fillLoginInputWithRetry(",
      "      page,",
      "      microsoftPasswordSelectors,",
      "      password,",
      "      30000,",
      "      [],",
      "      [\"#idSIButton9\", \"input[type='submit']\"]",
      "    );",
    ].join("\n"),
    "Microsoft password branch"
  );
  source = replaceRequired(
    source,
    'const stillOnPasswordPage = await isVisible(page, "input[name=\'passwd\']");',
    "const stillOnPasswordPage = Boolean(await firstVisibleTarget(page, microsoftPasswordSelectors));",
    "Microsoft password readback visibility"
  );
  source = replacePatternRequired(
    source,
    /    const email = await firstVisibleTarget\(page, emailSelectors\);\r?\n    if \(email\) \{[\s\S]*?\n    \}\r?\n\r?\n(?=    const passwordInput = await firstVisibleTarget\(page, passwordSelectors\);)/,
    ADIDAS_EMAIL_BLOCK,
    "enterprise email branch"
  );
  const legacyMicrosoftGuard = `    if (await anyVisible(page, ["input[name='loginfmt']", "input[name='passwd']"])) {
      break;
    }

`;
  const microsoftGuard = `    if (await anyVisible(page, [
      "input[name='loginfmt']:not([aria-hidden='true']):not([tabindex='-1']):not(.moveOffScreen)",
      "input[name='passwd']:not([aria-hidden='true']):not([tabindex='-1']):not(.moveOffScreen)",
    ])) {
      break;
    }

`;
  if (source.includes(legacyMicrosoftGuard)) {
    source = source.replace(legacyMicrosoftGuard, microsoftGuard);
  }
  if (!source.includes(microsoftGuard)) {
    const emailMarker = "    const email = await firstVisibleTarget(page, emailSelectors);";
    if (!source.includes(emailMarker)) {
      throw new Error("n8n login patch: enterprise Microsoft guard insertion point was not found.");
    }
    source = source.replace(emailMarker, microsoftGuard + emailMarker);
  }
  source = replacePatternRequired(
    source,
    /    const passwordInput = await firstVisibleTarget\(page, passwordSelectors\);\r?\n    if \(passwordInput\) \{[\s\S]*?\n    \}\r?\n\r?\n(?=    break;)/,
    ADIDAS_PASSWORD_BLOCK,
    "enterprise password branch"
  );
  source = replaceRequired(
    source,
    'if (await isVisible(page, "input[name=\'passwd\']")) {',
    "if (await firstVisibleTarget(page, [\"input[name='passwd']\"])) {",
    "transient password visibility"
  );
  source = replaceAnyPatternRequired(
    source,
    [
      /const loginfmtVisible = await isVisible\(page, "input\[name='loginfmt'\]"\);/,
      /const loginfmtVisible = Boolean\(await firstVisibleTarget\(page, \["input\[name='loginfmt'\]"\]\)\);/,
    ],
    "const loginfmtVisible = Boolean(await firstVisibleTarget(page, [\"input[name='loginfmt']:not([aria-hidden='true']):not([tabindex='-1']):not(.moveOffScreen)\"]));",
    "transient email visibility"
  );
  if (!source.includes("n8nLoginDiagnostics: await captureN8nLoginDiagnostics(page)")) {
    source = replaceRequired(
      source,
      "    mfaVisible: (await isVisible(page, \"input[name='otc']\")) || (await isVisible(page, \"#idTxtBx_SAOTCC_OTC\")),",
      "    mfaVisible: (await isVisible(page, \"input[name='otc']\")) || (await isVisible(page, \"#idTxtBx_SAOTCC_OTC\")),\n    n8nLoginDiagnostics: await captureN8nLoginDiagnostics(page),",
      "sanitized login diagnostics capture"
    );
  }
  if (!source.includes("loginDiagnostics: finalState.n8nLoginDiagnostics")) {
    const beforeDiagnosticsResult = source;
    source = source.replace(
      /^([ \t]+)visibleError: finalState\.visibleError,\r?\n\1rowsPreview: rows\.slice\(0, 3\),/gm,
      "$1visibleError: finalState.visibleError,\n"
        + "$1loginDiagnostics: finalState.n8nLoginDiagnostics,\n"
        + "$1rowsPreview: rows.slice(0, 3),"
    );
    if (source === beforeDiagnosticsResult) {
      throw new Error("n8n login patch: sanitized login diagnostics result was not found.");
    }
  }

  return source;
}

function replaceRequired(source, before, after, label) {
  if (source.includes(before)) {
    return source.replace(before, after);
  }
  if (source.includes(after)) {
    return source;
  }
  throw new Error(`n8n login patch: ${label} was not found.`);
}

function replacePatternRequired(source, pattern, after, label) {
  if (source.includes(after)) {
    return source;
  }
  if (pattern.test(source)) {
    return source.replace(pattern, after);
  }
  throw new Error(`n8n login patch: ${label} was not found.`);
}

function replaceAnyPatternRequired(source, patterns, after, label) {
  if (source.includes(after)) {
    return source;
  }
  for (const pattern of patterns) {
    if (pattern.test(source)) {
      return source.replace(pattern, after);
    }
  }
  throw new Error(`n8n login patch: ${label} was not found.`);
}

async function main() {
  const target = process.argv[2] || DEFAULT_TARGET;
  const before = await readFile(target, "utf8");
  const after = patchLoginInputRetrySource(before);
  if (after !== before) {
    await writeFile(target, after, "utf8");
  }
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryPath && entryPath === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}
