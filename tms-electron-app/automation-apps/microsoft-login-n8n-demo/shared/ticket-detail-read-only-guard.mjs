const FORBIDDEN_DETAIL_ACTION_PATTERN = /^(?:release|unrelease|reject|approve|proceed(?:\s+with\s+request)?|submit|complete|confirm|save|cancel|ok|claim|\u91ca\u653e|\u53d6\u6d88\u91ca\u653e|\u62d2\u7edd|\u6279\u51c6|\u901a\u8fc7|\u7ee7\u7eed|\u63d0\u4ea4|\u5b8c\u6210|\u786e\u5b9a|\u4fdd\u5b58|\u53d6\u6d88|\u9886\u53d6)(?:\b|\s|$)/i;

export function normalizeTicketDetailActionLabel(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isForbiddenTicketDetailActionLabel(value) {
  return FORBIDDEN_DETAIL_ACTION_PATTERN.test(normalizeTicketDetailActionLabel(value));
}

export function isForbiddenTicketDetailControlDescriptor(descriptor = {}) {
  if (descriptor.inBottomActionArea === true) return true;
  return [
    descriptor.text,
    descriptor.ariaLabel,
    descriptor.title,
    descriptor.value,
    descriptor.name,
    descriptor.id,
    descriptor.dataAction,
  ].some(isForbiddenTicketDetailActionLabel);
}

export function isSafeTicketDetailExpansionDescriptor(descriptor = {}) {
  if (isForbiddenTicketDetailControlDescriptor(descriptor)) return false;
  const id = normalizeTicketDetailActionLabel(descriptor.id);
  const label = normalizeTicketDetailActionLabel(
    descriptor.text || descriptor.ariaLabel || descriptor.title || descriptor.value
  ).toLocaleLowerCase("en-US");
  return /--seeMore(?:$|-)/i.test(id) && label === "show more";
}

export function assertSafeTicketDetailExpansionDescriptor(descriptor = {}) {
  if (!isSafeTicketDetailExpansionDescriptor(descriptor)) {
    throw new Error(
      `Read-only guard rejected a non-expansion control: ${JSON.stringify(descriptor)}`
    );
  }
  return descriptor;
}

function installReadOnlyGuardInDocument() {
  if (globalThis.__tosTicketDetailReadOnlyGuardState?.installed) return;

  const normalize = (value) => String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const forbidden = /^(?:release|unrelease|reject|approve|proceed(?:\s+with\s+request)?|submit|complete|confirm|save|cancel|ok|claim|\u91ca\u653e|\u53d6\u6d88\u91ca\u653e|\u62d2\u7edd|\u6279\u51c6|\u901a\u8fc7|\u7ee7\u7eed|\u63d0\u4ea4|\u5b8c\u6210|\u786e\u5b9a|\u4fdd\u5b58|\u53d6\u6d88|\u9886\u53d6)(?:\b|\s|$)/i;
  const state = {
    installed: true,
    installedAt: new Date().toISOString(),
    blockedCount: 0,
    blocked: [],
  };
  globalThis.__tosTicketDetailReadOnlyGuardState = state;

  const describe = (control) => ({
    id: normalize(control?.id),
    text: normalize(control?.innerText || control?.textContent),
    ariaLabel: normalize(control?.getAttribute?.("aria-label")),
    title: normalize(control?.getAttribute?.("title")),
    value: normalize(control?.value || control?.getAttribute?.("value")),
    name: normalize(control?.getAttribute?.("name")),
    dataAction: normalize(
      control?.getAttribute?.("data-action") || control?.getAttribute?.("data-sap-action")
    ),
  });
  const isBottomActionControl = (control) => {
    if (!control?.closest) return false;
    return Boolean(control.closest([
      ".sapMPageFooter",
      ".sapMFooter-CTX",
      "footer",
      "[id*='footer']",
      "[id*='Footer']",
      "[class*='footer']",
      "[class*='Footer']",
    ].join(",")));
  };
  const shouldBlock = (control) => {
    const descriptor = describe(control);
    return {
      block: isBottomActionControl(control) || Object.values(descriptor).some((value) => forbidden.test(value)),
      descriptor,
    };
  };
  const record = (kind, descriptor) => {
    state.blockedCount += 1;
    state.blocked.push({ kind, ...descriptor, at: new Date().toISOString() });
    state.blocked = state.blocked.slice(-20);
  };
  const controlFromEvent = (event) => {
    const target = event?.target?.nodeType === Node.TEXT_NODE
      ? event.target.parentElement
      : event?.target;
    return target?.closest?.("button,[role='button'],input[type='submit'],input[type='button'],a") || null;
  };

  document.addEventListener("click", (event) => {
    const control = controlFromEvent(event);
    if (!control) return;
    const decision = shouldBlock(control);
    if (!decision.block) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    record("click", decision.descriptor);
  }, true);
  document.addEventListener("submit", (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    record("submit", describe(event.submitter || event.target));
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const control = controlFromEvent(event);
    if (!control) return;
    const decision = shouldBlock(control);
    if (!decision.block) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    record("keyboard", decision.descriptor);
  }, true);
}

export async function installTicketDetailReadOnlyGuard(page) {
  if (!page) throw new Error("Ticket detail page is unavailable for read-only protection.");
  await page.addInitScript?.(installReadOnlyGuardInDocument).catch(() => {});
  const frames = typeof page.frames === "function" ? page.frames() : [page];
  await Promise.all(frames.map(async (frame) => {
    await frame.evaluate(installReadOnlyGuardInDocument).catch(() => {});
  }));
}

export async function readTicketDetailReadOnlyAudit(page) {
  const frames = typeof page?.frames === "function" ? page.frames() : [page];
  const audits = [];
  for (const frame of frames) {
    const audit = await frame.evaluate(() => {
      const state = globalThis.__tosTicketDetailReadOnlyGuardState;
      return state ? {
        installed: state.installed === true,
        installedAt: state.installedAt || "",
        blockedCount: Number(state.blockedCount || 0),
        blocked: Array.isArray(state.blocked) ? state.blocked.slice(-20) : [],
      } : null;
    }).catch(() => null);
    if (audit) audits.push(audit);
  }
  return {
    installedFrameCount: audits.filter((item) => item.installed).length,
    blockedCount: audits.reduce((sum, item) => sum + item.blockedCount, 0),
    blocked: audits.flatMap((item) => item.blocked).slice(-20),
  };
}
