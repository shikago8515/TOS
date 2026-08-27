import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createTradeBeyondAuthorizationCapture,
  createTradeBeyondSessionManager,
  findTradeBeyondAccessTokenInStorageSnapshot,
  readTradeBeyondAuthorizationRefreshToken,
} from "./tradebeyond-session.mjs";

const ORIGIN = "https://adidas.tradebeyond.com";

function buildJwt(expiresAtMs = Date.now() + 30 * 60 * 1000) {
  const payload = Buffer.from(JSON.stringify({
    exp: Math.floor(expiresAtMs / 1000),
  })).toString("base64url");
  return `header.${payload}.signature`;
}

function createAuthorizedRequest(accessToken) {
  return {
    async allHeaders() {
      return { authorization: `Bearer ${accessToken}` };
    },
    url() {
      return `${ORIGIN}/api/users`;
    },
  };
}

test("recovers only the access token from persistent browser storage", () => {
  const accessToken = buildJwt();
  const refreshToken = buildJwt(Date.now() + 24 * 60 * 60 * 1000);
  assert.equal(findTradeBeyondAccessTokenInStorageSnapshot({
    local: {
      authentication: JSON.stringify({
        access_token: accessToken,
        refresh_token: refreshToken,
      }),
    },
  }), accessToken);
  assert.equal(findTradeBeyondAccessTokenInStorageSnapshot({
    local: { refresh_token: refreshToken },
  }), "");
});

function createFakeBrowserFactory(options = {}) {
  const launches = [];
  const sessions = [];
  const token = options.token || buildJwt();
  const refreshToken = options.refreshToken || buildJwt(Date.now() + 24 * 60 * 60 * 1000);
  let launchCount = 0;

  async function createBrowserSession(launchOptions) {
    launches.push(launchOptions);
    launchCount += 1;
    const context = new EventEmitter();
    let currentUrl = options.startAuthenticated
      ? `${ORIGIN}/`
      : options.delayedCasRedirect
        ? `${ORIGIN}/`
        : `${ORIGIN}/cas/login?service=${encodeURIComponent(`${ORIGIN}/redirect`)}`;
    let pendingCasRedirect = Boolean(options.delayedCasRedirect);
    let passwordVisible = false;
    const mfaVisible = Boolean(options.mfaOnHeadless && launchOptions.launchOptions?.headless);
    let closed = false;
    const filled = {};
    context.clearCookies = async () => {
      currentUrl = `${ORIGIN}/cas/login?service=${encodeURIComponent(`${ORIGIN}/redirect`)}`;
    };

    function emitAuthorization() {
      const authorizationLaunch = launchCount;
      queueMicrotask(() => {
        context.emit("request", createAuthorizedRequest(token));
        context.emit("response", {
          async text() {
            return JSON.stringify({
              access_token: token,
              ...(
                options.omitRefreshTokenOnLaunches?.includes(authorizationLaunch)
                  ? {}
                  : { refresh_token: refreshToken }
              ),
            });
          },
          status() {
            return 200;
          },
          url() {
            return `${ORIGIN}/oauth2/token`;
          },
        });
      });
    }

    const page = {
      async evaluate(_callback, input) {
        if (input?.accessToken && input?.origin) {
          const token = String(options.browserRefreshToken || input.refreshToken || "");
          return {
            bodyLength: token.length,
            createStatus: input.refreshToken ? 200 : 0,
            ok: Boolean(token),
            status: token ? 200 : 401,
            token,
          };
        }
        return { local: {}, session: {} };
      },
      async goto() {
        if (options.startAuthenticated) emitAuthorization();
        if (options.initialUnauthenticatedProbe) {
          queueMicrotask(() => context.emit("response", {
            async json() {
              return { error: "unauthenticated" };
            },
            status() {
              return 401;
            },
            url() {
              return `${ORIGIN}/api/auth/login`;
            },
          }));
        }
      },
      locator(selector) {
        function applyClick() {
          if (selector.includes("check-user-button")) {
            passwordVisible = true;
          }
          if (selector.includes("login-button")) {
            currentUrl = `${ORIGIN}/`;
            emitAuthorization();
          }
        }

        const locator = {
          async click() {
            if (options.interceptedClicks) throw new Error("element is covered");
            applyClick();
          },
          async evaluate(callback) {
            callback({
              click: applyClick,
            });
          },
          async fill(value) {
            filled[selector] = value;
          },
          first() {
            return locator;
          },
          async innerText() {
            return "";
          },
          async isVisible() {
            if (selector.includes("facode")) return mfaVisible;
            if (selector.includes("alert")) return false;
            if (selector.includes("username")) return currentUrl.includes("/cas/login");
            if (selector.includes("password")) return passwordVisible;
            if (selector.includes("check-user-button")) return currentUrl.includes("/cas/login");
            if (selector.includes("login-button")) return passwordVisible;
            return false;
          },
          async waitFor() {
            if (!await locator.isVisible()) throw new Error(`not visible: ${selector}`);
          },
        };
        return locator;
      },
      async reload() {
        emitAuthorization();
      },
      url() {
        return currentUrl;
      },
      async waitForTimeout() {
        if (pendingCasRedirect) {
          pendingCasRedirect = false;
          currentUrl = `${ORIGIN}/cas/login?service=${encodeURIComponent(`${ORIGIN}/redirect`)}`;
        }
        await new Promise((resolve) => setImmediate(resolve));
      },
    };

    const session = {
      context,
      page,
      async close() {
        closed = true;
      },
      get closed() {
        return closed;
      },
      filled,
    };
    sessions.push(session);
    return session;
  }

  return {
    createBrowserSession,
    get launchCount() {
      return launchCount;
    },
    launches,
    sessions,
  };
}

