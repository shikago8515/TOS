function text(value) {
  return String(value ?? "").trim();
}

export function normalizeEmbeddedBrowserDescriptor(value = {}) {
  const descriptor = value && typeof value === "object" ? value : {};
  const sessionId = text(descriptor.sessionId || descriptor.session_id);

  return {
    sessionId,
    runId: text(descriptor.runId || descriptor.run_id),
    automationId: text(descriptor.automationId || descriptor.automation_id),
    cdpUrl: text(descriptor.cdpUrl || descriptor.cdp_url),
    partition: text(descriptor.partition),
    tabId: text(descriptor.tabId || descriptor.tab_id || (sessionId ? `browser:${sessionId}` : "")),
    url: text(descriptor.url || "about:blank"),
  };
}

export async function requestEmbeddedBrowserSession({ client, request } = {}) {
  if (client && typeof client.createBrowserSession === "function") {
    return normalizeEmbeddedBrowserDescriptor(await client.createBrowserSession(request || {}));
  }

  if (client && typeof client.create === "function") {
    return normalizeEmbeddedBrowserDescriptor(await client.create(request || {}));
  }

  throw new Error("Embedded browser client is not available.");
}
