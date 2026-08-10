import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const INFOR_NEXUS_HOST = "network.infornexus.com";
const REDACTED_VALUE = "[REDACTED]";
const SENSITIVE_NAME_PATTERN = /(?:authorization|cookie|credential|password|secret|session|token)/i;

export function isInforNexusRequestContractCaptureEnabled(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    return ["1", "true", "yes", "y", "on"].includes(value.trim().toLowerCase());
  }
  return false;
}

export function sanitizeRequestContractHeaders(headers = {}) {
  return Object.fromEntries(Object.entries(headers || {}).map(([name, value]) => [
    String(name || "").toLowerCase(),
    SENSITIVE_NAME_PATTERN.test(String(name || "")) ? REDACTED_VALUE : String(value ?? ""),
  ]));
}

export function sanitizeRequestContractUrl(value) {
  const raw = String(value || "");
  try {
    const url = new URL(raw);
    for (const name of [...url.searchParams.keys()]) {
      if (SENSITIVE_NAME_PATTERN.test(name)) {
        url.searchParams.set(name, REDACTED_VALUE);
      }
    }
    return url.toString();
  } catch {
    return raw;
  }
}

export function summarizeRequestContractPostData(postData, contentType = "") {
  const raw = String(postData || "");
  if (!raw) {
    return { fieldCount: 0, fields: [], format: "none" };
  }

  if (/application\/x-www-form-urlencoded/i.test(contentType)) {
    const params = new URLSearchParams(raw);
    const fields = [];
    for (const [name, value] of params.entries()) {
      fields.push({
        name,
        value: SENSITIVE_NAME_PATTERN.test(name) ? REDACTED_VALUE : value,
      });
    }
    return {
      fieldCount: fields.length,
      fields,
      format: "application/x-www-form-urlencoded",
    };
  }

  return {
    byteLength: Buffer.byteLength(raw),
    fieldCount: 0,
    fields: [],
    format: contentType || "unknown",
  };
}

export function sanitizeRequestContractResponseBody(value) {
  const visit = (current, key = "") => {
    if (SENSITIVE_NAME_PATTERN.test(key)) return REDACTED_VALUE;
    if (Array.isArray(current)) return current.map((item) => visit(item));
    if (current && typeof current === "object") {
      return Object.fromEntries(Object.entries(current).map(([name, item]) => [name, visit(item, name)]));
    }
    return current;
  };

  const raw = String(value || "");
  if (!raw) return null;
  try {
    return {
      format: "json",
      value: visit(JSON.parse(raw)),
    };
  } catch {
    return {
      format: "text",
      value: raw.slice(0, 2_000_000),
    };
  }
}

export function createInforNexusRequestContractRecorder(options = {}) {
  const {
    artifactsDir = "",
    enabled = false,
    log = () => {},
    page = null,
    runId = "run",
    scope = "infornexus",
  } = options;
  const active = isInforNexusRequestContractCaptureEnabled(enabled) && page?.on;
  const safeRunId = sanitizeFileSegment(runId, "run");
  const safeScope = sanitizeFileSegment(scope, "infornexus");
  const artifactPath = active && artifactsDir
    ? path.join(artifactsDir, `${safeRunId}-${safeScope}-request-contract.json`)
    : "";
  const records = [];
  const requestIndexes = new WeakMap();
  const pendingResponseCaptures = new Set();
  let stopped = false;

  const onRequest = (request) => {
    try {
      const rawUrl = request.url();
      const url = new URL(rawUrl);
      if (url.hostname !== INFOR_NEXUS_HOST) return;
      const headers = typeof request.headers === "function" ? request.headers() : {};
      const contentType = headers?.["content-type"] || headers?.["Content-Type"] || "";
      const entry = {
        index: records.length + 1,
        startedAt: new Date().toISOString(),
        method: request.method(),
        url: sanitizeRequestContractUrl(rawUrl),
        path: `${url.pathname}${url.search}`,
        resourceType: typeof request.resourceType === "function" ? request.resourceType() : "",
        isNavigationRequest: typeof request.isNavigationRequest === "function"
          ? request.isNavigationRequest()
          : false,
        requestHeaders: sanitizeRequestContractHeaders(headers),
        postData: summarizeRequestContractPostData(
          typeof request.postData === "function" ? request.postData() : "",
          contentType,
        ),
        response: null,
      };
      requestIndexes.set(request, records.length);
      records.push(entry);
    } catch (error) {
      log("Infor Nexus request contract capture skipped one request.", {
        error: error instanceof Error ? error.message : String(error || ""),
      });
    }
  };

  const captureResponse = async (response) => {
    try {
      const request = response.request();
      const index = requestIndexes.get(request);
      if (!Number.isInteger(index) || !records[index]) return;
      records[index].response = {
        finishedAt: new Date().toISOString(),
        status: response.status(),
        statusText: response.statusText(),
        headers: sanitizeRequestContractHeaders(response.headers()),
        url: sanitizeRequestContractUrl(response.url()),
      };
      const responseUrl = new URL(response.url());
      if (responseUrl.pathname === "/remotes/ajax.bridge") {
        const bodyText = await response.text().catch(() => "");
        records[index].response.body = sanitizeRequestContractResponseBody(bodyText);
      }
    } catch (error) {
      log("Infor Nexus request contract capture skipped one response.", {
        error: error instanceof Error ? error.message : String(error || ""),
      });
    }
  };
  const onResponse = (response) => {
    const task = captureResponse(response);
    pendingResponseCaptures.add(task);
    task.finally(() => pendingResponseCaptures.delete(task));
  };

  if (active) {
    page.on("request", onRequest);
    page.on("response", onResponse);
  }

  return {
    artifactPath,
    enabled: Boolean(active),
    records,
    async stop() {
      if (stopped) return artifactPath;
      stopped = true;
      if (!active) return "";
      page.off?.("request", onRequest);
      page.off?.("response", onResponse);
      await Promise.allSettled([...pendingResponseCaptures]);
      if (!artifactPath) return "";
      await mkdir(path.dirname(artifactPath), { recursive: true });
      await writeFile(artifactPath, `${JSON.stringify({
        generatedAt: new Date().toISOString(),
        host: INFOR_NEXUS_HOST,
        scope,
        runId,
        requestCount: records.length,
        records,
      }, null, 2)}\n`, "utf8");
      return artifactPath;
    },
  };
}

function sanitizeFileSegment(value, fallback) {
  return String(value || fallback)
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120) || fallback;
}