function createValidationFetch(observedUrls = []) {
  return async (url, options) => {
    observedUrls.push(String(url));
    assert.match(String(options?.headers?.Authorization || ""), /^Bearer\s+\S+$/);
    return {
      ok: true,
      status: 200,
    };
  };
}

test("captures the official token response without exposing the refresh token", async () => {
  const context = new EventEmitter();
  const capture = createTradeBeyondAuthorizationCapture(context, { baseUrl: ORIGIN });
  const token = buildJwt();

  context.emit("response", {
    async json() {
      return {
        access_token: token,
        expires_in: 1800,
        refresh_token: "must-not-leave-browser-profile",
      };
    },
    status() {
      return 200;
    },
    url() {
      return `${ORIGIN}/oauth2/token`;
    },
  });

  const authorization = await capture.promise;
  assert.equal(authorization.accessToken, token);
  assert.equal("refreshToken" in authorization, false);
  assert.equal(
    readTradeBeyondAuthorizationRefreshToken(authorization),
    "must-not-leave-browser-profile",
  );
  capture.dispose();
});

test("captures a Bearer header emitted by the authenticated official page", async () => {
  const context = new EventEmitter();
  const capture = createTradeBeyondAuthorizationCapture(context, { baseUrl: ORIGIN });
  const token = buildJwt();

  context.emit("request", createAuthorizedRequest(token));
  const authorization = await capture.promise;
  assert.equal(authorization.accessToken, token);
  capture.dispose();
});

