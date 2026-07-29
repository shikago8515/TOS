export const PACKING_LIST_WAIT_EXTENSION_MS = 1000;

export function extendPackingListWait(timeoutMs) {
  const normalizedTimeoutMs = Number(timeoutMs);
  const baseTimeoutMs = Number.isFinite(normalizedTimeoutMs)
    ? Math.max(0, normalizedTimeoutMs)
    : 0;
  return baseTimeoutMs + PACKING_LIST_WAIT_EXTENSION_MS;
}
