const USERNAME_SELECTORS = [
  'input[placeholder="Username"]',
  'input[placeholder*="User ID" i]',
  'input[name="username" i]',
  'input[name="userid" i]',
  'input[name*="user" i]',
  'input[type="email"]',
];

const PASSWORD_SELECTORS = [
  'input[placeholder="Password"]',
  'input[name="password" i]',
  'input[name*="pass" i]',
  'input[type="password"]',
];

const LOGIN_ACTION_SELECTORS = [
  'button:has-text("Log In")',
  'button:has-text("Login")',
  'button:has-text("Sign In")',
  '[role="button"]:has-text("Log In")',
  '[role="button"]:has-text("Login")',
  '[role="button"]:has-text("Sign In")',
  'input[type="submit"][value*="Log In" i]',
  'input[type="submit"][value*="Login" i]',
  'input[type="submit"][value*="Sign In" i]',
  'input[type="button"][value*="Log In" i]',
  'input[type="button"][value*="Login" i]',
  'input[type="button"][value*="Sign In" i]',
];

export function classifyInforNexusPageState(snapshot = {}) {
  const url = String(snapshot.url || "");
  const bodyText = String(snapshot.bodyText || "");
  const html = String(snapshot.html || "");
  const hasUsernameField = Boolean(snapshot.hasUsernameField);
  const hasPasswordField = Boolean(snapshot.hasPasswordField);
  const hasLoginForm = hasUsernameField && hasPasswordField;
  const hasAccessCodeChallenge = /Access Code/i.test(bodyText)
    && /(e-Identity|without providing an Access Code|required to log in|verification)/i.test(`${bodyText}\n${html}`);
  const hasLoginFailure = hasLoginForm
    && /(invalid|incorrect|not recognized|authentication failed|login failed|try again)/i.test(bodyText);
  const loginUrl = /(?:^|[/._-])(login|signin|sign-in|authenticate|authentication)(?:[/?#._-]|$)|___bounce=1/i.test(url);
  const loginText = /(User\s*ID|Username|Password|Log\s*In|Login|Sign\s*In)/i.test(bodyText);
  const isTradePage = /\/en\/trade\/?/i.test(url) && !/login/i.test(url);
  const businessNavigationVisible = Boolean(
    snapshot.applicationsVisible
    || snapshot.dispatchVisible
    || snapshot.navigationVisible,
  );

  // 登录表单优先级必须高于页面里可能残留的隐藏导航 DOM，避免把登录页误判为主页。
  const loggedInShell = !hasLoginForm
    && !loginUrl
    && !hasAccessCodeChallenge
    && (businessNavigationVisible || isTradePage);

  return {
    url,
    hasLoginForm,
    hasAccessCodeChallenge,
    hasLoginFailure,
    loggedInShell,
    loginRequired: !loggedInShell && (
      hasLoginForm
      || hasAccessCodeChallenge
      || loginUrl
      || loginText
    ),
  };
}

export async function inspectInforNexusPageState(page) {
  const domSnapshot = await page.evaluate(() => ({
    url: String(window.location.href || ""),
    bodyText: String(document.body?.innerText || ""),
    html: String(document.documentElement?.innerHTML || "").slice(0, 120000),
  })).catch(() => ({
    url: String(page?.url?.() || ""),
    bodyText: "",
    html: "",
  }));

  const username = await findVisibleLocator(page, USERNAME_SELECTORS, 250);
  const password = await findVisibleLocator(page, PASSWORD_SELECTORS, 250);
  const applicationsVisible = await isAnyLocatorVisible(page, [
    "#navmenu__applications",
  ], 250);
  const dispatchVisible = await isAnyLocatorVisible(page, [
    "#navmenu__inprogressgoodsdispatch",
  ], 250);
  const navigationVisible = await isAnyLocatorVisible(page, [
    "#navmenu__inprogresseventmanagement",
    "#navmenu__inprogressmanifestsprintscanship",
  ], 250);

  return classifyInforNexusPageState({
    ...domSnapshot,
    hasUsernameField: Boolean(username),
    hasPasswordField: Boolean(password),
    applicationsVisible,
    dispatchVisible,
    navigationVisible,
  });
}

export async function needsDispatchLogin(page) {
  const state = await inspectInforNexusPageState(page);
  return state.loginRequired || !state.loggedInShell;
}

export async function ensureDispatchLoggedIn(page, credentials, options = {}) {
  const timeoutMs = normalizeTimeout(options.timeoutMs, 45000);
  const startedAt = Date.now();
  let lastState = await inspectInforNexusPageState(page);
  if (lastState.loggedInShell) {
    options.log?.("Dispatch Infor Nexus session already logged in.", {
      elapsedMs: Date.now() - startedAt,
      finalUrl: safePageUrl(page),
    });
    return lastState;
  }

  throwForKnownLoginFailure(lastState);
  const usernameField = await waitForVisibleLocator(
    page,
    USERNAME_SELECTORS,
    Math.min(timeoutMs, 12000),
  );
  const passwordField = await waitForVisibleLocator(
    page,
    PASSWORD_SELECTORS,
    Math.min(timeoutMs, 12000),
  );
  if (!usernameField || !passwordField) {
    throw buildLoginPageError("未找到 Username/User ID 或 Password 输入框", lastState);
  }

  await usernameField.fill(String(credentials?.username || ""));
  await passwordField.fill(String(credentials?.password || ""));
  const loginActionClicked = await clickPackingListCompatibleLoginAction(
    page,
    Math.min(20000, Math.max(1000, timeoutMs - (Date.now() - startedAt))),
  );
  if (!loginActionClicked) {
    throw buildLoginPageError("未找到 Log In / Sign In 按钮", lastState);
  }
  await dismissBrowserPasswordManagerPrompt(page);
  options.log?.("Submitted Dispatch Infor Nexus login.", {
    elapsedMs: Date.now() - startedAt,
    method: "packing-list-compatible-fill-click",
  });

  while (Date.now() - startedAt < timeoutMs) {
    lastState = await inspectInforNexusPageState(page);
    throwForKnownLoginFailure(lastState);
    if (lastState.loggedInShell) {
      await dismissBrowserPasswordManagerPrompt(page);
      options.log?.("Dispatch Infor Nexus logged-in shell ready.", {
        elapsedMs: Date.now() - startedAt,
        finalUrl: safePageUrl(page),
      });
      return lastState;
    }
    await page.waitForTimeout(250);
  }

  throw buildLoginPageError(`登录后在 ${timeoutMs}ms 内未进入 Infor Nexus 业务主页`, lastState);
}

export function formatDispatchPageState(state = {}) {
  return JSON.stringify({
    url: String(state.url || ""),
    hasLoginForm: Boolean(state.hasLoginForm),
    hasAccessCodeChallenge: Boolean(state.hasAccessCodeChallenge),
    hasLoginFailure: Boolean(state.hasLoginFailure),
    loggedInShell: Boolean(state.loggedInShell),
    loginRequired: Boolean(state.loginRequired),
  });
}

async function dismissBrowserPasswordManagerPrompt(page) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await Promise.resolve(page.keyboard?.press?.("Escape")).catch(() => {});
    await page.waitForTimeout(120).catch(() => {});
  }
}

