import {
  applyGoogleChromeBrowserMetadata,
  createGoogleChromeBrowserRunOptions,
  GOOGLE_CHROME_BROWSER_CHANNEL,
  GOOGLE_CHROME_BROWSER_MODE,
  GOOGLE_CHROME_BROWSER_NAME,
} from "../../shared/google-chrome-browser-policy.mjs";

export const TICKET_OWNER_BROWSER_NAME = GOOGLE_CHROME_BROWSER_NAME;
export const TICKET_OWNER_BROWSER_CHANNEL = GOOGLE_CHROME_BROWSER_CHANNEL;
export const TICKET_OWNER_BROWSER_MODE = GOOGLE_CHROME_BROWSER_MODE;

export function createTicketOwnerBrowserRunOptions(runOptions = {}) {
  return createGoogleChromeBrowserRunOptions(runOptions);
}

export function applyTicketOwnerBrowserMetadata(activeRun, runOptions) {
  applyGoogleChromeBrowserMetadata(activeRun, runOptions);
}
