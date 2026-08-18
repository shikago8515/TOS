import assert from "node:assert/strict";
import test from "node:test";

import { patchLoginInputRetrySource } from "./patch-n8n-login-input-retry.mjs";

const SOURCE = `
async function demo(page, username, password, microsoftEmailSelectors) {
  const microsoftPasswordSelectors = ["input[name='passwd']"];
  const adidasPasswordSelectors = [
    "input[type='password']",
    "input[name='password']",
    "input[id*='password']",
  ];
  if (await isVisible(page, "input[name='loginfmt']")) {
    await page.fill("input[name='loginfmt']", username);
    await clickFirstVisible(page, ["#idSIButton9", "input[type='submit']"]);
    await retryTransientAccountLookup(page);
  }

  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await waitForAny(page, [
    "input[name='passwd']",
    ...adidasPasswordSelectors,
    "#passwordError",
    "#usernameError",
    "#idRichContext_DisplaySign",
    "#KmsiDescription",
    "#idBtn_Back",
    ...signedInSelectors,
  ], options.navigationTimeoutMs);

  await handleStaySignedInPrompt(page, options);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!(await isVisible(page, "input[name='passwd']"))) {
      break;
    }
    await page.fill("input[name='passwd']", password);
    await clickFirstVisible(page, ["#idSIButton9", "input[type='submit']"]);
    const stillOnPasswordPage = await isVisible(page, "input[name='passwd']");
    if (!stillOnPasswordPage) {
      break;
    }
  }
}

async function fillAdidasLoginIfPresent(page, username, password, options, selectors) {
  const emailSelectors = selectors.emailSelectors;
  const passwordSelectors = selectors.passwordSelectors;
  const signedInSelectors = selectors.signedInSelectors || [];
  const nextButtonSelectors = ["button[type='submit']"];
  const submitButtonSelectors = ["button[type='submit']"];
  let handled = false;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await anyVisible(page, signedInSelectors)) {
      return handled;
    }

    const email = await firstVisibleTarget(page, emailSelectors);
    if (email) {
      await resolveMatchLocator(email).fill(username);
      await clickFirstVisible(page, nextButtonSelectors).catch(async () => {
        await page.keyboard.press("Enter").catch(() => {});
      });
      handled = true;
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await pageWait(page, 800);
      continue;
    }

    const passwordInput = await firstVisibleTarget(page, passwordSelectors);
    if (passwordInput) {
      await resolveMatchLocator(passwordInput).fill(password);
      await clickFirstVisible(page, submitButtonSelectors).catch(async () => {
        await page.keyboard.press("Enter").catch(() => {});
      });
      handled = true;
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await pageWait(page, 1000);
      continue;
    }

    break;
  }

  return handled;
}

async function retryTransientAccountLookup(page) {
  if (await isVisible(page, "input[name='passwd']")) {
    return;
  }
  const loginfmtVisible = await isVisible(page, "input[name='loginfmt']");
  return loginfmtVisible;
}

async function capturePageState(page) {
  return {
    mfaVisible: (await isVisible(page, "input[name='otc']")) || (await isVisible(page, "#idTxtBx_SAOTCC_OTC")),
  };
}

function buildResult(finalState, rows) {
  return {
      visibleError: finalState.visibleError,
      rowsPreview: rows.slice(0, 3),
  };
}
`;

