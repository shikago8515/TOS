function normalizeQueueKey(key) {
  return String(key || "default").trim() || "default";
}

function toPositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function objectValue(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function text(value) {
  return String(value ?? "").trim();
}

export class RunQueueCancelledError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "RunQueueCancelledError";
    this.code = "RUN_QUEUE_CANCELLED";
    this.statusCode = details.statusCode || 200;
    this.details = details;
  }
}

export function createRunQueue(options = {}) {
  const defaultMaxConcurrent = toPositiveInteger(options.defaultMaxConcurrent, 1);
  const maxConcurrentByKey = options.maxConcurrentByKey && typeof options.maxConcurrentByKey === "object"
    ? options.maxConcurrentByKey
    : {};
  const queued = new Map();
  const active = new Map();
  let nextSequence = 0;

  function maxConcurrentForKey(key) {
    return toPositiveInteger(maxConcurrentByKey[key], defaultMaxConcurrent);
  }

  function activeItemsForKey(key) {
    const current = active.get(key);
    if (current) return current;
    const next = [];
    active.set(key, next);
    return next;
  }

  function queuedItemsForKey(key) {
    const current = queued.get(key);
    if (current) return current;
    const next = [];
    queued.set(key, next);
    return next;
  }

  function run(key, task, metadata = {}) {
    if (typeof task !== "function") {
      return Promise.reject(new Error("run queue task must be a function."));
    }

    const queueKey = normalizeQueueKey(key);
    const item = {
      id: `${queueKey}-${Date.now().toString(36)}-${nextSequence += 1}`,
      key: queueKey,
      metadata: metadata && typeof metadata === "object" ? { ...metadata } : {},
      queuedAt: new Date().toISOString(),
      sequence: nextSequence,
      status: "queued",
      task,
    };

    const promise = new Promise((resolve, reject) => {
      item.resolve = resolve;
      item.reject = reject;
    });

    queuedItemsForKey(queueKey).push(item);
    drain(queueKey);
    return promise;
  }

  function cancelQueuedRun(runId, options = {}) {
    const id = text(runId);
    if (!id) return null;
    return cancelQueued((item) => text(item.metadata?.runId) === id, options);
  }

  function cancelQueued(predicate, options = {}) {
    if (typeof predicate !== "function") {
      throw new Error("run queue cancel predicate must be a function.");
    }

    for (const [queueKey, items] of queued.entries()) {
      const index = items.findIndex((item) => item.status === "queued" && predicate(item));
      if (index < 0) continue;

      const [item] = items.splice(index, 1);
      const reason = text(options.reason) || "cancelled-before-start";
      item.cancelledAt = new Date().toISOString();
      item.status = "cancelled";

      const result = {
        ok: true,
        success: true,
        cancelled: true,
        queued: true,
        reason,
        runId: text(item.metadata?.runId),
        message: "Automation run was cancelled before it started.",
        runQueueItem: summarizeItem(item),
      };
      const extraResult = objectValue(options.result);
      const publicResult = { ...result, ...extraResult };

      if (Object.prototype.hasOwnProperty.call(options, "resolveValue")) {
        item.resolve(
          typeof options.resolveValue === "function"
            ? options.resolveValue(publicResult, item)
            : options.resolveValue
        );
      } else {
        item.reject(new RunQueueCancelledError(publicResult.message, publicResult));
      }

      if (items.length === 0) {
        queued.delete(queueKey);
      }
      return publicResult;
    }

    return null;
  }

  function drain(key) {
    const queueKey = normalizeQueueKey(key);
    const activeItems = activeItemsForKey(queueKey);
    const queue = queuedItemsForKey(queueKey);
    const maxConcurrent = maxConcurrentForKey(queueKey);

    while (activeItems.length < maxConcurrent && queue.length > 0) {
      const item = queue.shift();
      item.startedAt = new Date().toISOString();
      item.status = "running";
      activeItems.push(item);

      Promise.resolve()
        .then(() => item.task())
        .then((result) => {
          finishItem(queueKey, activeItems, item);
          item.resolve(result);
        })
        .catch((error) => {
          finishItem(queueKey, activeItems, item);
          item.reject(error);
        });
    }
  }

  function finishItem(key, activeItems, item) {
    if (item.status !== "running") {
      return;
    }
    const queueKey = normalizeQueueKey(key);
    const index = activeItems.indexOf(item);
    if (index >= 0) {
      activeItems.splice(index, 1);
    }
    item.finishedAt = new Date().toISOString();
    item.status = "finished";
    drain(queueKey);
  }

  function getSummary() {
    const activeItems = [];
    for (const items of active.values()) {
      activeItems.push(...items.map((item) => summarizeItem(item)));
    }

    const queuedItems = [];
    for (const items of queued.values()) {
      items.forEach((item, index) => {
        queuedItems.push(summarizeItem(item, index + 1));
      });
    }

    return {
      active: activeItems,
      activeCount: activeItems.length,
      queued: queuedItems,
      queuedCount: queuedItems.length,
      keys: Array.from(new Set([
        ...Array.from(active.keys()),
        ...Array.from(queued.keys()),
      ])).sort(),
    };
  }

  return {
    cancelQueued,
    cancelQueuedRun,
    getSummary,
    run,
  };
}

function summarizeItem(item, queuePosition = 0) {
  return {
    id: item.id,
    key: item.key,
    metadata: item.metadata,
    queuedAt: item.queuedAt,
    queuePosition,
    sequence: item.sequence,
    startedAt: item.startedAt || "",
    status: item.status,
    ...(item.cancelledAt ? { cancelledAt: item.cancelledAt } : {}),
  };
}
