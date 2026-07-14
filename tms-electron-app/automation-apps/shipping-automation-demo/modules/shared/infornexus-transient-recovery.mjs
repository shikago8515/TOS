const RETRYABLE_HTTP_STATUS_CODES = new Set([
  408,
  425,
  429,
  500,
  502,
  503,
  504,
  520,
  521,
  522,
  523,
  524,
]);

const TRANSIENT_GATEWAY_TEXT_PATTERN = /(?:bad\s+gateway|host\s+error|error\s+code\s+(?:502|503|504|520|521|522|523|524)|cloudflare\s+ray\s+id|web\s+server\s+reported\s+a\s+bad\s+gateway|temporarily\s+unavailable|gateway\s+time-?out)/i;
const TRANSIENT_NETWORK_ERROR_PATTERN = /(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_TIMED_OUT|socket\s+hang\s+up|network.*(?:changed|failed)|connection.*(?:closed|reset|terminated)|timed?\s*out)/i;
const RETRY_DELAY_MS = [600, 1200, 2500, 5000];

export function isRetryableInforNexusHttpStatus(status) {
  return RETRYABLE_HTTP_STATUS_CODES.has(Number(status));
}

export function isTransientInforNexusGatewayText(value) {
  return TRANSIENT_GATEWAY_TEXT_PATTERN.test(String(value || ""));
}

export function extractTransientInforNexusGatewayStatus(value) {
  const text = String(value || "");
  const explicitMatch = text.match(/(?:error\s+code|http)\s*[:#-]?\s*(502|503|504|520|521|522|523|524)\b/i);
  if (explicitMatch?.[1]) {
    return Number(explicitMatch[1]);
  }
  const statusMatch = text.match(/\b(502|503|504|520|521|522|523|524)\b/);
  return statusMatch?.[1] ? Number(statusMatch[1]) : 0;
}

export function isTransientInforNexusNetworkError(error) {
  const text = [
    error?.code,
    error?.name,
    error?.message,
    error,
  ].map((item) => String(item || "")).join(" ");
  return TRANSIENT_NETWORK_ERROR_PATTERN.test(text);
}

export function isRetryableInforNexusError(error) {
  return Boolean(
    error?.retryable
    || isRetryableInforNexusHttpStatus(error?.httpStatus)
    || isTransientInforNexusGatewayText(error?.responsePreview)
    || isTransientInforNexusGatewayText(error?.message)
    || isTransientInforNexusNetworkError(error),
  );
}

export function getInforNexusRetryDelayMs(failedAttempt, randomValue = Math.random()) {
  const index = Math.max(0, Math.min(RETRY_DELAY_MS.length - 1, Number(failedAttempt || 1) - 1));
  const normalizedRandom = Math.max(0, Math.min(1, Number(randomValue) || 0));
  return RETRY_DELAY_MS[index] + Math.round(normalizedRandom * 200);
}

export async function runWithInforNexusTransientRetry(operation, options = {}) {
  const maxAttempts = Math.max(1, Number(options?.maxAttempts || 1));
  const sleep = typeof options?.sleep === "function"
    ? options.sleep
    : (timeoutMs) => new Promise((resolve) => setTimeout(resolve, timeoutMs));
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (!isRetryableInforNexusError(error) || attempt >= maxAttempts) {
        throw error;
      }

      const retryDelayMs = typeof options?.getDelayMs === "function"
        ? Number(options.getDelayMs(attempt) || 0)
        : getInforNexusRetryDelayMs(attempt);
      const retryInfo = {
        failedAttempt: attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        retryDelayMs,
        httpStatus: Number(error?.httpStatus || 0),
        error: error instanceof Error ? error.message : String(error || ""),
      };
      if (typeof options?.onRetry === "function") {
        await options.onRetry(retryInfo);
      }
      await sleep(retryDelayMs);
    }
  }

  throw lastError || new Error("Infor Nexus transient retry failed without an error.");
}
