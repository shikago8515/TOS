import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  buildInspectionReportChromeLaunchOptions,
  INSPECTION_REPORT_BROWSER_ENGINE,
} from "./browser-launch.mjs";

export const TRADEBEYOND_ORIGIN = "https://adidas.tradebeyond.com";
export const DEFAULT_TRADEBEYOND_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const MODULE_ID = "inspection-report-auto-download";
const SESSION_METADATA_VERSION = 3;
const PROFILE_ID_PATTERN = /^profile-chrome-[a-f0-9]{24}$/;
const HEADLESS_LOGIN_METHOD = "headless-chrome-login";
const HEADLESS_PROFILE_METHOD = "headless-chrome-profile";
const VISIBLE_LOGIN_METHOD = "visible-chrome-login";
const VISIBLE_PROFILE_METHOD = "visible-chrome-profile";
const SUPPORTED_SESSION_METHODS = new Set([
  HEADLESS_LOGIN_METHOD,
  HEADLESS_PROFILE_METHOD,
  VISIBLE_LOGIN_METHOD,
  VISIBLE_PROFILE_METHOD,
]);
const LOGIN_PAGE_PATTERN = /\/cas\/login(?:[/?#]|$)/i;
const OAUTH_TOKEN_PATH_PATTERN = /\/oauth2\/token(?:[/?#]|$)/i;
const OFFICIAL_LOGIN_API_PATH = "/api/auth/login";
const OFFICIAL_REFRESH_API_PATH = "/api/auth/refresh";
const TOKEN_EXPIRY_SKEW_MS = 60 * 1000;
const DEFAULT_BROWSER_LOGIN_TIMEOUT_MS = 60_000;
const DEFAULT_VISIBLE_BROWSER_LOGIN_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_AUTH_VALIDATION_TIMEOUT_MS = 15_000;
const DEFAULT_CAPTURED_TOKEN_TTL_MS = 15 * 60 * 1000;
const LEGACY_REQUEST_AUTH_FILE = "request-auth.json";
const authorizationSecrets = new WeakMap();

export function readTradeBeyondAuthorizationRefreshToken(authorization) {
  if (!authorization || typeof authorization !== "object") return "";
  return String(authorizationSecrets.get(authorization)?.refreshToken || "").trim();
}

export function attachTradeBeyondAuthorizationRefreshToken(authorization, refreshToken) {
  if (!authorization || typeof authorization !== "object") return authorization;
  const normalized = String(refreshToken || "").trim();
  if (normalized) authorizationSecrets.set(authorization, { refreshToken: normalized });
  return authorization;
}

export function createTradeBeyondSessionManager(options = {}) {
  const runtimeDataRoot = path.resolve(String(options.runtimeDataRoot || process.cwd()));
  const sessionRoot = path.join(runtimeDataRoot, "browser-sessions", MODULE_ID);
  const metadataPath = path.join(sessionRoot, "session-metadata.json");
  const legacyRequestAuthPath = path.join(sessionRoot, LEGACY_REQUEST_AUTH_FILE);
  const config = options.config || {};
  const log = typeof options.log === "function" ? options.log : () => {};
  const baseUrl = normalizeTradeBeyondBaseUrl(config.inspectionReportBaseUrl);
  const ttlMs = normalizePositiveNumber(
    config.inspectionReportSessionTtlMs,
    DEFAULT_TRADEBEYOND_SESSION_TTL_MS,
  );
  const authorizationCache = new Map();
  // Passwords are retained only in this helper process so a long-running
  // batch can renew TradeBeyond's short-lived Bearer token. They are never
  // written to session metadata, checkpoints, MySQL, MinIO, logs or responses.
  const credentialCache = new Map();
  let legacyCleanupPromise = null;
  let operationChain = Promise.resolve();

  async function removeLegacyRequestAuth() {
    if (!legacyCleanupPromise) {
      legacyCleanupPromise = unlink(legacyRequestAuthPath).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      });
    }
    await legacyCleanupPromise;
  }

  async function getStatus() {
    await removeLegacyRequestAuth();
    const metadata = await readSessionMetadata(metadataPath);
    return buildPublicSessionStatus(metadata, {
      baseUrl,
      now: Date.now(),
      ttlMs,
    });
  }

  async function login(input = {}) {
    const operation = operationChain.then(
      () => loginInternal(input),
      () => loginInternal(input),
    );
    operationChain = operation.catch(() => undefined);
    return operation;
  }

  async function loginInternal(input) {
    await removeLegacyRequestAuth();
    const credentials = normalizeCredentials(input.credentials);
    const before = await getStatus();
    const beforeMetadata = await readSessionMetadata(metadataPath);
    const identity = resolveSessionIdentity(credentials, beforeMetadata);
    const hadUsableCache = isAuthorizationUsable(
      authorizationCache.get(identity.profileId),
      Date.now(),
    );

    try {
      let authorization = await ensureAuthorization({
        credentials,
        interactive: input.interactive === true || input.headless === false,
        identity,
        metadata: beforeMetadata,
        onInteractiveLogin: input.onInteractiveLogin,
      });
      if (
        credentials.username
        && credentials.password
        && !readTradeBeyondAuthorizationRefreshToken(authorization)
      ) {
        // A persistent profile can retain a short-lived access cookie while
        // its refresh cookie is absent. Treating that as a reusable 24-hour
        // session makes filter requests work but factory switching fail later.
        // An explicit login with credentials repairs the complete cookie pair.
        authorizationCache.delete(identity.profileId);
        authorization = await ensureAuthorization({
          credentials,
          forceBrowserRefresh: true,
          forceCredentialLogin: true,
          interactive: input.interactive === true || input.headless === false,
          identity,
          metadata: beforeMetadata,
          onInteractiveLogin: input.onInteractiveLogin,
        });
      }
      if (credentials.username && credentials.password) {
        credentialCache.set(identity.profileId, credentials);
      }
      const reused = hadUsableCache
        || (
          before.fresh
          && beforeMetadata?.profileId === identity.profileId
          && (
            authorization.authMethod === HEADLESS_PROFILE_METHOD
            || authorization.authMethod === VISIBLE_PROFILE_METHOD
          )
        );
      const metadata = await writeCurrentSessionMetadata({
        authMethod: authorization.authMethod,
        identity,
      });
      return buildLoginResult(metadata, {
        baseUrl,
        method: authorization.authMethod,
        reused,
        ttlMs,
      });
    } catch (error) {
      if (error instanceof Error) error.message = safeErrorMessage(error);
      log("TradeBeyond headless browser login failed.", {
        code: String(error?.code || ""),
        error: safeErrorMessage(error),
        moduleId: MODULE_ID,
      });
      throw error;
    }
  }

  async function getRequestAuthorization(input = {}) {
    const operation = operationChain.then(
      () => getRequestAuthorizationInternal(input),
      () => getRequestAuthorizationInternal(input),
    );
    operationChain = operation.catch(() => undefined);
    return operation;
  }

  async function getRequestAuthorizationInternal(input) {
    await removeLegacyRequestAuth();
    let credentials = normalizeCredentials(input.credentials);
    const metadata = await readSessionMetadata(metadataPath);
    const identity = resolveSessionIdentity(credentials, metadata);
    if ((!credentials.username || !credentials.password) && credentialCache.has(identity.profileId)) {
      credentials = credentialCache.get(identity.profileId);
    }
    let authorization = await ensureAuthorization({
      allowInteractiveFallback: input.allowInteractiveFallback !== false,
      credentials,
      forceBrowserRefresh: input.forceBrowserRefresh === true,
      forceCredentialLogin: input.forceCredentialLogin === true,
      interactive: input.interactive === true,
      identity,
      metadata,
      onInteractiveLogin: input.onInteractiveLogin,
    });
    if (
      credentials.username
      && credentials.password
      && !readTradeBeyondAuthorizationRefreshToken(authorization)
    ) {
      // A restarted helper may recover the access-token cookie while the
      // TradeBeyond refresh cookie is absent.  The download request already
      // carries the securely stored credentials, so repair the complete
      // authorization pair in a hidden browser instead of failing later at
      // Working For factory switching with a misleading "session expired".
      authorizationCache.delete(identity.profileId);
      authorization = await ensureAuthorization({
        allowInteractiveFallback: input.allowInteractiveFallback !== false,
        credentials,
        forceBrowserRefresh: true,
        forceCredentialLogin: true,
        interactive: input.interactive === true,
        identity,
        metadata,
        onInteractiveLogin: input.onInteractiveLogin,
      });
    }
    if (credentials.username && credentials.password) {
      credentialCache.set(identity.profileId, credentials);
    }
    await writeCurrentSessionMetadata({
      authMethod: authorization.authMethod,
      identity,
    });
    const requestAuthorization = {
      authMethod: authorization.authMethod,
      expiresAt: authorization.expiresAt,
      headers: {
        Accept: "application/json, text/plain, */*",
        Authorization: `Bearer ${authorization.accessToken}`,
      },
      persistentProfileDir: authorization.persistentProfileDir,
      siteOrigin: new URL(baseUrl).origin,
    };
    return attachTradeBeyondAuthorizationRefreshToken(
      requestAuthorization,
      readTradeBeyondAuthorizationRefreshToken(authorization),
    );
  }

  async function updateRequestAuthorization(requestAuthorization) {
    const accessToken = String(
      requestAuthorization?.headers?.Authorization
      || requestAuthorization?.headers?.authorization
      || "",
    ).replace(/^Bearer\s+/i, "").trim();
    if (!accessToken) return false;
    const metadata = await readSessionMetadata(metadataPath);
    const profileId = String(metadata?.profileId || "").trim();
    if (!PROFILE_ID_PATTERN.test(profileId)) return false;
    const persistentProfileDir = path.join(sessionRoot, profileId);
    const cachedAuthorization = attachTradeBeyondAuthorizationRefreshToken({
      accessToken,
      authMethod: String(requestAuthorization?.authMethod || metadata?.method || HEADLESS_PROFILE_METHOD),
      capturedAt: new Date().toISOString(),
      expiresAt: String(requestAuthorization?.expiresAt || resolveJwtExpiry(accessToken, null)),
      persistentProfileDir,
    }, readTradeBeyondAuthorizationRefreshToken(requestAuthorization));
    authorizationCache.set(profileId, cachedAuthorization);
    log("TradeBeyond rotated factory authorization cached in helper memory.", {
      moduleId: MODULE_ID,
      refreshTokenPresent: Boolean(readTradeBeyondAuthorizationRefreshToken(cachedAuthorization)),
    });
    return true;
  }

  async function ensureAuthorization({
    allowInteractiveFallback = true,
    credentials,
    forceBrowserRefresh = false,
    forceCredentialLogin = false,
    interactive = false,
    identity,
    metadata,
    onInteractiveLogin,
  }) {
    const cached = authorizationCache.get(identity.profileId);
    if (!forceBrowserRefresh && isAuthorizationUsable(cached, Date.now())) {
      return cached;
    }
    authorizationCache.delete(identity.profileId);

    const persistentProfileDir = path.join(sessionRoot, identity.profileId);
    let authorization;
    try {
      authorization = await acquireTradeBeyondAuthorizationWithHeadlessBrowser({
        baseUrl,
        browserEngines: options.browserEngines,
        buildVisibleBrowserLaunchOptions: options.buildVisibleBrowserLaunchOptions,
        config,
        createBrowserSession: options.createBrowserSession,
        credentials,
        fetchImpl: options.fetchImpl,
        forceCredentialLogin,
        identity,
        interactive,
        log,
        metadata,
        persistentProfileDir,
      });
    } catch (error) {
      if (
        interactive
        || !allowInteractiveFallback
        || !isInteractiveLoginRequired(error)
      ) {
        throw error;
      }
      log("TradeBeyond headless login requires visible user verification.", {
        code: String(error?.code || ""),
        moduleId: MODULE_ID,
      });
      if (typeof onInteractiveLogin === "function") {
        await onInteractiveLogin({
          code: String(error?.code || ""),
        });
      }
      authorization = await acquireTradeBeyondAuthorizationWithHeadlessBrowser({
        baseUrl,
        browserEngines: options.browserEngines,
        buildVisibleBrowserLaunchOptions: options.buildVisibleBrowserLaunchOptions,
        config,
        createBrowserSession: options.createBrowserSession,
        credentials,
        fetchImpl: options.fetchImpl,
        forceCredentialLogin,
        identity,
        interactive: true,
        log,
        metadata,
        persistentProfileDir,
      });
    }
    authorization.persistentProfileDir = persistentProfileDir;
    authorizationCache.set(identity.profileId, authorization);
    return authorization;
  }

  async function writeCurrentSessionMetadata({ authMethod, identity }) {
    const now = Date.now();
    return writeSessionMetadata(metadataPath, {
      authenticatedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      lastValidatedAt: new Date(now).toISOString(),
      method: normalizeStoredSessionMethod(authMethod),
      profileId: identity.profileId,
      siteOrigin: new URL(baseUrl).origin,
      usernameHash: identity.usernameHash,
    });
  }

  return {
    baseUrl,
    getRequestAuthorization,
    getStatus,
    login,
    metadataPath,
    sessionRoot,
    ttlMs,
    updateRequestAuthorization,
  };
}

export async function acquireTradeBeyondAuthorizationWithHeadlessBrowser(options = {}) {
  if (typeof options.createBrowserSession !== "function") {
    const error = new Error("当前小助手缺少 Chromium 会话工厂，无法静默登录 TradeBeyond。");
    error.code = "TRADEBEYOND_HEADLESS_BROWSER_UNAVAILABLE";
    error.statusCode = 503;
    throw error;
  }

  const interactive = options.interactive === true;
  const timeoutMs = interactive
    ? normalizePositiveNumber(
      options.config?.inspectionReportVisibleLoginBrowserTimeoutMs,
      DEFAULT_VISIBLE_BROWSER_LOGIN_TIMEOUT_MS,
    )
    : normalizePositiveNumber(
      options.config?.inspectionReportLoginBrowserTimeoutMs
        ?? options.config?.navigationTimeoutMs,
      DEFAULT_BROWSER_LOGIN_TIMEOUT_MS,
    );
  const browserSession = await options.createBrowserSession({
    browserEngines: options.browserEngines,
    buildVisibleBrowserLaunchOptions: options.buildVisibleBrowserLaunchOptions,
    config: {
      ...options.config,
      browser: INSPECTION_REPORT_BROWSER_ENGINE,
      headless: !interactive,
    },
    contextOptions: {
      acceptDownloads: true,
      viewport: { width: 1440, height: 1000 },
    },
    launchOptions: buildInspectionReportChromeLaunchOptions(options.config?.launchOptions, {
      headless: !interactive,
    }),
    log: options.log,
    persistentProfileDir: options.persistentProfileDir,
    purpose: interactive
      ? "inspection-report-tradebeyond-visible-login"
      : "inspection-report-tradebeyond-headless-login",
    runContext: {
      automationId: MODULE_ID,
      browserMode: "local",
      headless: !interactive,
      moduleId: MODULE_ID,
    },
  });

  const context = browserSession?.context;
  const page = browserSession?.page;
  if (!context || !page) {
    await browserSession?.close?.().catch(() => undefined);
    throw new Error("静默 Chromium 会话启动失败。");
  }
  if (options.forceCredentialLogin && typeof context.clearCookies === "function") {
    await context.clearCookies();
  }

  const capture = createTradeBeyondAuthorizationCapture(context, {
    baseUrl: options.baseUrl,
  });
  let submittedCredentials = false;

  try {
    await page.goto(options.baseUrl, {
      timeout: timeoutMs,
      waitUntil: "domcontentloaded",
    });
    if (interactive) {
      await showTradeBeyondLoginBadge(
        page,
        "请在此浏览器完成 TradeBeyond 登录，成功后窗口会自动关闭。",
      );
    }
    const loginResult = await driveTradeBeyondAuthorization(page, capture, {
      baseUrl: options.baseUrl,
      credentials: options.credentials,
      fetchImpl: options.fetchImpl,
      interactive,
      log: options.log,
      timeoutMs,
      validationTimeoutMs: normalizePositiveNumber(
        options.config?.inspectionReportLoginRequestTimeoutMs,
        DEFAULT_AUTH_VALIDATION_TIMEOUT_MS,
      ),
    });
    submittedCredentials = loginResult.submittedCredentials;
    if (interactive) {
      await showTradeBeyondLoginBadge(page, "登录成功，正在保存共享会话并关闭浏览器。");
      await page.waitForTimeout(500).catch(() => undefined);
    }
    const result = {
      ...loginResult.authorization,
      authMethod: interactive
        ? submittedCredentials ? VISIBLE_LOGIN_METHOD : VISIBLE_PROFILE_METHOD
        : submittedCredentials ? HEADLESS_LOGIN_METHOD : HEADLESS_PROFILE_METHOD,
    };
    return attachTradeBeyondAuthorizationRefreshToken(
      result,
      readTradeBeyondAuthorizationRefreshToken(loginResult.authorization),
    );
  } catch (error) {
    if (error instanceof Error) error.message = safeErrorMessage(error);
    throw error;
  } finally {
    capture.dispose();
    await browserSession.close().catch(() => undefined);
  }
}

export function createTradeBeyondAuthorizationCapture(context, options = {}) {
  const expectedOrigin = new URL(normalizeTradeBeyondBaseUrl(options.baseUrl)).origin;
  const diagnostics = [];
  let authorization = null;
  let authorizationSequence = 0;
  let resolveAuthorization;
  let authorizationPromiseResolved = false;
  const authorizationPromise = new Promise((resolve) => {
    resolveAuthorization = resolve;
  });

  function accept(candidate) {
    if (!candidate?.accessToken && !candidate?.refreshToken) return;
    const previous = authorization;
    const accessToken = String(candidate.accessToken || previous?.accessToken || "").trim();
    if (!accessToken) return;
    authorization = attachTradeBeyondAuthorizationRefreshToken({
      accessToken,
      authMethod: HEADLESS_PROFILE_METHOD,
      capturedAt: new Date().toISOString(),
      expiresAt: candidate.expiresAt
        || previous?.expiresAt
        || resolveJwtExpiry(accessToken, candidate.payload),
    }, candidate.refreshToken || readTradeBeyondAuthorizationRefreshToken(previous));
    authorizationSequence += 1;
    if (!authorizationPromiseResolved) {
      authorizationPromiseResolved = true;
      resolveAuthorization(authorization);
    }
  }

  async function onRequest(request) {
    try {
      const url = new URL(request.url());
      if (url.origin !== expectedOrigin || OAUTH_TOKEN_PATH_PATTERN.test(url.pathname)) return;
      const headers = typeof request.allHeaders === "function"
        ? await request.allHeaders()
        : request.headers();
      const match = /^Bearer\s+(.+)$/i.exec(String(headers?.authorization || ""));
      if (!match) return;
      accept({
        accessToken: match[1].trim(),
        payload: null,
      });
    } catch {
      // Ignore unrelated or incomplete requests.
    }
  }

  async function onResponse(response) {
    try {
      const url = new URL(response.url());
      const isOauthResponse = OAUTH_TOKEN_PATH_PATTERN.test(url.pathname);
      const isOfficialLoginResponse = url.pathname === OFFICIAL_LOGIN_API_PATH;
      const isOfficialRefreshResponse = url.pathname === OFFICIAL_REFRESH_API_PATH;
      const isOfficialAuthorizationResponse = isOauthResponse
        || isOfficialLoginResponse
        || isOfficialRefreshResponse;
      if (url.origin !== expectedOrigin || !isOfficialAuthorizationResponse) {
        return;
      }
      const responseText = typeof response.text === "function"
        ? await response.text().catch(() => "")
        : "";
      const payload = responseText
        ? safeParseJson(responseText)
        : await response.json().catch(() => null);
      const tokenPayload = findAccessTokenPayload(payload);
      const status = response.status();
      diagnostics.push({
        hasAccessToken: Boolean(tokenPayload),
        keys: payload && typeof payload === "object"
          ? Object.keys(payload).slice(0, 20)
          : [],
        path: url.pathname,
        status,
      });
      if (status < 200 || status >= 300) return;
      const accessToken = String(
        tokenPayload?.access_token
          || tokenPayload?.accessToken
          || (isOfficialLoginResponse ? responseText : "")
          || "",
      ).replace(/^Bearer\s+/i, "").trim();
      const refreshToken = String(
        tokenPayload?.refresh_token
          || tokenPayload?.refreshToken
          || (isOfficialRefreshResponse ? responseText : "")
          || "",
      ).trim();
      if (!accessToken && !refreshToken) return;
      accept({
        accessToken,
        payload: tokenPayload,
        refreshToken,
      });
    } catch {
      // The API request listener remains available as the fallback.
    }
  }

  context.on("request", onRequest);
  context.on("response", onResponse);

  return {
    accept,
    diagnostics,
    dispose() {
      context.off?.("request", onRequest);
      context.off?.("response", onResponse);
    },
    get current() {
      return authorization;
    },
    get sequence() {
      return authorizationSequence;
    },
    promise: authorizationPromise,
  };
}

async function submitTradeBeyondOfficialLogin(page, options) {
  const usernameInput = page.locator("#username-input, input[name='username']").first();
  const passwordInput = page.locator("#password-input, input[name='password']").first();
  const checkUserButton = page.locator("#check-user-button").first();
  const loginButton = page.locator("#login-button").first();

  await usernameInput.waitFor({
    state: "visible",
    timeout: Math.min(options.timeoutMs, 15_000),
  });
  await usernameInput.fill(options.credentials.username);

  if (await checkUserButton.isVisible().catch(() => false)) {
    await clickTradeBeyondLoginControl(checkUserButton, "账号确认");
  }

  const passwordReady = await waitForPasswordOrUnsupportedLogin(page, {
    interactive: options.interactive,
    passwordInput,
    timeoutMs: Math.min(options.timeoutMs, 20_000),
  });
  if (!passwordReady) return;
  await passwordInput.fill(options.credentials.password);
  await loginButton.waitFor({
    state: "visible",
    timeout: Math.min(options.timeoutMs, 10_000),
  });
  await clickTradeBeyondLoginControl(loginButton, "登录");
}

async function clickTradeBeyondLoginControl(locator, label) {
  try {
    await locator.click({
      noWaitAfter: true,
      timeout: 6_000,
    });
    return;
  } catch (clickError) {
    try {
      await locator.evaluate((element) => {
        element.click();
      });
      return;
    } catch (domClickError) {
      const error = new Error(
        `TradeBeyond ${label}按钮点击失败：${String(domClickError?.message || clickError?.message || "页面控件不可用")}`,
      );
      error.cause = domClickError || clickError;
      throw error;
    }
  }
}

async function waitForPasswordOrUnsupportedLogin(page, options) {
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() < deadline) {
    if (await options.passwordInput.isVisible().catch(() => false)) return true;
    if (await isMfaPromptVisible(page)) {
      if (options.interactive) return false;
      throw createUnsupportedMfaError();
    }
    if (!isTradeBeyondLoginUrl(page.url())) {
      if (options.interactive) return false;
      throw createUnsupportedSsoError(page.url());
    }
    const loginError = await readVisibleLoginError(page);
    if (loginError) throw createLoginRejectedError(loginError);
    await page.waitForTimeout(200);
  }
  throw createLoginRejectedError("账号检查没有进入密码输入步骤。");
}

async function driveTradeBeyondAuthorization(page, capture, options) {
  const startedAt = Date.now();
  const deadline = startedAt + options.timeoutMs;
  let reloadedAuthenticatedPage = false;
  let submittedCredentials = false;
  let validatedAuthorizationSequence = 0;
  let latestValidationError = null;
  let lastBadgeUrl = "";
  let lastStorageReadAt = 0;

  while (Date.now() < deadline) {
    const pageUrl = page.url();
    if (options.interactive && pageUrl !== lastBadgeUrl) {
      lastBadgeUrl = pageUrl;
      await showTradeBeyondLoginBadge(
        page,
        "请完成 TradeBeyond 登录；验证码或 MFA 可在当前窗口中操作。",
      );
    }
    if (
      !capture.current
      && isFinalTradeBeyondAuthenticatedUrl(pageUrl)
      && Date.now() - lastStorageReadAt >= 1_000
    ) {
      lastStorageReadAt = Date.now();
      const storedAuthorization = await readTradeBeyondAuthorizationFromBrowserStorage(page);
      if (storedAuthorization) capture.accept(storedAuthorization);
    }
    if (
      capture.current
      && capture.sequence > validatedAuthorizationSequence
    ) {
      const candidate = capture.current;
      validatedAuthorizationSequence = capture.sequence;
      if (isAuthorizationUsable(candidate, Date.now())) {
        try {
          await validateTradeBeyondAuthorization(candidate, {
            baseUrl: options.baseUrl,
            fetchImpl: options.fetchImpl,
            timeoutMs: options.validationTimeoutMs,
          });
          const hydratedCandidate = await hydrateTradeBeyondRefreshTokenFromBrowser(page, candidate, {
            baseUrl: options.baseUrl,
            log: options.log,
          });
          return {
            authorization: hydratedCandidate,
            submittedCredentials,
          };
        } catch (error) {
          latestValidationError = error;
          if (
            error?.code !== "TRADEBEYOND_AUTH_VALIDATION_FAILED"
            || error?.statusCode !== 401
          ) {
            throw error;
          }
        }
      }
    }

    const mfaPromptVisible = await isMfaPromptVisible(page);
    if (mfaPromptVisible) {
      if (!options.interactive) throw createUnsupportedMfaError();
      await page.waitForTimeout(250);
      continue;
    }
    if (isTradeBeyondLoginUrl(pageUrl)) {
      if (!submittedCredentials) {
        assertCredentials(options.credentials);
        await submitTradeBeyondOfficialLogin(page, {
          credentials: options.credentials,
          interactive: options.interactive,
          timeoutMs: Math.max(1, deadline - Date.now()),
        });
        submittedCredentials = true;
        continue;
      }
      const loginError = await readVisibleLoginError(page);
      if (loginError) throw createLoginRejectedError(loginError);
    } else if (!isTradeBeyondOrigin(pageUrl, options.baseUrl)) {
      if (!options.interactive) throw createUnsupportedSsoError(pageUrl);
      await page.waitForTimeout(250);
      continue;
    }

    if (
      !capture.current
      && !reloadedAuthenticatedPage
      && isFinalTradeBeyondAuthenticatedUrl(pageUrl)
      && Date.now() - startedAt >= 15_000
    ) {
      reloadedAuthenticatedPage = true;
      await page.reload({
        timeout: Math.min(Math.max(1, deadline - Date.now()), 30_000),
        waitUntil: "domcontentloaded",
      }).catch(() => undefined);
    }
    await page.waitForTimeout(200);
  }

  if (options.interactive) {
    const error = new Error(
      "TradeBeyond 浏览器登录等待超时。请重新点击“浏览器登录”，并在窗口中完成验证码或 MFA。",
    );
    error.code = "TRADEBEYOND_VISIBLE_LOGIN_TIMEOUT";
    error.statusCode = 408;
    throw error;
  }
  if (isTradeBeyondLoginUrl(page.url())) {
    const loginError = await readVisibleLoginError(page);
    throw createLoginRejectedError(
      loginError || "官方登录页未完成账号密码登录。",
    );
  }
  if (latestValidationError) throw latestValidationError;

  const error = new Error(
    "TradeBeyond 已进入系统页面，但小助手未捕获到可用的用户会话，请重试登录。",
  );
  error.code = "TRADEBEYOND_HEADLESS_AUTH_CAPTURE_TIMEOUT";
  error.statusCode = 504;
  throw error;
}

export async function readTradeBeyondAuthorizationFromBrowserStorage(page) {
  if (!page || typeof page.evaluate !== "function") return null;
  const snapshot = await page.evaluate(() => {
    const readStorage = (storage) => {
      const values = {};
      if (!storage) return values;
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key) continue;
        values[key] = storage.getItem(key);
      }
      return values;
    };
    return {
      local: readStorage(window.localStorage),
      session: readStorage(window.sessionStorage),
    };
  }).catch(() => null);
  const accessToken = findTradeBeyondAccessTokenInStorageSnapshot(snapshot);
  if (!accessToken) return null;
  return {
    accessToken,
    payload: null,
    expiresAt: resolveJwtExpiry(accessToken, null),
  };
}

