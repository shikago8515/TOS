export const TICKET_OWNER_BROWSER_NAME = "chromium";
export const TICKET_OWNER_BROWSER_CHANNEL = "chrome";
export const TICKET_OWNER_BROWSER_MODE = "local";

function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function createTicketOwnerBrowserRunOptions(runOptions = {}) {
  const source = objectValue(runOptions);
  const { executablePath: _ignoredExecutablePath, ...launchOptions } = objectValue(source.launchOptions);
  const browserRunContext = objectValue(source.browserRunContext);

  return {
    ...source,
    browser: TICKET_OWNER_BROWSER_NAME,
    launchOptions: {
      ...launchOptions,
      channel: TICKET_OWNER_BROWSER_CHANNEL,
    },
    browserRunContext: {
      ...browserRunContext,
      browserMode: TICKET_OWNER_BROWSER_MODE,
    },
  };
}

export function applyTicketOwnerBrowserMetadata(activeRun, runOptions) {
  if (!activeRun || typeof activeRun !== "object") {
    return;
  }

  activeRun.browser = runOptions.browser;
  activeRun.browserChannel = TICKET_OWNER_BROWSER_CHANNEL;
  activeRun.browserMode = TICKET_OWNER_BROWSER_MODE;
  activeRun.browserRunContext = runOptions.browserRunContext;
}
