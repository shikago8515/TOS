const DEFAULT_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const DEFAULT_RPC_ACCEPT = "application/json,text/javascript,*/*;q=0.01";

export function applyInforNexusFormOverrides(fields = [], overrides = {}) {
  const normalizedOverrides = new Map(Object.entries(overrides || {}).map(([name, value]) => [
    String(name),
    Array.isArray(value) ? value.map((item) => String(item ?? "")) : [String(value ?? "")],
  ]));
  const result = [];
  const writtenOverrides = new Set();

  for (const field of fields || []) {
    const name = String(field?.name || "");
    if (!name) continue;
    if (normalizedOverrides.has(name)) {
      if (!writtenOverrides.has(name)) {
        for (const value of normalizedOverrides.get(name)) result.push({ name, value });
        writtenOverrides.add(name);
      }
      continue;
    }
    result.push({ name, value: String(field?.value ?? "") });
  }

  for (const [name, values] of normalizedOverrides) {
    if (writtenOverrides.has(name)) continue;
    for (const value of values) result.push({ name, value });
  }
  return result;
}

export function encodeInforNexusFormFields(fields = []) {
  const params = new URLSearchParams();
  for (const field of fields || []) {
    const name = String(field?.name || "");
    if (!name) continue;
    params.append(name, String(field?.value ?? ""));
  }
  return params.toString();
}