async function hydrateTradeBeyondRefreshTokenFromBrowser(page, authorization, options = {}) {
  if (!page || typeof page.evaluate !== "function" || !authorization?.accessToken) {
    return authorization;
  }
  const existingRefreshToken = readTradeBeyondAuthorizationRefreshToken(authorization);
  const refreshExpiresAtMs = resolveJwtExpiryMilliseconds(existingRefreshToken);
  const refreshResult = await page.evaluate(async ({ accessToken, expiresAtMs, origin, refreshToken }) => {
    try {
      let createStatus = 0;
      if (refreshToken) {
        const createResponse = await fetch(
          new URL(`/api/auth/refresh?action=CREATE&expireSeconds=${encodeURIComponent(String(expiresAtMs))}`, origin).toString(),
          {
            body: refreshToken,
            credentials: "include",
            headers: {
              Accept: "application/json, text/plain, */*",
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "text/plain",
            },
            method: "POST",
          },
        );
        createStatus = createResponse.status;
        await createResponse.text().catch(() => "");
      }
      const response = await fetch(
        new URL("/api/auth/refresh?action=GET&expireSeconds=0", origin).toString(),
        {
          body: "DUMMY-REFRESH-TOKEN",
          credentials: "include",
          headers: {
            Accept: "application/json, text/plain, */*",
            "Content-Type": "text/plain",
          },
          method: "POST",
        },
      );
      const text = String(await response.text()).trim();
      return {
        bodyLength: text.length,
        createStatus,
        ok: response.ok,
        status: response.status,
        token: response.ok ? text : "",
      };
    } catch {
      return { bodyLength: 0, createStatus: 0, ok: false, status: 0, token: "" };
    }
  }, {
    accessToken: authorization.accessToken,
    expiresAtMs: refreshExpiresAtMs,
    origin: new URL(normalizeTradeBeyondBaseUrl(options.baseUrl)).origin,
    refreshToken: existingRefreshToken,
  }).catch(() => ({ bodyLength: 0, createStatus: 0, ok: false, status: 0, token: "" }));
  const refreshToken = String(refreshResult?.token || existingRefreshToken || "").trim();
  options.log?.("TradeBeyond refresh-token cookie recovery finished.", {
    bodyLength: Number(refreshResult?.bodyLength) || 0,
    createStatus: Number(refreshResult?.createStatus) || 0,
    ok: Boolean(refreshResult?.ok),
    status: Number(refreshResult?.status) || 0,
    tokenCaptured: Boolean(refreshToken),
  });
  return attachTradeBeyondAuthorizationRefreshToken(authorization, refreshToken);
}

