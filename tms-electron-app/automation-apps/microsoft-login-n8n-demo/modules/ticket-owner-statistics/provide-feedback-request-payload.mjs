import { normalizeText } from "./ticket-fields.mjs";

// Parse the extra fields shared by the two Provide Feedback request branches
// from the authenticated make-decisions OData payload. This module deliberately
// contains no browser navigation so ticket ownership remains on the six-worker
// request path.
export function extractProvideFeedbackRequestFieldsFromPayload(...sources) {
  const nodes = collectObjectNodes(sources);
  const firstByKeys = createKeyReader(nodes);
  const firstNamedValue = createNamedValueReader(nodes);
  const customerComments = collectComments(nodes);

  return {
    originalMot: firstByKeys([
      "originalMot",
      "Original MOT",
      "modeOfTransportExternal_name",
      "modeOfTransportExternalName",
      "modeOfTransportLabel",
      "modeOfTransport",
    ]),
    crd: firstByKeys([
      "crd",
      "CRD",
      "customerRequestedDate",
      "customerRequestDate",
    ]),
    podd: firstByKeys(["podd", "PODD", "purchaseOrderDeliveryDate"]),
    requestReason: firstByKeys([
      "requestReason",
      "Request Reason",
      "RequestReasonLabel",
    ]),
    requestedMot: firstByKeys([
      "requestedMot",
      "requestedMOT",
      "Requested MOT",
      "requestedModeOfTransport",
      "requestedModeOfTransport_name",
      "requestedModeOfTransportName",
      // Real ProcessRequests_Head keys used by Transport Mode Change.
      "RequestModeOfTransportationLabel",
      "RequestedPartialModeOfTransportationLabel",
    ]) || firstNamedValue(/^Requested\s+MOT$/i),
    requestedPodd: firstByKeys([
      "requestedPodd",
      "requestedPODD",
      "Requested PODD",
      "requestedPurchaseOrderDeliveryDate",
    ]) || firstNamedValue(/^Requested\s+PODD$/i),
    customerComments: customerComments || firstNamedValue(/^Customer\s+Comments?$/i),
  };
}

export function extractEarlyHoldShipmentFieldsFromRequestPayload(...sources) {
  const fields = extractProvideFeedbackRequestFieldsFromPayload(...sources);
  return {
    originalMot: fields.originalMot,
    podd: fields.podd,
    requestReason: fields.requestReason,
    requestedPodd: fields.requestedPodd,
    customerComments: fields.customerComments,
  };
}

export function extractTransportModeChangeFieldsFromRequestPayload(...sources) {
  const fields = extractProvideFeedbackRequestFieldsFromPayload(...sources);
  return {
    originalMot: fields.originalMot,
    crd: fields.crd,
    podd: fields.podd,
    requestReason: fields.requestReason,
    requestedMot: fields.requestedMot,
    customerComments: fields.customerComments,
  };
}

// SAP currently returns TRMC for Transport Mode Change. Keep the legacy codes
// because older tenants and captured fixtures used TMC/MOT variants.
export function shouldLookupProvideFeedbackComments(requestTypeCode) {
  return new Set([
    "ehsh",
    "tmc",
    "trmc",
    "mot",
    "transportmodechange",
  ]).has(normalizeKey(requestTypeCode));
}

function collectObjectNodes(sources) {
  const nodes = [];
  const seen = new Set();
  const visit = (value, depth = 0) => {
    if (value == null || typeof value !== "object" || depth > 6 || seen.has(value)) {
      return;
    }
    seen.add(value);
    nodes.push(value);
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    Object.values(value).forEach((item) => visit(item, depth + 1));
  };
  sources.forEach((source) => visit(source));
  return nodes;
}

function createKeyReader(nodes) {
  return (keys) => {
    for (const wantedKey of keys.map(normalizeKey)) {
      for (const node of nodes) {
        if (Array.isArray(node)) continue;
        for (const [key, value] of Object.entries(node)) {
          if (normalizeKey(key) !== wantedKey) continue;
          const text = primitiveText(value);
          if (text) return text;
        }
      }
    }
    return "";
  };
}

function createNamedValueReader(nodes) {
  return (labelPattern) => {
    for (const node of nodes) {
      if (!node || Array.isArray(node)) continue;
      const label = normalizeText(
        node.name || node.Name || node.label || node.Label || node.title || node.Title
      );
      if (!labelPattern.test(label)) continue;
      const value = primitiveText(
        node.value ?? node.Value ?? node.fieldValue ?? node.FieldValue ?? node.text ?? node.Text
      );
      if (value) return value;
    }
    return "";
  };
}

function collectComments(nodes) {
  const comments = [];
  const commentKeys = new Set([
    "comment",
    "commenttext",
    "customercomments",
    "customercomment",
    "feedbackcomment",
    "feedbackcomments",
    "comments",
    "commentlist",
    "listcomments",
  ]);
  const addValues = (value, depth = 0) => {
    if (value == null || depth > 4) return;
    if (typeof value !== "object") {
      const text = normalizeText(value);
      if (text && !comments.includes(text)) comments.push(text);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => addValues(item, depth + 1));
      return;
    }
    const preferred = value.commentText ?? value.CommentText
      ?? value.comment ?? value.Comment ?? value.text ?? value.Text
      ?? value.value ?? value.Value;
    if (preferred != null && typeof preferred !== "object") {
      addValues(preferred, depth + 1);
    }
  };

  for (const node of nodes) {
    if (!node || Array.isArray(node)) continue;
    for (const [key, value] of Object.entries(node)) {
      if (commentKeys.has(normalizeKey(key))) addValues(value);
    }
  }
  return comments.join(" | ");
}

function primitiveText(value) {
  if (value == null || typeof value === "object") return "";
  const text = normalizeText(value);
  return /^(?:null|undefined)$/i.test(text) ? "" : text;
}

function normalizeKey(value) {
  return String(value || "")
    .replace(/[^a-z0-9]/gi, "")
    .toLocaleLowerCase("en-US");
}
