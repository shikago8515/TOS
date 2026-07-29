import { writeFile } from "node:fs/promises";
import { extendPackingListWait } from "./timing.mjs";

const PACKING_MANIFEST_PDF_WAIT_MS = extendPackingListWait(8000);
const PACKING_MANIFEST_DETAIL_REQUEST_WAIT_MS = extendPackingListWait(3000);
const PACKING_MANIFEST_RESPONSE_BODY_WAIT_MS = extendPackingListWait(6000);

export async function downloadApprovedPackingManifestPdfByDetailRequest(options) {
  const detailRequestResult = await resolvePackingManifestPdfUrlFromDetailRequest({
    context: options.context,
    detailUrl: options.detailUrl,
    referer: options.referer,
  });
  if (!detailRequestResult?.pdfUrl || !isPackingManifestDetailHtmlStronglyApproved(detailRequestResult.html)) {
    return null;
  }
  const requestFetchResult = await fetchAndSavePackingManifestPdfUrl({
    context: options.context,
    fileName: options.fileName,
    filePath: options.filePath,
    pdfUrl: detailRequestResult.pdfUrl,
    referer: detailRequestResult.detailUrl || options.detailUrl,
    source: "packing-manifest-approved-detail-request",
  });
  return requestFetchResult
    ? {
        ...requestFetchResult,
        alreadyApproved: true,
        detailUrl: detailRequestResult.detailUrl || options.detailUrl,
        detailSource: detailRequestResult.source,
        linkInfo: options.linkInfo || null,
      }
    : null;
}

export async function downloadPackingManifestPdfByDetailRequest(options) {
  const {
    context,
    detailUrl,
    fileName,
    filePath,
    linkInfo = null,
    referer = "",
  } = options;
  const detailRequestResult = await resolvePackingManifestPdfUrlFromDetailRequest({
    context,
    detailUrl,
    referer,
  });
  if (!detailRequestResult?.pdfUrl) {
    return null;
  }

  const requestFetchResult = await fetchAndSavePackingManifestPdfUrl({
    context,
    fileName,
    filePath,
    pdfUrl: detailRequestResult.pdfUrl,
    referer: detailRequestResult.detailUrl || detailUrl,
    source: "packing-manifest-detail-request",
  });
  if (!requestFetchResult) {
    return null;
  }

  return {
    ...requestFetchResult,
    detailUrl: detailRequestResult.detailUrl || detailUrl,
    detailSource: detailRequestResult.source,
    linkInfo,
  };
}

async function resolvePackingManifestPdfUrlFromDetailRequest(options) {
  const {
    context,
    detailUrl,
    referer = "",
  } = options;
  const absoluteDetailUrl = String(detailUrl || "").trim();
  if (!absoluteDetailUrl) {
    return null;
  }

  const response = await context.request.get(absoluteDetailUrl, {
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      ...(referer ? { Referer: referer } : {}),
    },
    timeout: PACKING_MANIFEST_DETAIL_REQUEST_WAIT_MS,
  }).catch(() => null);
  if (!response || !response.ok()) {
    return null;
  }

  const responseUrl = String(response.url() || absoluteDetailUrl).trim();
  if (!isSameHttpOrigin(absoluteDetailUrl, responseUrl)) {
    return null;
  }
  const html = await response.text().catch(() => "");
  const pdfUrl = extractPackingManifestPdfUrlFromDetailHtml(html, responseUrl);
  if (!pdfUrl || !isSameHttpOrigin(responseUrl, pdfUrl)) {
    return null;
  }
  return {
    detailUrl: responseUrl,
    html,
    pdfUrl,
    source: "page-resolver-html",
  };
}

export function isPackingManifestDetailHtmlStronglyApproved(html) {
  const actionableMarkup = String(html || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(?:script|style|template)\b[\s\S]*?<\/(?:script|style|template)>/gi, "");
  const hasReopen = hasActionablePackingManifestAction(actionableMarkup, "Reopen");
  const hasApprove = hasActionablePackingManifestAction(actionableMarkup, "Approve");
  const hasSigningDialog = /PasswordSignDoc|password\s*(?:sign|signature)|signature\s*password/i.test(actionableMarkup);
  return hasReopen && !hasApprove && !hasSigningDialog;
}