function resolveJwtExpiryMilliseconds(token) {
  if (!token) return Date.now() + DEFAULT_TRADEBEYOND_SESSION_TTL_MS;
  try {
    const encodedPayload = String(token).split(".")[1] || "";
    const normalized = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(Buffer.from(normalized, "base64").toString("utf8"));
    const expiresAtMs = Number(payload?.exp) * 1000;
    if (Number.isFinite(expiresAtMs) && expiresAtMs > Date.now()) return expiresAtMs;
  } catch {
    // Use the same 24-hour conservative fallback as the shared session.
  }
  return Date.now() + DEFAULT_TRADEBEYOND_SESSION_TTL_MS;
}

export function findTradeBeyondAccessTokenInStorageSnapshot(snapshot) {
  const visited = new Set();
  const walk = (value, keyHint = "", depth = 0) => {
    if (value == null || depth > 6) return "";
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (!trimmed) return "";
      if (/refresh|id[_-]?token/i.test(keyHint)) return "";
      if (/access[_-]?token|authorization|bearer/i.test(keyHint)) {
        return trimmed.replace(/^Bearer\s+/i, "");
      }
      if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed)) {
        return trimmed;
      }
      if ((trimmed.startsWith("{") && trimmed.endsWith("}"))
        || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
        try {
          return walk(JSON.parse(trimmed), keyHint, depth + 1);
        } catch {
          return "";
        }
      }
      return "";
    }
    if (typeof value !== "object" || visited.has(value)) return "";
    visited.add(value);
    for (const [key, nested] of Object.entries(value)) {
      const token = walk(nested, key, depth + 1);
      if (token) return token;
    }
    return "";
  };
  return walk(snapshot);
}

