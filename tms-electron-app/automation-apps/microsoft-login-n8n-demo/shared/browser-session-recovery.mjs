export function isBrowserTargetClosedError(error) {
  const text = `${error?.name || ""} ${error?.message || error || ""}`.toLowerCase();
  return (
    text.includes("target page, context or browser has been closed") ||
    text.includes("target page was closed") ||
    text.includes("page has been closed") ||
    text.includes("browser page closed") ||
    text.includes("browser page has been closed") ||
    text.includes("page closed during") ||
    text.includes("context has been closed") ||
    text.includes("browser has been closed") ||
    text.includes("browser closed")
  );
}

export async function recoverAuthenticatedBrowserSession({
  engine,
  browser,
  context,
  page,
  browserLaunchOptions,
  storageState,
  startUrl,
  navigationTimeoutMs,
}) {
  const reusablePage = findReusablePage(context, page);
  if (isBrowserConnected(browser) && context) {
    try {
      const recoveredPage = reusablePage || await context.newPage();
      configurePageTimeouts(recoveredPage, navigationTimeoutMs);
      await restorePageUrl(recoveredPage, startUrl, navigationTimeoutMs);
      await recoveredPage.bringToFront().catch(() => {});
      return {
        browser,
        context,
        page: recoveredPage,
        mode: reusablePage ? "existing-page" : "existing-context",
      };
    } catch (_error) {
      // The context may report as connected briefly after the last page or browser exits.
    }
  }

  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});

  const recoveredBrowser = await engine.launch(browserLaunchOptions);
  const recoveredContext = await recoveredBrowser.newContext({
    viewport: null,
    ...(storageState ? { storageState } : {}),
  });
  const recoveredPage = await recoveredContext.newPage();
  configurePageTimeouts(recoveredPage, navigationTimeoutMs);
  await restorePageUrl(recoveredPage, startUrl, navigationTimeoutMs);
  await recoveredPage.bringToFront().catch(() => {});
  return {
    browser: recoveredBrowser,
    context: recoveredContext,
    page: recoveredPage,
    mode: "relaunched-browser",
  };
}

function findReusablePage(context, failedPage) {
  try {
    const pages = context?.pages?.() || [];
    const reusablePages = pages.filter(
      (candidate) => candidate !== failedPage && !candidate.isClosed()
    );
    return reusablePages[reusablePages.length - 1] || null;
  } catch {
    return null;
  }
}

function isBrowserConnected(browser) {
  try {
    return Boolean(browser?.isConnected?.());
  } catch {
    return false;
  }
}

function configurePageTimeouts(page, timeoutMs) {
  page.setDefaultTimeout(timeoutMs);
  page.setDefaultNavigationTimeout(timeoutMs);
}

async function restorePageUrl(page, startUrl, timeoutMs) {
  const targetUrl = String(startUrl || "").trim();
  if (!targetUrl || page.url() === targetUrl) {
    return;
  }
  await page.goto(targetUrl, {
    waitUntil: "domcontentloaded",
    timeout: timeoutMs,
  });
}
