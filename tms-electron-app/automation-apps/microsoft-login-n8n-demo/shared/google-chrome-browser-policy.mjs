export const GOOGLE_CHROME_BROWSER_NAME = "chromium";
export const GOOGLE_CHROME_BROWSER_CHANNEL = "chrome";
export const GOOGLE_CHROME_BROWSER_MODE = "local";

function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function createGoogleChromeLaunchOptions(launchOptions = {}) {
  const source = objectValue(launchOptions);
  const {
    channel: _ignoredChannel,
    executablePath: _ignoredExecutablePath,
    ...safeLaunchOptions
  } = source;

  return {
    ...safeLaunchOptions,
    channel: GOOGLE_CHROME_BROWSER_CHANNEL,
  };
}

export function createGoogleChromeBrowserRunOptions(runOptions = {}) {
  const source = objectValue(runOptions);
  const browserRunContext = objectValue(source.browserRunContext);

  return {
    ...source,
    browser: GOOGLE_CHROME_BROWSER_NAME,
    launchOptions: createGoogleChromeLaunchOptions(source.launchOptions),
    browserRunContext: {
      ...browserRunContext,
      browserMode: GOOGLE_CHROME_BROWSER_MODE,
    },
  };
}

export function applyGoogleChromeBrowserMetadata(activeRun, runOptions = {}) {
  if (!activeRun || typeof activeRun !== "object") {
    return;
  }

  const normalized = createGoogleChromeBrowserRunOptions(runOptions);
  activeRun.browser = normalized.browser;
  activeRun.browserChannel = GOOGLE_CHROME_BROWSER_CHANNEL;
  activeRun.browserMode = GOOGLE_CHROME_BROWSER_MODE;
  activeRun.browserRunContext = normalized.browserRunContext;
}