function findAccessTokenPayload(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return null;
  if (
    typeof value.access_token === "string"
    || typeof value.accessToken === "string"
  ) {
    return value;
  }
  const preferredKeys = [
    "data",
    "result",
    "payload",
    "userInfo",
    "user_info",
    "authentication",
    "authorization",
  ];
  for (const key of preferredKeys) {
    const nested = findAccessTokenPayload(value[key], depth + 1);
    if (nested) return nested;
  }
  return null;
}

function safeParseJson(value) {
  try {
    return JSON.parse(String(value || ""));
  } catch {
    return null;
  }
}

async function validateTradeBeyondAuthorization(authorization, options) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("当前小助手缺少 HTTP 请求能力，无法验证 TradeBeyond 会话。");
  }
  const url = new URL("/api/inspectReport/view/inspectReportView", options.baseUrl);
  url.searchParams.set("isResponsibleByMe", "false");
  url.searchParams.set("showFavoriteState", "true");
  url.searchParams.set("page", "1");
  url.searchParams.set("pageSize", "1");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Accept: "application/json, text/plain, */*",
        Authorization: `Bearer ${authorization.accessToken}`,
      },
      redirect: "manual",
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      const timeoutError = new Error("TradeBeyond 会话验证超时。");
      timeoutError.code = "TRADEBEYOND_AUTH_VALIDATION_TIMEOUT";
      timeoutError.statusCode = 504;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const error = new Error(`TradeBeyond 用户会话验证失败：HTTP ${response.status}。`);
    error.code = "TRADEBEYOND_AUTH_VALIDATION_FAILED";
    error.statusCode = response.status === 401 || response.status === 403 ? 401 : 502;
    throw error;
  }
}

export function isFinalTradeBeyondAuthenticatedUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.origin !== TRADEBEYOND_ORIGIN) return false;
    if (LOGIN_PAGE_PATTERN.test(url.pathname)) return false;
    if (/^\/redirect\/?$/i.test(url.pathname)) return false;
    if (url.pathname === "/") return true;
    return /^\/(?:home|listing|document|document-review)(?:[/?#]|$)/i.test(
      `${url.pathname}${url.search}${url.hash}`,
    );
  } catch {
    return false;
  }
}

function resolveSessionIdentity(credentials, metadata) {
  const normalizedUsername = normalizeUsername(credentials.username);
  if (normalizedUsername) {
    const usernameHash = hashUsername(normalizedUsername);
    return {
      profileId: `profile-chrome-${usernameHash.slice(0, 24)}`,
      usernameHash,
    };
  }
  if (
    isCurrentSessionMetadata(metadata)
    && PROFILE_ID_PATTERN.test(String(metadata.profileId || ""))
    && /^[a-f0-9]{64}$/.test(String(metadata.usernameHash || ""))
  ) {
    return {
      profileId: metadata.profileId,
      usernameHash: metadata.usernameHash,
    };
  }
  const error = new Error("请先选择账号并登录 TradeBeyond。");
  error.code = "TRADEBEYOND_CREDENTIALS_REQUIRED";
  error.statusCode = 400;
  throw error;
}

