export const LOCAL_BROWSER_MODE = "local";
export const EMBEDDED_BROWSER_MODE = "embedded";
export const EMBEDDED_IF_AVAILABLE_BROWSER_MODE = "embedded_if_available";

export const BROWSER_AUTOMATION_MODES = [
  LOCAL_BROWSER_MODE,
  EMBEDDED_BROWSER_MODE,
  EMBEDDED_IF_AVAILABLE_BROWSER_MODE,
];

export function normalizeBrowserMode(value, fallback = LOCAL_BROWSER_MODE) {
  const normalized = String(value || fallback || "")
    .trim()
    .toLowerCase()
    .replace(/-/g, "_");

  return BROWSER_AUTOMATION_MODES.includes(normalized) ? normalized : LOCAL_BROWSER_MODE;
}

export function isEmbeddedBrowserMode(value) {
  const mode = normalizeBrowserMode(value);
  return mode === EMBEDDED_BROWSER_MODE || mode === EMBEDDED_IF_AVAILABLE_BROWSER_MODE;
}
