// SAP's authenticated OData chain can legitimately exceed 30 seconds for
// multi-entity A/D/F lookups. Keep a bounded deadline, but do not turn normal
// service latency into a failed Ticket while the six request workers continue.
export const DEFAULT_TICKET_OWNER_LOOKUP_TIMEOUT_MS = 120000;
export const TICKET_OWNER_LOOKUP_TIMEOUT_CODE = "TICKET_OWNER_LOOKUP_TIMEOUT";

export function createTicketOwnerLookupDeadlinePage(page, options = {}) {
  if (!page || typeof page.evaluate !== "function") {
    return page;
  }

  const timeoutMs = normalizeTimeoutMs(options.timeoutMs);
  const taskLabel = String(options.taskLabel || "current ticket").trim() || "current ticket";
  const deadlineAt = Date.now() + timeoutMs;

  return new Proxy(page, {
    get(target, property) {
      if (property === "__tosTicketOwnerLookupRemainingMs") {
        return Math.max(0, deadlineAt - Date.now());
      }

      if (property === "__tosTicketOwnerLookupTimeoutMs") {
        return timeoutMs;
      }

      if (property === "evaluate") {
        return async (...args) => {
          const remainingMs = deadlineAt - Date.now();
          if (remainingMs <= 0) {
            throw createTicketOwnerLookupTimeoutError(taskLabel, timeoutMs);
          }

          let timer = null;
          try {
            return await Promise.race([
              target.evaluate(...args),
              new Promise((_, reject) => {
                timer = setTimeout(() => {
                  reject(createTicketOwnerLookupTimeoutError(taskLabel, timeoutMs));
                }, remainingMs);
              }),
            ]);
          } finally {
            if (timer) {
              clearTimeout(timer);
            }
          }
        };
      }

      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function createTicketOwnerLookupTimeoutError(taskLabel, timeoutMs) {
  const seconds = Math.max(1, Math.ceil(normalizeTimeoutMs(timeoutMs) / 1000));
  const error = new Error(
    `${taskLabel} 请求数据超过 ${seconds} 秒，已记录失败并继续后续工单。`
  );
  error.name = "TicketOwnerLookupTimeoutError";
  error.code = TICKET_OWNER_LOOKUP_TIMEOUT_CODE;
  return error;
}

export function isTicketOwnerLookupTimeout(error) {
  return Boolean(
    error
    && (
      error.code === TICKET_OWNER_LOOKUP_TIMEOUT_CODE
      || error.name === "TicketOwnerLookupTimeoutError"
    )
  );
}

function normalizeTimeoutMs(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.max(1, Math.floor(parsed))
    : DEFAULT_TICKET_OWNER_LOOKUP_TIMEOUT_MS;
}