function hashUsername(value) {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeUsername(value) {
  return String(value || "").trim().toLowerCase();
}

function isAuthorizationUsable(authorization, now) {
  if (!authorization?.accessToken) return false;
  const expiresAtMs = Date.parse(String(authorization.expiresAt || ""));
  return Number.isFinite(expiresAtMs) && expiresAtMs > now + TOKEN_EXPIRY_SKEW_MS;
}

function resolveJwtExpiry(accessToken, payload) {
  try {
    const encodedPayload = String(accessToken).split(".")[1] || "";
    const normalized = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = JSON.parse(Buffer.from(normalized, "base64").toString("utf8"));
    const expiresAt = Number(decoded?.exp) * 1000;
    if (Number.isFinite(expiresAt)) {
      return new Date(expiresAt).toISOString();
    }
  } catch {
    // Fall through to expires_in or the conservative short cache duration.
  }
  const expiresInSeconds = Number(payload?.expires_in);
  const fallbackMs = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
    ? expiresInSeconds * 1000
    : DEFAULT_CAPTURED_TOKEN_TTL_MS;
  return new Date(Date.now() + fallbackMs).toISOString();
}

function isTradeBeyondLoginUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.origin === TRADEBEYOND_ORIGIN && LOGIN_PAGE_PATTERN.test(url.pathname);
  } catch {
    return false;
  }
}