function hasActionablePackingManifestAction(html, action) {
  const actionPattern = new RegExp(`(?:value|title|aria-label)\\s*=\\s*["']\\s*${action}\\s*["']|>\\s*${action}\\s*<`, "i");
  const tags = String(html || "").match(/<(?:input|button|a)\b[^>]*(?:>[^<]*<\/(?:button|a)>)?/gi) || [];
  return tags.some((tag) => actionPattern.test(tag)
    && !/\s(?:disabled|hidden)(?:\s*=\s*["']?(?:true|hidden|disabled)["']?)?(?=\s|\/?>)/i.test(tag)
    && !/\btype\s*=\s*["']?hidden["']?/i.test(tag)
    && !/aria-disabled\s*=\s*["']?true["']?/i.test(tag)
    && !/style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(tag));
}

function isSameHttpOrigin(left, right) {
  try {
    const leftUrl = new URL(left);
    const rightUrl = new URL(right, leftUrl);
    return /^https?:$/.test(leftUrl.protocol)
      && /^https?:$/.test(rightUrl.protocol)
      && leftUrl.origin === rightUrl.origin;
  } catch {
    return false;
  }
}

function extractPackingManifestPdfUrlFromDetailHtml(html, baseUrl) {
  const variants = [
    String(html || ""),
    htmlDecode(String(html || "")),
    safeDecodeURIComponent(String(html || "")),
    htmlDecode(safeDecodeURIComponent(String(html || ""))),
  ].filter(Boolean);

  for (const text of variants) {
    const directUrlMatch = text.match(/PackingManifestPDF\.jsp\?[^"'<>\\\s]*/i);
    if (directUrlMatch?.[0]) {
      return new URL(cleanExtractedHref(directUrlMatch[0]), baseUrl).toString();
    }

    const documentPdfMatch = text.match(/loadDocumentPDF\s*\(\s*["']PackingManifest["']\s*,\s*["']?(\d{6,})["']?\s*\)/i);
    if (documentPdfMatch?.[1]) {
      return new URL(
        `PackingManifestPDF.jsp?key=${documentPdfMatch[1]}&OrderAssignment=&OrderAssignmentTYPE=`,
        baseUrl,
      ).toString();
    }
  }
  return "";
}

async function fetchAndSavePackingManifestPdfUrl(options) {
  const {
    context,
    fileName,
    filePath,
    pdfUrl,
    referer = "",
    source,
  } = options;
  const response = await context.request.get(pdfUrl, {
    headers: {
      Accept: "application/pdf,application/octet-stream,*/*",
      ...(referer ? { Referer: referer } : {}),
    },
    timeout: PACKING_MANIFEST_PDF_WAIT_MS,
  }).catch(() => null);
  if (!response) {
    return null;
  }
  const bodyResult = await waitForAsyncResult(
    () => response.body(),
    PACKING_MANIFEST_RESPONSE_BODY_WAIT_MS,
  );
  if (bodyResult.timedOut || bodyResult.error) {
    return null;
  }
  const buffer = Buffer.from(bodyResult.value || []);
  if (!isPdfBuffer(buffer)) {
    return null;
  }
  await writeFile(filePath, buffer);
  return {
    fileName,
    filePath,
    downloadSource: source,
    pdfUrl,
    size: buffer.length,
  };
}

function isPdfBuffer(buffer) {
  return Buffer.from(buffer || []).subarray(0, 4).toString("utf8") === "%PDF";
}

function cleanExtractedHref(value) {
  return htmlDecode(String(value || ""))
    .replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/")
    .replace(/\\"/g, "\"")
    .replace(/\\'/g, "'")
    .trim()
    .replace(/\\+$/g, "")
    .replace(/["']+$/g, "")
    .trim();
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function htmlDecode(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

async function waitForAsyncResult(operation, timeoutMs) {
  const operationResult = Promise.resolve()
    .then(operation)
    .then(
      (value) => ({ value, error: null, timedOut: false }),
      (error) => ({ value: undefined, error, timedOut: false }),
    );
  let timeoutId;
  const timeoutResult = new Promise((resolve) => {
    timeoutId = setTimeout(() => resolve({
      value: undefined,
      error: null,
      timedOut: true,
    }), Math.max(0, Number(timeoutMs) || 0));
  });
  const result = await Promise.race([operationResult, timeoutResult]);
  clearTimeout(timeoutId);
  return result;
}
