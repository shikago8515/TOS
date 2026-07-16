const FULL_TC_INV_NUMBER_PATTERN = /\b\d{1,4}(?:-\d{1,8}){3,5}\b/g;

export function resolveTcInvPdfInvoiceNumber(options = {}) {
  const inputInvoiceNumber = normalizeInvoiceText(options.fallbackInvoiceNumber);
  const sources = Array.isArray(options.sources) ? options.sources : [];
  const inputParts = splitNumericInvoiceParts(inputInvoiceNumber);

  for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
    const candidates = extractFullInvoiceNumberCandidates(sources[sourceIndex]);
    for (const candidate of candidates) {
      if (!inputInvoiceNumber) {
        return buildResolution(inputInvoiceNumber, candidate, sourceIndex);
      }
      if (candidate === inputInvoiceNumber) {
        return buildResolution(inputInvoiceNumber, inputInvoiceNumber, sourceIndex);
      }

      const candidateParts = splitNumericInvoiceParts(candidate);
      if (isExpandedVersionOfInvoice(candidateParts, inputParts)) {
        return buildResolution(inputInvoiceNumber, candidate, sourceIndex);
      }
    }
  }

  return {
    inputInvoiceNumber,
    invoiceNumber: inputInvoiceNumber,
    corrected: false,
    sourceIndex: -1,
  };
}

export function extractFullInvoiceNumberCandidates(value) {
  const normalized = normalizeInvoiceText(decodeSourceText(value));
  const matches = normalized.match(FULL_TC_INV_NUMBER_PATTERN) || [];
  return [...new Set(matches.filter((candidate) => splitNumericInvoiceParts(candidate).length >= 4))];
}

function buildResolution(inputInvoiceNumber, invoiceNumber, sourceIndex) {
  return {
    inputInvoiceNumber,
    invoiceNumber,
    corrected: Boolean(inputInvoiceNumber && invoiceNumber !== inputInvoiceNumber),
    sourceIndex,
  };
}

function isExpandedVersionOfInvoice(candidateParts, inputParts) {
  if (inputParts.length < 3 || candidateParts.length <= inputParts.length) return false;
  if (candidateParts.length < 4) return false;
  if (candidateParts[0] !== inputParts[0] || candidateParts[1] !== inputParts[1]) return false;
  if (candidateParts.at(-1) !== inputParts.at(-1)) return false;

  let inputIndex = 0;
  for (const part of candidateParts) {
    if (part === inputParts[inputIndex]) inputIndex += 1;
    if (inputIndex === inputParts.length) return true;
  }
  return false;
}

function splitNumericInvoiceParts(value) {
  const parts = String(value || "").split("-").filter(Boolean);
  return parts.length > 0 && parts.every((part) => /^\d+$/.test(part)) ? parts : [];
}

function decodeSourceText(value) {
  const text = String(value || "");
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function normalizeInvoiceText(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[‐‑‒–—−_]+/g, "-")
    .trim();
}
