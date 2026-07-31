const DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0";
const INFOR_NEXUS_LOGIN_PATH = "/en/trade/login.jsp";
const INFOR_NEXUS_HOME_PATH = "/en/trade/Homepage.jsp?nav=Homenav";
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;

export async function createPackingListDispatchAutomationRequestSession(options = {}) {
  const {
    activeRun,
    browserEngines,
    config = {},
    credentials = {},
    log = () => {},
  } = options;

  const engine = browserEngines?.[config.browser] || browserEngines?.chromium;
  if (!engine) {
    throw new Error("Dispatch 自动化无法打开浏览器：未找到可用 Playwright 浏览器引擎。");
  }

  updateRunProgress(activeRun, {
    phase: "登录 Infor Nexus",
    message: "正在使用 Packing List 同款请求登录；失败时自动切换可视浏览器登录。",
  });

  const loginOrigin = resolveLoginOrigin(config.loginUrl);
  try {
    return await createDispatchHomeRequestSession({
      config,
      credentials,
      log,
      requestImpl: options.requestImpl,
      runId: activeRun?.runId,
    });
  } catch (error) {
    const requestLoginError = normalizeRequestLoginError(error);
    log("Dispatch request login unavailable; using isolated browser login fallback.", {
      runId: activeRun?.runId,
      message: requestLoginError,
    });
    updateRunProgress(activeRun, {
      phase: "登录 Infor Nexus",
      message: "请求登录未建立会话，正在切换可视浏览器登录。",
    });
    return {
      authMethod: "browser-login-fallback",
      cookieMap: {},
      forceBrowserLogin: true,
      loginOrigin,
      requestLoginError,
    };
  }
}

export async function createDispatchHomeRequestSession(options = {}) {
  const config = options.config || {};
  const credentials = options.credentials || {};
  const log = typeof options.log === "function" ? options.log : () => {};
  const requestImpl = options.requestImpl || globalThis.fetch;
  if (typeof requestImpl !== "function") {
    throw new Error("当前 Node.js 运行时不支持 Infor Nexus 请求登录。");
  }

  const jar = createCookieJar();
  const loginOrigin = resolveLoginOrigin(config.loginUrl);
  const entryUrl = config.loginUrl || `${loginOrigin}/`;
  const loginUrl = new URL(INFOR_NEXUS_LOGIN_PATH, loginOrigin).toString();
  const homeUrl = new URL(INFOR_NEXUS_HOME_PATH, loginOrigin).toString();
  const timeoutMs = resolveRequestTimeoutMs(config.dispatchRequestLoginTimeoutMs);

  const entryResponse = await requestWithCookieJar(entryUrl, {
    headers: buildBrowserHeaders({
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    }),
    jar,
    redirect: "manual",
    requestImpl,
    timeoutMs,
  });
  const entryHtml = await entryResponse.text().catch(() => "");

  const loginResponse = await requestWithCookieJar(loginUrl, {
    method: "POST",
    headers: buildBrowserHeaders({
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
      contentType: "application/x-www-form-urlencoded",
      origin: loginOrigin,
      referer: `${loginOrigin}/`,
    }),
    body: buildLoginFormBody(credentials, entryHtml),
    jar,
    redirect: "manual",
    requestImpl,
    timeoutMs,
  });
  const loginHtml = await loginResponse.text().catch(() => "");
  if (!hasRequiredInforNexusSessionCookies(jar)) {
    throw buildRequestLoginFailureError(loginResponse, loginHtml);
  }

  const location = loginResponse.headers.get("location") || "";
  const redirectedUrl = location ? new URL(location, loginUrl).toString() : homeUrl;
  await requestWithCookieJar(redirectedUrl, {
    headers: buildBrowserHeaders({
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      referer: `${loginOrigin}/`,
    }),
    jar,
    redirect: "manual",
    requestImpl,
    timeoutMs,
  }).catch(() => null);

  const homeResponse = await requestWithCookieJar(homeUrl, {
    headers: buildBrowserHeaders({
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
      referer: redirectedUrl,
    }),
    jar,
    redirect: "manual",
    requestImpl,
    timeoutMs,
  });
  const homeHtml = await homeResponse.text().catch(() => "");
  if (homeResponse.status >= 300) {
    throw new Error(`Infor Nexus 主页请求失败：HTTP ${homeResponse.status}。${stripHtmlForMessage(homeHtml).slice(0, 160)}`);
  }
  if (isLikelyLoginPage(homeHtml)) {
    throw new Error("Infor Nexus 登录会话已失效：打开主页时返回登录页。");
  }

  log("Dispatch request login reached Infor Nexus home.", {
    runId: options.runId || "",
    authMethod: "request-login",
    finalUrl: homeUrl,
  });
  return {
    authMethod: "request-login",
    cookieMap: jar.entries(),
    finalUrl: homeUrl,
    forceBrowserLogin: false,
    loginOrigin,
  };
}

function buildLoginFormBody(credentials, loginPageHtml = "") {
  const discoveredFields = extractLoginFormFields(loginPageHtml);
  const form = new URLSearchParams(discoveredFields);
  const usernameFields = findLoginFieldNames(discoveredFields, {
    fallback: ["username", "userName", "userId", "login", "j_username"],
    pattern: /(^|_)(user(name|id)?|login|j_username)$/i,
  });
  const passwordFields = findLoginFieldNames(discoveredFields, {
    fallback: ["password", "j_password"],
    pattern: /(password|j_password|passwd|pwd)$/i,
  });

  for (const field of usernameFields) {
    form.set(field, String(credentials?.username || ""));
  }
  for (const field of passwordFields) {
    form.set(field, String(credentials?.password || ""));
  }
  form.set("Login", "Log In");
  form.set("submit", "Log In");
  return form.toString();
}

