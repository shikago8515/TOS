export async function createPackingListDispatchAutomationRequestSession(options = {}) {
  const {
    activeRun,
    browserEngines,
    config = {},
    ensureLoggedIn,
  } = options;

  const engine = browserEngines?.[config.browser] || browserEngines?.chromium;
  if (!engine) {
    throw new Error("Dispatch 自动化无法打开浏览器：未找到可用 Playwright 浏览器引擎。");
  }
  if (typeof ensureLoggedIn !== "function") {
    throw new Error("Dispatch 自动化缺少 Infor Nexus 可见浏览器登录能力。");
  }

  updateRunProgress(activeRun, {
    phase: "登录 Infor Nexus",
    message: "正在准备 Infor Nexus 可见浏览器登录会话。",
  });

  return {
    authMethod: "browser-login-fallback",
    cookieMap: {},
    loginOrigin: resolveLoginOrigin(config.loginUrl),
  };
}

function updateRunProgress(activeRun, patch) {
  if (!activeRun || typeof activeRun !== "object") return;
  activeRun.progress = {
    ...(activeRun.progress || {}),
    ...(patch || {}),
    updatedAt: new Date().toISOString(),
  };
}

function resolveLoginOrigin(loginUrl) {
  try {
    const parsed = new URL(loginUrl || "https://network.infornexus.com");
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "https://network.infornexus.com";
  }
}