export function createInforNexusRequestSession(options = {}) {
  const {
    context,
    log = () => {},
    page,
    requestTimeoutMs = 45000,
  } = options;
  if (!context?.request || !page?.evaluate) {
    throw new Error("Infor Nexus request session requires a Playwright browser context and parser page.");
  }

  let referer = "https://network.infornexus.com/";
  const trace = [];

  const request = async (method, url, requestOptions = {}) => {
    const targetUrl = new URL(String(url || ""), referer).toString();
    const target = new URL(targetUrl);
    if (target.hostname !== "network.infornexus.com") {
      throw new Error(`Request mode refused non-Infor Nexus URL: ${targetUrl}`);
    }
    const requestHeaders = {
      Accept: requestOptions.accept || DEFAULT_ACCEPT,
      Referer: requestOptions.referer || referer,
      ...(method !== "GET" && method !== "HEAD" ? { Origin: target.origin } : {}),
      ...(requestOptions.headers || {}),
    };
    const startedAt = Date.now();
    const response = await context.request.fetch(targetUrl, {
      data: requestOptions.body,
      failOnStatusCode: false,
      headers: requestHeaders,
      maxRedirects: 20,
      method,
      timeout: requestTimeoutMs,
    });
    const body = requestOptions.responseType === "buffer"
      ? await response.body()
      : await response.text();
    const result = {
      body,
      durationMs: Date.now() - startedAt,
      headers: response.headers(),
      method,
      ok: response.ok(),
      status: response.status(),
      url: response.url(),
    };
    trace.push({
      durationMs: result.durationMs,
      method,
      path: `${new URL(result.url).pathname}${new URL(result.url).search}`,
      status: result.status,
    });
    referer = result.url || targetUrl;
    await response.dispose?.().catch(() => {});
    if (!result.ok && requestOptions.throwOnHttpError !== false) {
      throw new Error(`Infor Nexus request ${method} ${target.pathname} returned HTTP ${result.status}.`);
    }
    return result;
  };

  return {
    get referer() {
      return referer;
    },
    trace,
    async get(url, requestOptions = {}) {
      return request("GET", url, requestOptions);
    },
    async getBinary(url, requestOptions = {}) {
      return request("GET", url, {
        ...requestOptions,
        responseType: "buffer",
      });
    },
    async postForm(url, fields, requestOptions = {}) {
      return request("POST", url, {
        ...requestOptions,
        body: encodeInforNexusFormFields(fields),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          ...(requestOptions.headers || {}),
        },
      });
    },
    async postRpc(methodName, payload, sToken, requestOptions = {}) {
      const response = await request("POST", "/remotes/ajax.bridge", {
        ...requestOptions,
        accept: DEFAULT_RPC_ACCEPT,
        body: encodeInforNexusFormFields([
          { name: "m", value: methodName },
          { name: "p", value: JSON.stringify(payload) },
          { name: "sToken", value: sToken },
        ]),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          ...(requestOptions.headers || {}),
        },
      });
      let value;
      try {
        value = JSON.parse(response.body);
      } catch (error) {
        throw new Error(`Infor Nexus RPC ${methodName} returned invalid JSON: ${error.message}`);
      }
      return { ...response, value };
    },
    async parseDocument(html, sourceUrl = referer) {
      return page.evaluate(({ htmlText, pageUrl }) => {
        const documentNode = new DOMParser().parseFromString(htmlText, "text/html");
        const resolve = (value) => {
          try { return new URL(String(value || ""), pageUrl).toString(); } catch { return String(value || ""); }
        };
        const visibleText = (value) => String(value || "").replace(/\s+/g, " ").trim();
        const successfulFields = (form) => {
          const result = [];
          for (const element of [...(form?.elements || [])]) {
            const name = String(element.name || "");
            if (!name || element.disabled) continue;
            const type = String(element.type || "").toLowerCase();
            if (["button", "submit", "reset", "file", "image"].includes(type)) continue;
            if (["checkbox", "radio"].includes(type) && !element.checked) continue;
            if (element.tagName === "SELECT" && element.multiple) {
              for (const option of [...element.options].filter((item) => item.selected)) {
                result.push({ name, value: option.value });
              }
              continue;
            }
            result.push({ name, value: element.value ?? "" });
          }
          return result;
        };
        const form = documentNode.forms.namedItem("tradecardForm") || documentNode.querySelector("form");
        const validationErrors = [...documentNode.querySelectorAll("table.reviewtablebordercolor tr")]
          .map((row) => [...row.querySelectorAll("th,td")].map((cell) => visibleText(cell.textContent)))
          .filter((cells) => cells.length >= 2 && /^\d+$/.test(cells[0]) && cells[1])
          .map((cells) => cells.slice(1).join(" "));
        const warnings = [...documentNode.querySelectorAll("table")]
          .filter((table) => /review the following warning/i.test(visibleText(table.textContent)))
          .flatMap((table) => [...table.querySelectorAll("tr")])
          .map((row) => visibleText(row.textContent).replace(/^\d+\s*[:.)-]?\s*/, ""))
          .filter((text) => text && !/review the following warning/i.test(text));
        const pageErrors = [...documentNode.querySelectorAll(".error, .errors, .errorMessage, .validation-error, [role='alert']")]
          .map((node) => visibleText(node.textContent))
          .filter(Boolean);
        const links = [...documentNode.querySelectorAll("a")].map((link) => ({
          href: resolve(link.getAttribute("href") || ""),
          rawHref: link.getAttribute("href") || "",
          text: visibleText(link.textContent),
        }));
        const scripts = [...documentNode.querySelectorAll("script[src]")].map((script) => ({
          src: resolve(script.getAttribute("src") || ""),
          rawSrc: script.getAttribute("src") || "",
        }));
        const controls = [...documentNode.querySelectorAll("input,button,select,textarea")].map((element) => ({
          name: element.name || "",
          type: element.type || element.tagName.toLowerCase(),
          value: /password|token/i.test(element.name || "") ? "[REDACTED]" : (element.value || ""),
          text: visibleText(element.textContent),
        }));
        const hiddenValues = {};
        for (const input of [...documentNode.querySelectorAll('input[type="hidden"][name]')]) {
          hiddenValues[input.name] = /password|token/i.test(input.name) ? "[REDACTED]" : input.value;
        }
        return {
          controls,
          feedback: { pageErrors, validationErrors, warnings },
          form: form ? {
            action: resolve(form.getAttribute("action") || pageUrl),
            fields: successfulFields(form),
            method: String(form.method || "get").toUpperCase(),
            name: form.name || "",
          } : null,
          hiddenValues,
          htmlTitle: visibleText(documentNode.title),
          links,
          scripts,
          text: visibleText(documentNode.body?.textContent || "").slice(0, 200000),
        };
      }, { htmlText: String(html || ""), pageUrl: sourceUrl });
    },
    async submitTradecardForm(documentResponse, overrides = {}, requestOptions = {}) {
      const parsed = await this.parseDocument(documentResponse.body, documentResponse.url);
      if (!parsed.form) throw new Error(`Infor Nexus page ${documentResponse.url} did not contain a form.`);
      const fields = applyInforNexusFormOverrides(parsed.form.fields, overrides);
      return this.postForm(parsed.form.action, fields, {
        ...requestOptions,
        referer: documentResponse.url,
      });
    },
    logTrace(label = "Infor Nexus request mode trace") {
      log(label, { requestCount: trace.length, trace });
    },
  };
}