function extractLoginFormFields(html) {
  const fields = [];
  for (const inputHtml of String(html || "").match(/<input\b[^>]*>/gi) || []) {
    const name = readHtmlAttribute(inputHtml, "name");
    if (name) fields.push([name, readHtmlAttribute(inputHtml, "value")]);
  }
  return fields;
}

function readHtmlAttribute(html, name) {
  const pattern = new RegExp(`\\b${escapeRegExp(name)}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const match = String(html || "").match(pattern);
  if (!match) return "";
  return htmlDecode(match[2] ?? match[3] ?? match[4] ?? "");
}

function htmlDecode(value) {
  return String(value || "")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function findLoginFieldNames(discoveredFields, options) {
  const names = discoveredFields
    .map(([name]) => String(name || ""))
    .filter((name) => options.pattern.test(name));
  return Array.from(new Set([...names, ...(options.fallback || [])].filter(Boolean)));
}

function buildBrowserHeaders(options = {}) {
  const headers = {
    Accept: options.accept || "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
    "Cache-Control": "max-age=0",
    "User-Agent": DEFAULT_USER_AGENT,
    "Upgrade-Insecure-Requests": "1",
  };
  if (options.contentType) headers["Content-Type"] = options.contentType;
  if (options.origin) headers.Origin = options.origin;
  if (options.referer) headers.Referer = options.referer;
  return headers;
}

async function requestWithCookieJar(url, options = {}) {
  const controller = new AbortController();
  const timeoutMs = resolveRequestTimeoutMs(options.timeoutMs);
  const timeoutId = setTimeout(() => controller.abort(
    new Error(`Infor Nexus request timed out after ${timeoutMs}ms`),
  ), timeoutMs);
  const headers = { ...(options.headers || {}) };
  const cookieHeader = options.jar?.header?.() || "";
  if (cookieHeader) headers.Cookie = cookieHeader;

  try {
    const response = await options.requestImpl(url, {
      method: options.method || "GET",
      headers,
      body: options.body,
      redirect: options.redirect || "manual",
      signal: controller.signal,
    });
    options.jar?.storeFromHeaders?.(response.headers);
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

function createCookieJar() {
  const cookies = new Map();
  return {
    has(name) {
      return cookies.has(name);
    },
    header() {
      return Array.from(cookies.entries())
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    },
    entries() {
      return Object.fromEntries(cookies.entries());
    },
    storeFromHeaders(headers) {
      for (const value of readSetCookieHeaders(headers)) {
        const parsed = parseSetCookie(value);
        if (parsed?.name) cookies.set(parsed.name, parsed.value);
      }
    },
  };
}

function readSetCookieHeaders(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const raw = headers.get("set-cookie");
  return raw ? splitCombinedSetCookieHeader(raw) : [];
}

function splitCombinedSetCookieHeader(value) {
  const parts = [];
  let current = "";
  let inExpires = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (value.slice(index, index + 8).toLowerCase() === "expires=") inExpires = true;
    if (inExpires && char === ";") inExpires = false;
    if (!inExpires && char === "," && /\s*[^=;,\s]+=/.test(value.slice(index + 1, index + 80))) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseSetCookie(value) {
  const firstPart = String(value || "").split(";")[0] || "";
  const separatorIndex = firstPart.indexOf("=");
  if (separatorIndex <= 0) return null;
  return {
    name: firstPart.slice(0, separatorIndex).trim(),
    value: firstPart.slice(separatorIndex + 1).trim(),
  };
}

function hasRequiredInforNexusSessionCookies(jar) {
  return Boolean(jar?.has?.("userToken") && jar?.has?.("JSESSIONID"));
}

function buildRequestLoginFailureError(response, html) {
  if (isAccessCodeChallengePage(html)) {
    return new Error("Infor Nexus 登录需要 Access Code：账号进入 e-Identity 验证流程。");
  }
  if (isLikelyLoginPage(html)) {
    return new Error("Infor Nexus 登录请求返回登录页，未建立会话。请检查 User ID、Password 或 Access Code 状态。");
  }
  const status = Number(response?.status || 0);
  if (status >= 400) {
    return new Error(`Infor Nexus 登录请求失败：HTTP ${status}。${stripHtmlForMessage(html).slice(0, 160)}`);
  }
  return new Error("Infor Nexus 登录请求缺少 userToken/JSESSIONID，会切换浏览器登录。");
}

function isLikelyLoginPage(html) {
  const normalized = String(html || "").toLowerCase();
  return normalized.includes("login.jsp")
    && normalized.includes("password")
    && !normalized.includes("homepage.jsp");
}

function isAccessCodeChallengePage(html) {
  const text = stripHtmlForMessage(html);
  return /Access Code/i.test(text)
    && /(e-Identity|without providing an Access Code|required to log in)/i.test(text);
}

function stripHtmlForMessage(value) {
  return String(value || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeRequestLoginError(error) {
  return String(error?.message || error || "请求登录失败")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

function resolveRequestTimeoutMs(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? Math.max(1000, Math.min(8000, parsed))
    : DEFAULT_REQUEST_TIMEOUT_MS;
}

function resolveLoginOrigin(loginUrl) {
  try {
    const parsed = new URL(loginUrl || "https://network.infornexus.com");
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "https://network.infornexus.com";
  }
}

function updateRunProgress(activeRun, patch) {
  if (!activeRun || typeof activeRun !== "object") return;
  activeRun.progress = {
    ...(activeRun.progress || {}),
    ...(patch || {}),
    updatedAt: new Date().toISOString(),
  };
}

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
