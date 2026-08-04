const TASK_CENTER_LINK_SELECTOR = "a[href*='#taskcenter-display'], a[href*='taskcenter-display']";
const TASK_CENTER_HASH =
  "#taskcenter-display?sap-ui-app-id-hint=saas_approuter_com.sap.bpm.tc.inbox";

/**
 * Use the launchpad's real Task Center anchor first. If SAP swallows the DOM
 * click, navigate to that same href immediately instead of waiting on tile IDs.
 */
export async function openTaskCenterFromLaunchpad(page, options = {}) {
  if (isTaskCenterUrl(page.url())) {
    return { mode: "already-open", destinationUrl: page.url() };
  }

  const linkWaitTimeoutMs = boundedTimeout(options.linkWaitTimeoutMs, 3000, 5000);
  const clickNavigationWaitMs = boundedTimeout(
    options.clickNavigationWaitMs,
    1200,
    2500
  );
  const directNavigationTimeoutMs = boundedTimeout(
    options.directNavigationTimeoutMs,
    15000,
    20000
  );
  const linkMatch = await waitForTaskCenterLink(page, linkWaitTimeoutMs);
  const destinationUrl = buildTaskCenterUrl(
    page.url(),
    linkMatch?.href || ""
  );

  if (linkMatch) {
    await linkMatch.locator.evaluate((node) => node.click()).catch(() => {});
    if (await waitForTaskCenterUrl(page, clickNavigationWaitMs)) {
      return { mode: "anchor-click", destinationUrl };
    }
  }

  await page.goto(destinationUrl, {
    waitUntil: "domcontentloaded",
    timeout: directNavigationTimeoutMs,
  });
  return {
    mode: linkMatch ? "anchor-click-direct-fallback" : "direct-fallback",
    destinationUrl,
  };
}

export function buildTaskCenterUrl(currentUrl, explicitHref = "") {
  const baseUrl = new URL(String(currentUrl || "about:blank"));
  if (String(explicitHref || "").trim()) {
    return new URL(String(explicitHref).trim(), baseUrl).href;
  }
  baseUrl.hash = TASK_CENTER_HASH.slice(1);
  return baseUrl.href;
}

async function waitForTaskCenterLink(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    for (const target of listTargets(page)) {
      const links = target.locator(TASK_CENTER_LINK_SELECTOR);
      const count = await links.count().catch(() => 0);
      for (let index = 0; index < Math.min(count, 20); index += 1) {
        const locator = links.nth(index);
        if (!await locator.isVisible().catch(() => false)) continue;
        const href = await locator.getAttribute("href").catch(() => "");
        if (href) return { locator, href };
      }
    }
    await delay(100);
  } while (Date.now() < deadline);
  return null;
}

async function waitForTaskCenterUrl(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (isTaskCenterUrl(page.url())) return true;
    await delay(100);
  } while (Date.now() < deadline);
  return isTaskCenterUrl(page.url());
}

function listTargets(page) {
  const frames = typeof page.frames === "function" ? page.frames() : [];
  const mainFrame = typeof page.mainFrame === "function" ? page.mainFrame() : null;
  return [page, ...frames.filter((frame) => frame !== mainFrame)];
}

function isTaskCenterUrl(value) {
  return String(value || "").includes("taskcenter-display");
}

function boundedTimeout(value, fallback, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.round(parsed), maximum);
}

function delay(waitMs) {
  return new Promise((resolve) => setTimeout(resolve, waitMs));
}