test("n8n login patch retries inputs that Microsoft replaces during rendering", () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  assert.match(patched, /skipSelectors = \[\]/);
  assert.match(
    patched,
    /input\[name='loginfmt'\]:not\(\[aria-hidden='true'\]\):not\(\[tabindex='-1'\]\):not\(\.moveOffScreen\)/
  );
  assert.match(
    patched,
    /input\[name='passwd'\]:not\(\[aria-hidden='true'\]\):not\(\[tabindex='-1'\]\):not\(\.moveOffScreen\)/
  );
  assert.match(
    patched,
    /input\[type='password'\]:not\(\[aria-hidden='true'\]\):not\(\[tabindex='-1'\]\):not\(\.moveOffScreen\)/
  );
  assert.match(
    patched,
    /for \(let transitionAttempt = 0; transitionAttempt < 6; transitionAttempt \+= 1\)/
  );
  assert.match(
    patched,
    /await waitForAny\(page, \[\s+\.\.\.microsoftEmailSelectors,\s+\.\.\.microsoftPasswordSelectors/
  );
  assert.match(
    patched,
    /"#KmsiDescription",\s+\.\.\.microsoftAccountPickerSelectors,\s+\.\.\.signedInSelectors/
  );
  assert.doesNotMatch(
    patched,
    /"#usernameError",\s+"#idRichContext_DisplaySign",\s+"#KmsiDescription"/
  );
  assert.match(
    patched,
    /selectMicrosoftAccountIfPresent\(page, username, options\);\s+if \(await firstVisibleTarget\(page, microsoftEmailSelectors\)\)/
  );
  assert.match(
    patched,
    /microsoftEmailSelectors,\s+username,\s+30000,\s+\[\s+\.\.\.microsoftPasswordSelectors,\s+\.\.\.adidasPasswordSelectors,\s+"#KmsiDescription"/
  );
  assert.match(
    patched,
    /microsoftPasswordSelectors,\s+password,\s+30000,\s+\[\],\s+\["#idSIButton9"/
  );
  assert.match(
    patched,
    /if \(await firstVisibleTarget\(page, microsoftPasswordSelectors\)\) \{\s+const microsoftPasswordFilled = await fillLoginInputWithRetry\(\s+page,\s+microsoftPasswordSelectors,\s+password,\s+30000,\s+\[\s+\.\.\.microsoftEmailSelectors,\s+"#KmsiDescription"/
  );
  assert.match(
    patched,
    /if \(microsoftPasswordFilled\) \{\s+await page\.waitForLoadState\("domcontentloaded"\)\.catch\(\(\) => \{\}\);\s+\}\s+continue;/
  );
  assert.match(
    patched,
    /emailSelectors,\s+username,\s+30000,\s+passwordSelectors/
  );
  assert.match(
    patched,
    /passwordSelectors,\s+password,\s+30000,\s+\[\],\s+submitButtonSelectors/
  );
  assert.doesNotMatch(patched, /resolveMatchLocator\(email\)\.fill/);
  assert.match(patched, /if \(emailFilled\) \{/);
  assert.match(
    patched,
    /anyVisible\(page, \[\s+"input\[name='loginfmt'\]:not[\s\S]*?"input\[name='passwd'\]:not/
  );
  assert.match(patched, /inputValue\(\{ timeout: 1000 \}\)/);
  assert.match(patched, /firstUsableLocator\(match\.target, match\.selector\)/);
  assert.match(patched, /pressSequentially\(String\(value\)/);
  assert.match(patched, /maxInputAttempts = 3/);
  assert.match(patched, /Math\.max\(configuredTimeoutMs, 60000\)/);
  assert.match(patched, /transitionDeadline = Math\.min\(deadline, Date\.now\(\) \+ 10000\)/);
  assert.match(patched, /transitionCheck < 40 && Date\.now\(\) < transitionDeadline/);
  assert.match(patched, /replacementCheck < 40 && Date\.now\(\) < transitionDeadline/);
  assert.match(patched, /replacementCheck >= 4/);
  assert.match(patched, /waitForLoginStateAfterInputReplacement/);
  assert.match(patched, /replacement-input-ready-for-retry/);
  assert.match(patched, /inputAttempt > 1 && liveLocator/);
  assert.match(patched, /recordN8nLoginTrace\(page, "submitted-with-enter"/);
  assert.match(patched, /trace: Array\.isArray\(page\.__tosN8nLoginTrace\)/);
  assert.match(patched, /absentSelectors = \[\]/);
  assert.match(patched, /firstVisibleTarget\(page, absentSelectors\)/);
  assert.doesNotMatch(
    patched,
    /if \(microsoftEmailFilled\) \{\s+await retryTransientAccountLookup\(page\)/
  );
  assert.match(patched, /firstVisibleTarget\(page, microsoftEmailSelectors\)/);
  assert.match(patched, /firstVisibleTarget\(page, microsoftPasswordSelectors\)/);
  assert.doesNotMatch(
    patched,
    /isVisible\(page, "input\[name='(?:loginfmt|passwd)'\]"\)/
  );
  assert.match(patched, /async function captureN8nLoginDiagnostics\(page\)/);
  assert.match(patched, /n8nLoginDiagnostics: await captureN8nLoginDiagnostics\(page\)/);
  assert.match(patched, /loginDiagnostics: finalState\.n8nLoginDiagnostics/);
  assert.doesNotMatch(patched, /inputValue\(\).*loginDiagnostics/);
});

test("n8n login patch is idempotent", () => {
  const once = patchLoginInputRetrySource(SOURCE);
  assert.equal(patchLoginInputRetrySource(once), once);
});

test("n8n login patch preserves diagnostics when the deployed source uses CRLF", () => {
  const crlfSource = SOURCE.replace(/\n/g, "\r\n");
  const patched = patchLoginInputRetrySource(crlfSource);
  assert.match(patched, /loginDiagnostics: finalState\.n8nLoginDiagnostics/);
  assert.equal(patchLoginInputRetrySource(patched), patched);
});

test("n8n login patch upgrades the deployed transition loop that accepted transient disappearance", () => {
  const current = patchLoginInputRetrySource(SOURCE);
  const previousImageSource = current
    .replace(
      "const transitionDeadline = Math.min(deadline, Date.now() + 10000);",
      "const transitionDeadline = Date.now() + 5000;"
    )
    .replace(
      "transitionCheck < 40 && Date.now() < transitionDeadline",
      "transitionCheck < 20 && Date.now() < transitionDeadline"
    )
    .replace(
      "replacementCheck >= 4",
      "replacementCheck >= 0"
    )
    .replace(
      /(\s+)30000,\s+\[\s+\.\.\.microsoftPasswordSelectors,\s+\.\.\.adidasPasswordSelectors,\s+\.\.\.microsoftAccountPickerSelectors,\s+"#KmsiDescription",\s+\.\.\.signedInSelectors,\s+\],/g,
      "$130000,\n$1microsoftPasswordSelectors,"
    );

  assert.doesNotMatch(previousImageSource, /Date\.now\(\) \+ 10000/);
  const upgraded = patchLoginInputRetrySource(previousImageSource);
  assert.match(
    upgraded,
    /transitionDeadline = Math\.min\(deadline, Date\.now\(\) \+ 10000\)/
  );
  assert.match(upgraded, /replacementCheck >= 4/);
  assert.match(
    upgraded,
    /microsoftEmailSelectors,\s+username,\s+30000,\s+\[\s+\.\.\.microsoftPasswordSelectors,\s+\.\.\.adidasPasswordSelectors/
  );
  assert.equal(patchLoginInputRetrySource(upgraded), upgraded);
});

test("n8n login patch upgrades the previously deployed single-transition image", () => {
  const current = patchLoginInputRetrySource(SOURCE);
  const previousPostEmailBlock = `  await waitForAny(page, [
    ...microsoftPasswordSelectors,
    ...adidasPasswordSelectors,
    "#passwordError",
    "#usernameError",
    "#KmsiDescription",
    ...microsoftAccountPickerSelectors,
    ...signedInSelectors,
  ], options.navigationTimeoutMs);

  await selectMicrosoftAccountIfPresent(page, username, options);
  await handleStaySignedInPrompt(page, options);`;
  const previousImageSource = current.replace(
    /  for \(let transitionAttempt = 0; transitionAttempt < 4; transitionAttempt \+= 1\) \{[\s\S]*?  await handleStaySignedInPrompt\(page, options\);/,
    previousPostEmailBlock
  );

  assert.doesNotMatch(previousImageSource, /transitionAttempt < 4/);
  const upgraded = patchLoginInputRetrySource(previousImageSource);
  assert.match(upgraded, /transitionAttempt < 6/);
  assert.match(
    upgraded,
    /selectMicrosoftAccountIfPresent\(page, username, options\);\s+if \(await firstVisibleTarget\(page, microsoftEmailSelectors\)\)/
  );
  assert.equal(patchLoginInputRetrySource(upgraded), upgraded);
});

test("n8n login patch falls through to password when the email input becomes stale", async () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  const emailSelectors = ["input[type='email']"];
  const passwordSelectors = ["input[type='password']"];
  const fills = [];
  let passwordAvailable = true;
  let loginComplete = false;
  let targetReads = 0;
  const passwordTarget = { kind: "password-target" };

  const factory = new Function(
    "anyVisible",
    "firstVisibleTarget",
    "resolveMatchLocator",
    "firstUsableLocator",
    "clickFirstVisible",
    "pageWait",
    "isVisible",
    "retryTransientAccountLookup",
    `${patched}; return fillAdidasLoginIfPresent;`
  );
  const fillAdidasLoginIfPresent = factory(
    async (_page, selectors) => selectors === passwordSelectors,
    async (_page, selectors) => {
      targetReads += 1;
      assert.ok(targetReads < 20, "login retry should not spin after the password page appears");
      if (selectors === emailSelectors && !passwordAvailable && !loginComplete) {
        return { kind: "email", target: { kind: "email-target" }, selector: "input[type='email']" };
      }
      if (
        (
          selectors === passwordSelectors
          || selectors?.[0] === "input[type='password']"
        )
        && passwordAvailable
      ) {
        return {
          kind: "password",
          target: passwordTarget,
          selector: "input[type='password']",
        };
      }
      return null;
    },
    (match) => ({
      async fill(value) {
        fills.push({ kind: match.kind, value });
      },
      async click() {},
      async pressSequentially() {},
    }),
    async (target, selector) => {
      if (target === passwordTarget && selector === "input[type='password']") {
        if (!passwordAvailable) return null;
        return {
          async inputValue() {
            passwordAvailable = false;
            return "secret";
          },
        };
      }
      return {
        click: async () => {
          loginComplete = true;
        },
      };
    },
    async () => {},
    async () => {},
    async () => false,
    async () => {}
  );
  const page = {
    keyboard: { press: async () => {} },
    waitForLoadState: async () => {},
  };

  const handled = await fillAdidasLoginIfPresent(
    page,
    "user@example.com",
    "secret",
    {},
    { emailSelectors, passwordSelectors, signedInSelectors: [] }
  );

  assert.equal(handled, true);
  assert.deepEqual(fills, [{ kind: "password", value: "secret" }]);
});

test("n8n login patch falls back to Enter when Microsoft ignores the first button submission", async () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  const inputSelectors = ["input[type='email']"];
  const nextSelectors = ["input[type='password']"];
  const target = { kind: "login-target" };
  let advanced = false;
  let fillCount = 0;
  let transientPasswordReads = 0;

  const locator = {
    async fill() {
      fillCount += 1;
    },
    async click() {},
    async pressSequentially() {},
    async press(key) {
      if (key === "Enter") {
        advanced = true;
      }
    },
    async inputValue() {
      return "user@example.com";
    },
  };
  const factory = new Function(
    "anyVisible",
    "firstVisibleTarget",
    "resolveMatchLocator",
    "firstUsableLocator",
    "pageWait",
    `${patched}; return fillLoginInputWithRetry;`
  );
  const fillLoginInputWithRetry = factory(
    async (_page, selectors) => selectors === nextSelectors && advanced,
    async (_page, selectors) => {
      if (selectors === inputSelectors && !advanced) {
        return { target, selector: "input[type='email']" };
      }
      if (
        (
          selectors === nextSelectors
          || selectors?.[0] === "input[type='password']"
        )
        && advanced
      ) {
        return { target, selector: "input[type='password']" };
      }
      if (
        (
          selectors === nextSelectors
          || selectors?.[0] === "input[type='password']"
        )
        && transientPasswordReads > 0
      ) {
        transientPasswordReads -= 1;
        return { target, selector: "input[type='password']" };
      }
      return null;
    },
    () => locator,
    async (_target, selector) => (
      selector === "input[type='email']"
        ? locator
        : {
            click: async () => {
              transientPasswordReads = 1;
            },
          }
    ),
    async () => {}
  );
  const page = {};

  await fillLoginInputWithRetry(
    page,
    inputSelectors,
    "user@example.com",
    30000,
    nextSelectors,
    ["#idSIButton9"]
  );

  assert.equal(advanced, true);
  assert.equal(fillCount, 2);
  assert.deepEqual(
    page.__tosN8nLoginTrace.map((item) => item.event),
    [
      "input-confirmed",
      "submitted-with-button",
      "input-confirmed",
      "submitted-with-enter",
      "next-state-visible",
    ]
  );
});

test("n8n login patch waits for a delayed next state after Microsoft clears the password", async () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  const inputSelectors = ["input[type='password']"];
  const nextSelectors = ["#signed-in"];
  const target = { kind: "login-target" };
  let submitted = false;
  let nextStateReads = 0;
  let currentValue = "";
  let fillCount = 0;

  const locator = {
    async fill(value) {
      currentValue = String(value);
      fillCount += value ? 1 : 0;
    },
    async click() {},
    async pressSequentially(value) {
      currentValue = String(value);
    },
    async press() {},
    async inputValue() {
      return currentValue;
    },
  };
  const factory = new Function(
    "anyVisible",
    "firstVisibleTarget",
    "resolveMatchLocator",
    "firstUsableLocator",
    "pageWait",
    `${patched}; return fillLoginInputWithRetry;`
  );
  const fillLoginInputWithRetry = factory(
    async () => false,
    async (_page, selectors) => {
      if (
        submitted
        && (selectors === nextSelectors || selectors?.[0] === "#signed-in")
      ) {
        nextStateReads += 1;
        if (nextStateReads >= 3) {
          return { target, selector: "#signed-in" };
        }
      }
      if (
        !submitted || nextStateReads < 3
          ? selectors === inputSelectors || selectors?.[0] === "input[type='password']"
          : false
      ) {
        return { target, selector: "input[type='password']" };
      }
      return null;
    },
    () => locator,
    async (_target, selector) => (
      selector === "input[type='password']"
        ? locator
        : {
            click: async () => {
              submitted = true;
              currentValue = "";
            },
          }
    ),
    async () => {}
  );
  const page = {};

  await fillLoginInputWithRetry(
    page,
    inputSelectors,
    "secret",
    30000,
    nextSelectors,
    ["#idSIButton9"]
  );

  assert.equal(fillCount, 1);
  assert.ok(
    page.__tosN8nLoginTrace.some(
      (item) => item.event === "submitted-input-replaced-or-cleared"
    )
  );
  assert.ok(
    page.__tosN8nLoginTrace.some(
      (item) => item.event === "next-state-visible-after-input-replacement"
    )
  );
  assert.equal(
    page.__tosN8nLoginTrace.some(
      (item) => item.event === "replacement-input-ready-for-retry"
    ),
    false
  );
});

test("n8n login patch relocates a replaced password input and retries successfully", async () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  const inputSelectors = ["input[type='password']"];
  const nextSelectors = ["#signed-in"];
  const target = { kind: "login-target" };
  let advanced = false;
  let currentValue = "";
  let fillCount = 0;

  const locator = {
    async fill(value) {
      currentValue = String(value);
      fillCount += value ? 1 : 0;
    },
    async click() {},
    async pressSequentially(value) {
      currentValue = String(value);
    },
    async press(key) {
      if (key === "Enter") {
        advanced = true;
      }
    },
    async inputValue() {
      return currentValue;
    },
  };
  const factory = new Function(
    "anyVisible",
    "firstVisibleTarget",
    "resolveMatchLocator",
    "firstUsableLocator",
    "pageWait",
    `${patched}; return fillLoginInputWithRetry;`
  );
  const fillLoginInputWithRetry = factory(
    async () => false,
    async (_page, selectors) => {
      if (
        advanced
        && (selectors === nextSelectors || selectors?.[0] === "#signed-in")
      ) {
        return { target, selector: "#signed-in" };
      }
      if (
        !advanced
        && (selectors === inputSelectors || selectors?.[0] === "input[type='password']")
      ) {
        return { target, selector: "input[type='password']" };
      }
      return null;
    },
    () => locator,
    async (_target, selector) => (
      selector === "input[type='password']"
        ? locator
        : {
            click: async () => {
              currentValue = "";
            },
          }
    ),
    async () => {}
  );
  const page = {};

  await fillLoginInputWithRetry(
    page,
    inputSelectors,
    "secret",
    30000,
    nextSelectors,
    ["#idSIButton9"]
  );

  assert.equal(fillCount, 1);
  assert.equal(advanced, true);
  assert.deepEqual(
    page.__tosN8nLoginTrace.map((item) => item.event),
    [
      "input-confirmed",
      "submitted-with-button",
      "submitted-input-replaced-or-cleared",
      "replacement-input-ready-for-retry",
      "input-confirmed",
      "submitted-with-enter",
      "next-state-visible",
    ]
  );
});

test("n8n login patch stops after three replaced password submissions", async () => {
  const patched = patchLoginInputRetrySource(SOURCE);
  const inputSelectors = ["input[type='password']"];
  const nextSelectors = ["#signed-in"];
  const target = { kind: "login-target" };
  let currentValue = "";
  let submitCount = 0;

  const locator = {
    async fill(value) {
      currentValue = String(value);
    },
    async click() {},
    async pressSequentially(value) {
      currentValue = String(value);
    },
    async press(key) {
      if (key === "Enter") {
        submitCount += 1;
        currentValue = "";
      }
    },
    async inputValue() {
      return currentValue;
    },
  };
  const factory = new Function(
    "anyVisible",
    "firstVisibleTarget",
    "resolveMatchLocator",
    "firstUsableLocator",
    "pageWait",
    `${patched}; return fillLoginInputWithRetry;`
  );
  const fillLoginInputWithRetry = factory(
    async () => false,
    async (_page, selectors) => (
      selectors === inputSelectors || selectors?.[0] === "input[type='password']"
        ? { target, selector: "input[type='password']" }
        : null
    ),
    () => locator,
    async (_target, selector) => (
      selector === "input[type='password']"
        ? locator
        : {
            click: async () => {
              submitCount += 1;
              currentValue = "";
            },
          }
    ),
    async () => {}
  );
  const page = {};

  await assert.rejects(
    fillLoginInputWithRetry(
      page,
      inputSelectors,
      "secret",
      30000,
      nextSelectors,
      ["#idSIButton9"]
    ),
    /fresh input after replacing or clearing/
  );
  assert.equal(submitCount, 3);
  assert.equal(
    page.__tosN8nLoginTrace.filter(
      (item) => item.event === "replacement-input-ready-for-retry"
    ).length,
    3
  );
});

test("n8n login patch upgrades the previous deployed retry helper", () => {
  const current = patchLoginInputRetrySource(SOURCE);
  const legacy = current
    .replace(",\n  skipSelectors = []", "")
    .replace(
      /    if \(\n      Array\.isArray\(skipSelectors\)[\s\S]*?      return false;\n    \}\n/,
      ""
    )
    .replace("        return true;", "        return;")
    .replace(
      /    const email = await firstVisibleTarget\(page, emailSelectors\);[\s\S]*?(?=    const passwordInput = await firstVisibleTarget\(page, passwordSelectors\);)/,
      [
        "    const email = await firstVisibleTarget(page, emailSelectors);",
        "    if (email) {",
        "      await fillLoginInputWithRetry(page, emailSelectors, username, 30000);",
        "      await clickFirstVisible(page, nextButtonSelectors);",
        "      handled = true;",
        "      continue;",
        "    }",
        "",
        "",
      ].join("\n")
    );

  const upgraded = patchLoginInputRetrySource(legacy);
  assert.match(upgraded, /skipSelectors = \[\]/);
  assert.match(upgraded, /if \(emailFilled\) \{/);
  assert.match(upgraded, /submitButtonSelectors\s+\);/);
  assert.equal(patchLoginInputRetrySource(upgraded), upgraded);
});

test("n8n login patch upgrades the password-transition image with live readback", () => {
  const current = patchLoginInputRetrySource(SOURCE);
  const previousImageSource = current.replace(
    /        await pageWait\(page, 100\);[\s\S]*?        lastError = new Error\("Login input was replaced before its value could be confirmed\."\);/,
    "        return true;"
  );

  assert.doesNotMatch(previousImageSource, /inputValue\(\{ timeout: 1000 \}\)/);
  const upgraded = patchLoginInputRetrySource(previousImageSource);
  assert.match(upgraded, /inputValue\(\{ timeout: 1000 \}\)/);
  assert.match(
    upgraded,
    /anyVisible\(page, \[\s+"input\[name='loginfmt'\]:not[\s\S]*?"input\[name='passwd'\]:not/
  );
  assert.match(upgraded, /submitSelectors = \[\]/);
  assert.equal(patchLoginInputRetrySource(upgraded), upgraded);
});

test("n8n login patch replaces the previously deployed helper with the state machine", () => {
  const current = patchLoginInputRetrySource(SOURCE);
  const previousImageSource = current.replace(
    "const transitionDeadline = Math.min(deadline, Date.now() + 10000);",
    "const legacyTransitionDeadline = Date.now() + 5000;"
  );

  assert.doesNotMatch(previousImageSource, /const transitionDeadline = Math\.min/);
  const upgraded = patchLoginInputRetrySource(previousImageSource);
  assert.match(upgraded, /const transitionDeadline = Math\.min\(deadline, Date\.now\(\) \+ 10000\)/);
  assert.doesNotMatch(upgraded, /legacyTransitionDeadline/);
  assert.match(upgraded, /pressSequentially\(String\(value\)/);
  assert.equal(patchLoginInputRetrySource(upgraded), upgraded);
});
