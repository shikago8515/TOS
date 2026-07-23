const CHECKPOINT_ROUTE_PREFIX = "/api/automation/dispatch-automation/pdf-summary/batches";

export function normalizeSampleCheckpointConfig(body = {}) {
  const rawCheckpoint = body?.checkpoint && typeof body.checkpoint === "object"
    ? body.checkpoint
    : {};
  const batchId = String(body?.batchId || rawCheckpoint.batchId || "").trim();
  const backendBaseUrl = normalizeLoopbackBackendBaseUrl(
    body?.backendBaseUrl || rawCheckpoint.backendBaseUrl,
  );
  return {
    enabled: body?.checkpointEnabled !== false && Boolean(batchId && backendBaseUrl),
    backendBaseUrl,
    batchId,
    attemptId: String(body?.attemptId || rawCheckpoint.attemptId || "").trim(),
    runId: String(body?.backendRunId || rawCheckpoint.runId || "").trim(),
    mode: normalizeMode(body?.resumeMode || rawCheckpoint.mode),
  };
}

export function createSampleCheckpointClient(config = {}, deps = {}) {
  const enabled = Boolean(
    config?.enabled
      && config?.backendBaseUrl
      && config?.batchId,
  );
  const endpoint = enabled
    ? `${String(config.backendBaseUrl).replace(/\/+$/, "")}${CHECKPOINT_ROUTE_PREFIX}/${encodeURIComponent(config.batchId)}/checkpoint`
    : "";
  const interruptEndpoint = enabled
    ? `${String(config.backendBaseUrl).replace(/\/+$/, "")}${CHECKPOINT_ROUTE_PREFIX}/${encodeURIComponent(config.batchId)}/interrupt`
    : "";

  const post = async (url, payload, label) => {
    if (!enabled) return false;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const responseText = await response.text().catch(() => "");
        throw new Error(`${label} HTTP ${response.status}: ${responseText.slice(0, 300)}`);
      }
      return true;
    } catch (error) {
      deps.log?.("Sample automation checkpoint persistence failed.", {
        batchId: config.batchId,
        attemptId: config.attemptId,
        label,
        message: error instanceof Error ? error.message : String(error || ""),
      });
      return false;
    }
  };

  return {
    enabled,
    async start(message = "样品自动化开始执行。") {
      return post(endpoint, buildPayload(config, {
        status: "running",
        message,
      }), "checkpoint-start");
    },
    async writeItem(itemResult, message = "样品自动化已保存单行检查点。") {
      return post(endpoint, buildPayload(config, {
        status: "running",
        message,
        itemResult,
      }), "checkpoint-item");
    },
    async finalize(result) {
      const status = resolveFinalStatus(result);
      return post(endpoint, buildPayload(config, {
        status,
        message: String(result?.message || (status === "success" ? "样品自动化执行完成。" : "样品自动化执行未全部完成。")),
        result,
      }), "checkpoint-final");
    },
    async interrupt(message = "样品自动化浏览器会话已中断。") {
      return post(interruptEndpoint, {
        runId: config.runId || "",
        attemptId: config.attemptId || "",
        message,
      }, "checkpoint-interrupt");
    },
  };
}

export function normalizeLoopbackBackendBaseUrl(value) {
  const rawValue = String(value || "").trim().replace(/\/+$/, "");
  if (!rawValue) return "";
  try {
    const parsed = new URL(rawValue);
    const hostname = String(parsed.hostname || "").toLowerCase();
    const loopback = hostname === "localhost"
      || hostname === "::1"
      || hostname === "[::1]"
      || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    if (!loopback || !["http:", "https:"].includes(parsed.protocol)) return "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function buildPayload(config, input = {}) {
  return {
    runId: config.runId || "",
    attemptId: config.attemptId || "",
    mode: config.mode || "new",
    status: input.status || "running",
    message: input.message || "",
    checkpoint: input.checkpoint || {},
    itemResult: input.itemResult || null,
    result: input.result || null,
  };
}

function normalizeMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  return ["new", "restart", "continue", "retry-failed"].includes(mode) ? mode : "new";
}

function resolveFinalStatus(result) {
  if (result?.ok) return "success";
  const completed = Number(result?.completedPoCount || 0);
  const failed = Number(result?.failedPoCount || 0)
    + Number(result?.failedCreateShipmentCount || 0);
  return completed > 0 && failed > 0 ? "partial" : "failed";
}