function isTradeBeyondOrigin(value, baseUrl) {
  try {
    return new URL(String(value || "")).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

async function isMfaPromptVisible(page) {
  return page.locator("#facode-input, input[name='facode']").first()
    .isVisible()
    .catch(() => false);
}

async function readVisibleLoginError(page) {
  const locator = page.locator(
    "#form-error:not(.hidden):visible, .alert-danger:visible, .error:visible, .errors:visible, [role='alert']:visible",
  ).first();
  if (!await locator.isVisible().catch(() => false)) return "";
  return String(await locator.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
}

function createUnsupportedMfaError() {
  const error = new Error(
    "TradeBeyond 当前账号要求验证码或 MFA，静默浏览器无法进行人工验证。",
  );
  error.code = "TRADEBEYOND_MFA_REQUIRED";
  error.statusCode = 409;
  return error;
}

function createUnsupportedSsoError(url) {
  const error = new Error(
    `TradeBeyond 当前账号进入了外部 SSO 登录，静默账号密码登录不适用。当前地址：${redactUrl(url)}`,
  );
  error.code = "TRADEBEYOND_SSO_REQUIRED";
  error.statusCode = 409;
  return error;
}

function isInteractiveLoginRequired(error) {
  return error?.code === "TRADEBEYOND_MFA_REQUIRED"
    || error?.code === "TRADEBEYOND_SSO_REQUIRED";
}

async function showTradeBeyondLoginBadge(page, message) {
  if (!page || typeof page.evaluate !== "function") return;
  await page.evaluate(({ moduleId, text }) => {
    const id = "tos-inspection-report-login-badge";
    let badge = document.getElementById(id);
    if (!badge) {
      badge = document.createElement("div");
      badge.id = id;
      badge.setAttribute("role", "status");
      badge.setAttribute("aria-live", "polite");
      badge.setAttribute("data-tos-automation", moduleId);
      Object.assign(badge.style, {
        position: "fixed",
        top: "18px",
        left: "18px",
        zIndex: "2147483647",
        maxWidth: "420px",
        padding: "12px 16px",
        border: "1px solid rgba(15, 118, 110, .28)",
        borderRadius: "12px",
        background: "rgba(255, 255, 255, .96)",
        boxShadow: "0 12px 36px rgba(15, 23, 42, .18)",
        color: "#134e4a",
        font: '600 13px/1.55 "Segoe UI", "Microsoft YaHei", sans-serif',
        pointerEvents: "none",
      });
      document.documentElement.appendChild(badge);
    }
    badge.textContent = `TOS 验货报告下载 · ${text}`;
  }, {
    moduleId: MODULE_ID,
    text: String(message || ""),
  }).catch(() => undefined);
}

function createLoginRejectedError(detail) {
  const suffix = String(detail || "").trim();
  const error = new Error(
    suffix
      ? `TradeBeyond 登录失败，请检查账号或密码。${suffix}`
      : "TradeBeyond 登录失败，请检查账号或密码。",
  );
  error.code = "TRADEBEYOND_LOGIN_REJECTED";
  error.statusCode = 401;
  return error;
}

async function readSessionMetadata(metadataPath) {
  try {
    const payload = JSON.parse(await readFile(metadataPath, "utf8"));
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

async function writeSessionMetadata(metadataPath, metadata) {
  await mkdir(path.dirname(metadataPath), { recursive: true });
  const safeMetadata = {
    version: SESSION_METADATA_VERSION,
    authenticatedAt: String(metadata.authenticatedAt || ""),
    expiresAt: String(metadata.expiresAt || ""),
    lastValidatedAt: String(metadata.lastValidatedAt || ""),
    method: String(metadata.method || ""),
    profileId: String(metadata.profileId || ""),
    siteOrigin: String(metadata.siteOrigin || ""),
    usernameHash: String(metadata.usernameHash || ""),
  };
  const temporaryPath = `${metadataPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(safeMetadata, null, 2)}\n`, "utf8");
  await rename(temporaryPath, metadataPath);
  return safeMetadata;
}

function isCurrentSessionMetadata(metadata) {
  return metadata?.version === SESSION_METADATA_VERSION
    && SUPPORTED_SESSION_METHODS.has(String(metadata?.method || ""));
}

function normalizeStoredSessionMethod(value) {
  const method = String(value || "").trim();
  if (SUPPORTED_SESSION_METHODS.has(method)) return method;
  return Array.from(SUPPORTED_SESSION_METHODS).find((candidate) => (
    method.startsWith(`${candidate}+`)
  )) || HEADLESS_PROFILE_METHOD;
}

function buildPublicSessionStatus(metadata, options) {
  const current = isCurrentSessionMetadata(metadata);
  const authenticatedAtMs = Date.parse(String(metadata?.authenticatedAt || ""));
  const expiresAtMs = Date.parse(String(metadata?.expiresAt || ""));
  const fresh = current
    && Number.isFinite(authenticatedAtMs)
    && options.now - authenticatedAtMs >= 0
    && options.now - authenticatedAtMs < options.ttlMs
    && (!Number.isFinite(expiresAtMs) || expiresAtMs > options.now);
  return {
    authenticatedAt: current && Number.isFinite(authenticatedAtMs)
      ? new Date(authenticatedAtMs).toISOString()
      : "",
    available: current,
    browserVisible: false,
    expiresAt: current && Number.isFinite(expiresAtMs)
      ? new Date(expiresAtMs).toISOString()
      : "",
    fresh,
    headlessBrowserLoginConfigured: true,
    interactiveLoginSupported: true,
    lastValidatedAt: current ? String(metadata?.lastValidatedAt || "") : "",
    method: current ? String(metadata?.method || "") : "",
    moduleId: MODULE_ID,
    requestLoginConfigured: true,
    scope: "shared-on-this-executor",
    siteOrigin: new URL(options.baseUrl).origin,
    ttlHours: Math.round(options.ttlMs / 3_600_000),
  };
}

function buildLoginResult(metadata, options) {
  const visibleLogin = options.method === VISIBLE_LOGIN_METHOD
    || options.method === VISIBLE_PROFILE_METHOD;
  return {
    ...buildPublicSessionStatus(metadata, {
      baseUrl: options.baseUrl,
      now: Date.now(),
      ttlMs: options.ttlMs,
    }),
    authMethod: options.method,
    message: options.reused
      ? "TradeBeyond 登录会话仍然有效，已直接复用。"
      : visibleLogin
        ? "TradeBeyond 浏览器登录成功，窗口已自动关闭。"
        : "TradeBeyond 静默登录成功。",
    ok: true,
    reused: Boolean(options.reused),
  };
}

function normalizeCredentials(value) {
  return {
    password: String(value?.password || ""),
    username: String(value?.username || "").trim(),
  };
}

function assertCredentials(credentials) {
  if (!credentials?.username || !credentials?.password) {
    const error = new Error("TradeBeyond 登录会话已失效，请重新选择账号并登录。");
    error.code = "TRADEBEYOND_CREDENTIALS_REQUIRED";
    error.statusCode = 400;
    throw error;
  }
}

function normalizeTradeBeyondBaseUrl(value) {
  try {
    const url = new URL(String(value || TRADEBEYOND_ORIGIN));
    if (url.protocol !== "https:" || url.origin !== TRADEBEYOND_ORIGIN) {
      throw new Error("TradeBeyond origin mismatch");
    }
    return `${url.origin}/`;
  } catch {
    return `${TRADEBEYOND_ORIGIN}/`;
  }
}

function normalizePositiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function redactUrl(value) {
  return String(value || "")
    .replace(/([?&]ticket=)[^&\s"'`)]+/gi, "$1<redacted>");
}

function safeErrorMessage(error) {
  return redactUrl(error instanceof Error ? error.message : error)
    .replace(/(Authorization:\s*Basic\s+)[A-Za-z0-9+/=._-]+/gi, "$1<redacted>")
    .replace(/(Authorization:\s*Bearer\s+)[A-Za-z0-9+/=._-]+/gi, "$1<redacted>")
    .replace(/(["']?(?:access_token|refresh_token)["']?\s*[:=]\s*["'])[^"']+/gi, "$1<redacted>");
}