test("records an official login rejection without retaining its response body", async () => {
  const context = new EventEmitter();
  const capture = createTradeBeyondAuthorizationCapture(context, { baseUrl: ORIGIN });

  context.emit("response", {
    async json() {
      return {
        error: "invalid credentials",
        password: "must-not-be-retained",
      };
    },
    status() {
      return 401;
    },
    url() {
      return `${ORIGIN}/api/auth/login`;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(capture.diagnostics, [{
    hasAccessToken: false,
    keys: ["error", "password"],
    path: "/api/auth/login",
    status: 401,
  }]);
  assert.doesNotMatch(JSON.stringify(capture.diagnostics), /must-not-be-retained/);
  capture.dispose();
});

test("waits for the app shell to redirect to CAS before submitting credentials", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-delayed-cas-"));
  const browserFactory = createFakeBrowserFactory({
    delayedCasRedirect: true,
    initialUnauthenticatedProbe: true,
  });

  try {
    const manager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {
        inspectionReportLoginBrowserTimeoutMs: 2_000,
      },
      createBrowserSession: browserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    const result = await manager.login({
      credentials: {
        password: "local-test-password",
        username: "account@example.com",
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.authMethod, "headless-chrome-login");
    assert.equal(browserFactory.launchCount, 1);
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("falls back to a DOM click when the official login control is covered", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-dom-click-"));
  const browserFactory = createFakeBrowserFactory({
    interceptedClicks: true,
  });

  try {
    const manager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {
        inspectionReportLoginBrowserTimeoutMs: 2_000,
      },
      createBrowserSession: browserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    const result = await manager.login({
      credentials: {
        password: "local-test-password",
        username: "account@example.com",
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.authMethod, "headless-chrome-login");
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("an explicit browser login uses a visible persistent browser and caches only in memory", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-headless-"));
  const browserFactory = createFakeBrowserFactory();
  const observedUrls = [];
  const legacyAuthPath = path.join(
    runtimeDataRoot,
    "browser-sessions",
    "inspection-report-auto-download",
    "request-auth.json",
  );
  await mkdir(path.dirname(legacyAuthPath), { recursive: true });
  await writeFile(legacyAuthPath, JSON.stringify({ accessToken: "legacy" }), "utf8");

  try {
    const manager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      buildVisibleBrowserLaunchOptions: (value) => value,
      config: {
        browser: "chromium",
        launchOptions: { channel: "msedge" },
      },
      createBrowserSession: browserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(observedUrls),
      runtimeDataRoot,
    });

    const loginResult = await manager.login({
      credentials: {
        password: "local-test-password",
        username: "account@example.com",
      },
      headless: false,
    });
    const authorization = await manager.getRequestAuthorization({
      credentials: {
        password: "local-test-password",
        username: "account@example.com",
      },
    });
    const refreshedAuthorization = await manager.getRequestAuthorization({
      credentials: {},
      forceBrowserRefresh: true,
    });

    assert.equal(loginResult.ok, true);
    assert.equal(loginResult.authMethod, "visible-chrome-login");
    assert.equal(loginResult.browserVisible, false);
    assert.equal(browserFactory.launchCount, 2);
    assert.equal(browserFactory.launches[0].launchOptions.headless, false);
    assert.equal(browserFactory.launches[0].launchOptions.channel, "chrome");
    assert.equal(browserFactory.launches[0].runContext.browserMode, "local");
    assert.equal(browserFactory.launches[0].runContext.headless, false);
    assert.equal(browserFactory.sessions[0].closed, true);
    assert.match(browserFactory.launches[0].persistentProfileDir, /profile-chrome-[a-f0-9]{24}$/);
    assert.doesNotMatch(browserFactory.launches[0].persistentProfileDir, /account/i);
    assert.match(authorization.headers.Authorization, /^Bearer\s+\S+$/);
    assert.match(refreshedAuthorization.headers.Authorization, /^Bearer\s+\S+$/);
    assert.equal(browserFactory.sessions[1].filled["#username-input, input[name='username']"], "account@example.com");
    assert.equal(browserFactory.sessions[1].filled["#password-input, input[name='password']"], "local-test-password");
    assert.equal(observedUrls.length, 2);

    await assert.rejects(readFile(legacyAuthPath, "utf8"), { code: "ENOENT" });
    const metadata = await readFile(manager.metadataPath, "utf8");
    assert.doesNotMatch(metadata, /local-test-password/);
    assert.doesNotMatch(metadata, /account@example\.com/);
    assert.doesNotMatch(metadata, /accessToken|refreshToken|Bearer/);
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a workflow can refresh the hidden browser profile before opening Preview Report", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-refresh-"));
  const browserFactory = createFakeBrowserFactory();
  try {
    const manager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {},
      createBrowserSession: browserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    const credentials = {
      password: "local-test-password",
      username: "account@example.com",
    };

    await manager.getRequestAuthorization({ credentials });
    await manager.getRequestAuthorization({
      credentials,
      forceBrowserRefresh: true,
    });

    assert.equal(browserFactory.launchCount, 2);
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("MFA in the hidden browser falls back to a visible login and closes it after success", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-visible-fallback-"));
  const browserFactory = createFakeBrowserFactory({ mfaOnHeadless: true });
  const interactiveEvents = [];
  try {
    const manager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {
        inspectionReportLoginBrowserTimeoutMs: 2_000,
        inspectionReportVisibleLoginBrowserTimeoutMs: 2_000,
      },
      createBrowserSession: browserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    const authorization = await manager.getRequestAuthorization({
      credentials: {
        password: "local-test-password",
        username: "account@example.com",
      },
      forceBrowserRefresh: true,
      onInteractiveLogin(event) {
        interactiveEvents.push(event);
      },
    });

    assert.equal(browserFactory.launchCount, 2);
    assert.equal(browserFactory.launches[0].launchOptions.headless, true);
    assert.equal(browserFactory.launches[1].launchOptions.headless, false);
    assert.equal(browserFactory.sessions.every((session) => session.closed), true);
    assert.equal(authorization.authMethod, "visible-chrome-login");
    assert.deepEqual(interactiveEvents, [{ code: "TRADEBEYOND_MFA_REQUIRED" }]);
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a restarted helper reopens the headless profile without requiring credentials", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-profile-"));
  try {
    const firstBrowserFactory = createFakeBrowserFactory();
    const firstManager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {},
      createBrowserSession: firstBrowserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    await firstManager.login({
      credentials: {
        password: "password",
        username: "account@example.com",
      },
    });

    const secondBrowserFactory = createFakeBrowserFactory({ startAuthenticated: true });
    const secondManager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {},
      createBrowserSession: secondBrowserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    const status = await secondManager.getStatus();
    const authorization = await secondManager.getRequestAuthorization({
      credentials: {},
    });

    assert.equal(status.fresh, true);
    assert.equal(secondBrowserFactory.launchCount, 1);
    assert.equal(authorization.authMethod, "headless-chrome-profile");
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a restarted helper returns the refresh token recovered from the browser cookie", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-cookie-refresh-"));
  const browserRefreshToken = buildJwt(Date.now() + 24 * 60 * 60 * 1000);
  try {
    const firstBrowserFactory = createFakeBrowserFactory();
    const firstManager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {},
      createBrowserSession: firstBrowserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    await firstManager.login({
      credentials: {
        password: "password",
        username: "account@example.com",
      },
    });

    const restartedBrowserFactory = createFakeBrowserFactory({
      browserRefreshToken,
      omitRefreshTokenOnLaunches: [1],
      startAuthenticated: true,
    });
    const restartedManager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {},
      createBrowserSession: restartedBrowserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    const authorization = await restartedManager.getRequestAuthorization({
      credentials: {},
    });

    assert.equal(restartedBrowserFactory.launchCount, 1);
    assert.equal(
      readTradeBeyondAuthorizationRefreshToken(authorization),
      browserRefreshToken,
    );
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a download request silently repairs an access-only profile when stored credentials are supplied", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-refresh-repair-"));
  const browserFactory = createFakeBrowserFactory({
    omitRefreshTokenOnLaunches: [1],
    startAuthenticated: true,
  });
  try {
    const manager = createTradeBeyondSessionManager({
      browserEngines: { chromium: {} },
      config: {},
      createBrowserSession: browserFactory.createBrowserSession,
      fetchImpl: createValidationFetch(),
      runtimeDataRoot,
    });
    const authorization = await manager.getRequestAuthorization({
      credentials: {
        password: "stored-password",
        username: "account@example.com",
      },
    });

    assert.equal(browserFactory.launchCount, 2);
    assert.ok(readTradeBeyondAuthorizationRefreshToken(authorization));
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("legacy metadata is not accepted as a current headless session", async () => {
  const runtimeDataRoot = await mkdtemp(path.join(os.tmpdir(), "tos-tradebeyond-legacy-"));
  const metadataPath = path.join(
    runtimeDataRoot,
    "browser-sessions",
    "inspection-report-auto-download",
    "session-metadata.json",
  );
  await mkdir(path.dirname(metadataPath), { recursive: true });
  await writeFile(metadataPath, JSON.stringify({
    version: 1,
    authenticatedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    method: "request-login",
  }), "utf8");

  try {
    const manager = createTradeBeyondSessionManager({
      config: {},
      runtimeDataRoot,
    });
    const status = await manager.getStatus();
    assert.equal(status.available, false);
    assert.equal(status.fresh, false);
    await assert.rejects(
      manager.getRequestAuthorization({ credentials: {} }),
      /请先选择账号并登录/,
    );
  } finally {
    await rm(runtimeDataRoot, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
  }
});