function throwForKnownLoginFailure(state) {
  if (state?.hasAccessCodeChallenge) {
    throw new Error("Infor Nexus 登录需要 Access Code：请检查账号验证方式或联系管理员。");
  }
  if (state?.hasLoginFailure) {
    throw new Error("Infor Nexus 登录失败：账号或密码错误，请检查 User ID 和 Password。");
  }
}

async function waitForVisibleLocator(page, selectors, timeoutMs) {
  const deadline = Date.now() + Math.max(250, Number(timeoutMs) || 0);
  while (Date.now() < deadline) {
    const locator = await findVisibleLocator(page, selectors, 200);
    if (locator) return locator;
    await page.waitForTimeout(150).catch(() => {});
  }
  return null;
}

async function waitForVisibleLoginAction(page, timeoutMs) {
  const deadline = Date.now() + Math.max(250, Number(timeoutMs) || 0);
  const roleNames = [/^Log\s*In$/i, /^Login$/i, /^Sign\s*In$/i];
  while (Date.now() < deadline) {
    for (const root of pageRoots(page)) {
      if (typeof root?.getByRole !== "function") continue;
      for (const name of roleNames) {
        const locator = root.getByRole("button", { name }).first();
        if (await locator.isVisible({ timeout: 200 }).catch(() => false)) {
          return locator;
        }
      }
    }

    const cssLocator = await findVisibleLocator(page, LOGIN_ACTION_SELECTORS, 200);
    if (cssLocator) return cssLocator;
    await page.waitForTimeout(150).catch(() => {});
  }
  return null;
}

async function clickPackingListCompatibleLoginAction(page, timeoutMs) {
  // Packing List 的稳定链路直接点击该 role locator，让 Playwright 自动等待按钮可操作。
  // 不要先用短时 isVisible 判定，否则慢机器上登录表单已出现、按钮仍在渲染时会被提前判失败。
  if (typeof page?.getByRole === "function") {
    const packingListLoginButton = page.getByRole("button", { name: "Log In" }).first();
    const clicked = await packingListLoginButton
      .click({
        force: true,
        noWaitAfter: true,
        timeout: Math.max(1000, Number(timeoutMs) || 0),
      })
      .then(() => true)
      .catch(() => false);
    if (clicked) return true;
  }

  const fallback = await waitForVisibleLoginAction(page, Math.min(5000, timeoutMs));
  if (!fallback) return false;
  return fallback
    .click({
      force: true,
      noWaitAfter: true,
      timeout: Math.max(1000, Number(timeoutMs) || 0),
    })
    .then(() => true)
    .catch(() => false);
}

async function findVisibleLocator(page, selectors, timeoutMs) {
  for (const root of pageRoots(page)) {
    for (const selector of selectors) {
      const locator = root.locator(selector).first();
      if (await locator.isVisible({ timeout: timeoutMs }).catch(() => false)) {
        return locator;
      }
    }
  }
  return null;
}

async function isAnyLocatorVisible(page, selectors, timeoutMs) {
  return Boolean(await findVisibleLocator(page, selectors, timeoutMs));
}

function pageRoots(page) {
  const frames = typeof page?.frames === "function" ? page.frames() : [];
  return [page, ...frames];
}

function buildLoginPageError(reason, state) {
  return new Error(`Dispatch Infor Nexus 登录未完成：${reason}。页面状态：${formatDispatchPageState(state)}`);
}

function normalizeTimeout(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function safePageUrl(page) {
  try {
    return String(page?.url?.() || "");
  } catch {
    return "";
  }
}
