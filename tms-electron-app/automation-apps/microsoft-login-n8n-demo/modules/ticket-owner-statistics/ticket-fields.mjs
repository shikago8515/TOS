export const TICKET_OWNER_COLUMNS = [
  "Case Number",
  "Task Type",
  "Request",
  "PO Number",
  "Working Number",
  "Factory",
  "Merch",
  "Original MOT",
  "CRD",
  "PODD",
  "Request Reason",
  "Requested MOT",
  "Requested PODD",
  "Customer Comments",
];

export const EXCLUDED_TASK_TYPE = "Initiate Cancellation Request";

export const TASK_TYPE_BRANCHES = {
  provideFeedback: {
    id: "A",
    title: "Provide Feedback",
    description: "Provide Feedback: collect PO, Working Number, and Early/Hold fields through the authenticated request/OData batch.",
  },
  reviewMain: {
    id: "B",
    title: "Review Main Ticket Resolution",
    description: "Review Main Ticket Resolution: reuse the shared authenticated multi-PO OData collection and map its PO item attribute fields.",
  },
  releaseLookup: {
    id: "C",
    title: "Release / Unrelease lookup",
    description: "Review Sub-Ticket Resolution: collect PO Number from the ticket and only supplement Factory/Working Number from an uploaded Release / Unrelease workbook.",
  },
  handleRequest: {
    id: "D",
    title: "Handle Request",
    description: "Handle Request: keep the normalized Case Number, map Request Area to Request, and collect the actual PO Number from the request data or PO table.",
  },
  proceedWithRequest: {
    id: "F",
    title: "Proceed with Request",
    description: "Proceed with Request: collect Request, Case Number, PO Number, Factory, and Working Number through the same Task Center request/OData batch as A/C/D.",
  },
  updateSystemAndProceedWithRequest: {
    id: "G",
    title: "Update System and Proceed with Request",
    description: "Update System and Proceed with Request: collect Request, Case Number, PO Number, Factory, and Working Number through the same Task Center request/OData batch as A/C/D/F.",
  },
  provideInformation: {
    id: "H",
    title: "Provide Information",
    description: "Provide Information: strip the Case Number label, map Request Area to Request, and emit one row for every unique PO returned by the same Task Center request/OData batch as A/C/D/F/G.",
  },
  unknown: {
    id: "UNKNOWN",
    title: "Unknown",
    description: "Task Type was not recognized by the A/B/C/D/F/G/H ticket ownership rules.",
  },
};

// Keep the page/OData contract separate from optional workbook enrichment.
// OData responses can contain fields that are not present in the business page;
// those hidden values must not leak into the exported ownership workbook.
export const TICKET_OWNER_FIELD_POLICIES = {
  A: {
    page: { workingNumber: true, factory: true, merch: false },
    supplemental: { workingNumber: false, factory: false, merch: true },
  },
  B: {
    page: { workingNumber: true, factory: false, merch: false },
    supplemental: { workingNumber: false, factory: false, merch: true },
  },
  C: {
    page: { workingNumber: false, factory: false, merch: false },
    supplemental: { workingNumber: true, factory: true, merch: true },
  },
  D: {
    page: { workingNumber: false, factory: false, merch: false },
    supplemental: { workingNumber: false, factory: false, merch: false },
  },
  F: {
    page: { workingNumber: true, factory: true, merch: false },
    supplemental: { workingNumber: false, factory: false, merch: false },
  },
  G: {
    page: { workingNumber: true, factory: true, merch: false },
    supplemental: { workingNumber: false, factory: false, merch: false },
  },
  H: {
    page: { workingNumber: false, factory: false, merch: false },
    supplemental: { workingNumber: false, factory: false, merch: false },
  },
  UNKNOWN: {
    page: { workingNumber: false, factory: false, merch: false },
    supplemental: { workingNumber: false, factory: false, merch: false },
  },
};

const KNOWN_TASK_TYPES = [
  "Provide Feedback",
  "Review Main Ticket Resolution",
  "Review Sub-Ticket Resolution",
  "Handle Request",
  // Keep the longer G label before F because it contains "Proceed with Request".
  "Update System and Proceed with Request",
  "Proceed with Request",
  "Provide Information",
];

const KNOWN_REQUESTS = [
  "Bulk - Additional Support on WFM",
  "Additional Support on WFM",
  "Advance Shipment Notification (ASN)",
  "aSL Finance - GR/IR/Customer Invoice Cancellation",
  "Clarify Quantity / Cost",
  "Bulk - Delivery",
  "Delivery",
  "Documentation",
  "Labelling & Packaging",
  "Labeling & Packaging",
  "PO Adjustments",
  "Others",
  "PO Mgmt. (Sample)",
  "PO Mgmt. (Customization)",
  "PO Quantity Change",
  "PO Cancellation",
  "Transport Mode Change",
  "Partial Shipment",
  "Early/Hold Shipment",
  "Early / Hold Shipment",
  "Preferential Document",
  "Short Shipment (Shortage Management)",
  "Short Shipment (Capacity Management)",
  "Labeling-ILA Data/Physical label & Hangtag",
  "Labelling-ILA Data/Physical label & Hangtag",
  "Early Shipment",
  "Order Cancellation",
];

const PO_NUMBER_REGEX = /\b(?:0\d{8,11}|[1-9]\d{8,11})\b/g;
const WORKING_NUMBER_REGEX = /\b(?:RC|AF)[A-Z0-9]{6,}\b/gi;
const CASE_NUMBER_REGEX = /\b(?:GTS\d{4,}(?:-\d+)?|\d{7,9})\b/i;

export function normalizeText(value) {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeComparable(value) {
  return normalizeText(value).toLowerCase();
}

export function normalizeSapODataDate(value) {
  const text = normalizeText(value);
  const match = text.match(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/i);
  if (!match) return text;
  const date = new Date(Number(match[1]));
  if (Number.isNaN(date.getTime())) return text;
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${day}-${month}-${date.getUTCFullYear()}`;
}

export function isEarlyHoldShipmentRequest(value) {
  return normalizeComparable(value).replace(/\s*\/\s*/g, "/") === "early/hold shipment";
}

export function isTransportModeChangeRequest(value) {
  return normalizeComparable(value) === "transport mode change";
}

export function extractTaskInfoFromText(text, cells = []) {
  const normalizedText = normalizeText(text);
  const normalizedCells = Array.isArray(cells)
    ? cells.map(normalizeText).filter(Boolean)
    : [];
  const poItems = extractTicketPoItemsFromText(text);

  return {
    caseNumber: extractCaseNumber(normalizedText, normalizedCells),
    taskType: extractKnownValue(normalizedText, normalizedCells, KNOWN_TASK_TYPES),
    request: extractKnownValue(normalizedText, normalizedCells, KNOWN_REQUESTS),
    poNumber: poItems[0]?.poNumber || extractPoNumber(normalizedText),
    poNumbers: poItems.map((item) => item.poNumber),
    poItems,
    workingNumber: extractWorkingNumber(normalizedText),
  };
}

export function extractTicketFieldsFromText(text, fallback = {}) {
  const normalizedText = normalizeText(text);
  const poItems = extractTicketPoItemsFromText(text);
  const poNumber = extractByLabels(normalizedText, [
    "PO Number",
    "PO No",
    "Purchase Order",
  ]) || poItems[0]?.poNumber || extractPoNumber(normalizedText);

  const workingNumber = extractByLabels(normalizedText, [
    "Working Number",
    "Working No",
    "Working",
  ]) || extractWorkingNumber(normalizedText);

  return {
    caseNumber: extractByLabels(normalizedText, [
      "Case Number",
      "Case No",
      "Case",
      "Ticket Number",
    ]) || fallback.caseNumber || extractCaseNumber(normalizedText, []),
    taskType: extractKnownValue(normalizedText, [], KNOWN_TASK_TYPES) || fallback.taskType || "",
    request: extractKnownValue(normalizedText, [], KNOWN_REQUESTS)
      || extractByLabels(normalizedText, [
        "Request Area",
        "Request Category",
        "Request Type",
      ])
      || fallback.request
      || "",
    poNumber: poNumber || fallback.poNumber || "",
    poNumbers: poItems.map((item) => item.poNumber),
    poItems: poItems.length > 0 ? poItems : normalizeTicketPoItems(
      fallback.poItems,
      fallback.poNumbers,
      {
        poNumber: fallback.poNumber,
        workingNumber: fallback.workingNumber,
        factoryCode: fallback.factoryCode || fallback.factory,
      }
    ),
    workingNumber: workingNumber || fallback.workingNumber || "",
    releaseLookupWorkingNumber: poNumber
      ? extractWorkingNumberNearPo(normalizedText, poNumber)
      : "",
    rawTextSnippet: normalizedText.slice(0, 1000),
  };
}

export function classifyTicketBranch(task, detail = {}) {
  const taskType = normalizeComparable(detail.taskType || task.taskType);
  const request = normalizeComparable(detail.request || task.request);
  const workingNumber = normalizeText(detail.workingNumber || task.workingNumber);
  const poNumber = normalizeText(detail.poNumber || task.poNumber);

  if (taskType.includes("provide feedback")) {
    return TASK_TYPE_BRANCHES.provideFeedback;
  }

  if (taskType.includes("review sub-ticket resolution")) {
    return TASK_TYPE_BRANCHES.releaseLookup;
  }

  if (taskType.includes("review main ticket resolution")) {
    return TASK_TYPE_BRANCHES.reviewMain;
  }

  if (taskType.includes("handle request")) {
    return TASK_TYPE_BRANCHES.handleRequest;
  }

  if (taskType === "update system and proceed with request") {
    return TASK_TYPE_BRANCHES.updateSystemAndProceedWithRequest;
  }

  if (taskType === "proceed with request") {
    return TASK_TYPE_BRANCHES.proceedWithRequest;
  }

  if (taskType === "provide information") {
    return TASK_TYPE_BRANCHES.provideInformation;
  }

  if (request.includes("additional support on wfm") && poNumber) {
    return TASK_TYPE_BRANCHES.releaseLookup;
  }

  return TASK_TYPE_BRANCHES.unknown;
}

export function getTicketOwnerFieldPolicy(task, detail = {}) {
  const normalizedTask = {
    ...(task || {}),
    taskType: task?.taskType || task?.["Task Type"],
    request: task?.request || task?.Request,
    poNumber: task?.poNumber || task?.["PO Number"],
    workingNumber: task?.workingNumber || task?.["Working Number"],
  };
  const normalizedDetail = {
    ...(detail || {}),
    taskType: detail?.taskType || detail?.["Task Type"],
    request: detail?.request || detail?.Request,
    poNumber: detail?.poNumber || detail?.["PO Number"],
    workingNumber: detail?.workingNumber || detail?.["Working Number"],
  };
  const branch = classifyTicketBranch(normalizedTask, normalizedDetail);
  return TICKET_OWNER_FIELD_POLICIES[branch.id] || TICKET_OWNER_FIELD_POLICIES.UNKNOWN;
}

export function resolveTicketOwnerRow(task, detail = {}, options = {}) {
  const branch = classifyTicketBranch(task, detail);
  const fieldPolicy = getTicketOwnerFieldPolicy(task, detail);
  const allowSupplementalFields = options.allowSupplementalFields === true;
  const caseNumber = normalizeCaseNumber(detail.caseNumber || task.caseNumber);
  const taskType = normalizeText(detail.taskType || task.taskType);
  const request = normalizeText(detail.request || task.request);
  const poNumber = normalizeText(detail.poNumber || task.poNumber);
  const canUseField = (field) => fieldPolicy.page[field] || (
    allowSupplementalFields && fieldPolicy.supplemental[field]
  );
  const factory = canUseField("factory")
    ? normalizeText(
      detail.factory
      || detail.factoryCode
      || (fieldPolicy.page.factory ? (task.factory || task.factoryCode) : "")
    )
    : "";
  const merch = canUseField("merch")
    ? normalizeText(detail.merch || (fieldPolicy.page.merch ? task.merch : ""))
    : "";
  const workingNumber = canUseField("workingNumber")
    ? normalizeText(
      detail.workingNumber
      || (allowSupplementalFields ? detail.releaseLookupWorkingNumber : "")
      || (fieldPolicy.page.workingNumber ? task.workingNumber : "")
    )
    : "";
  const includeProvideFeedbackFields = branch.id === "A" && (
    isEarlyHoldShipmentRequest(request) || isTransportModeChangeRequest(request)
  );
  const includeTransportModeChangeFields = branch.id === "A"
    && isTransportModeChangeRequest(request);
  const includeEarlyHoldShipmentFields = branch.id === "A"
    && isEarlyHoldShipmentRequest(request);
  const provideFeedbackValue = (camelCaseKey, columnName) => includeProvideFeedbackFields
    ? normalizeText(
      detail?.[camelCaseKey]
      || detail?.[columnName]
      || task?.[camelCaseKey]
      || task?.[columnName]
    )
    : "";
  const provideFeedbackDateValue = (camelCaseKey, columnName) => normalizeSapODataDate(
    provideFeedbackValue(camelCaseKey, columnName)
  );
  const requestSpecificValue = (enabled, camelCaseKey, columnName) => enabled
    ? provideFeedbackValue(camelCaseKey, columnName)
    : "";
  const requestSpecificDateValue = (enabled, camelCaseKey, columnName) => normalizeSapODataDate(
    requestSpecificValue(enabled, camelCaseKey, columnName)
  );

  return {
    "Case Number": caseNumber,
    "Task Type": taskType,
    "Request": request,
    "PO Number": normalizePoNumber(poNumber),
    "Working Number": normalizeWorkingNumber(workingNumber),
    Factory: factory,
    Merch: merch,
    "Original MOT": provideFeedbackValue("originalMot", "Original MOT"),
    CRD: requestSpecificDateValue(includeTransportModeChangeFields, "crd", "CRD"),
    PODD: provideFeedbackDateValue("podd", "PODD"),
    "Request Reason": provideFeedbackValue("requestReason", "Request Reason"),
    "Requested MOT": requestSpecificValue(includeTransportModeChangeFields, "requestedMot", "Requested MOT"),
    "Requested PODD": requestSpecificDateValue(includeEarlyHoldShipmentFields, "requestedPodd", "Requested PODD"),
    "Customer Comments": provideFeedbackValue("customerComments", "Customer Comments"),
    branchId: branch.id,
    branchTitle: branch.title,
    sourceNotes: branch.description,
  };
}

export function resolveTicketOwnerRows(task, detail = {}, options = {}) {
  const poItems = normalizeTicketPoItems(
    detail.poItems,
    detail.poNumbers,
    task?.poItems,
    task?.poNumbers,
    {
      poNumber: detail.poNumber || task?.poNumber,
      workingNumber: detail.workingNumber || task?.workingNumber,
      factoryCode: detail.factoryCode || detail.factory || task?.factoryCode || task?.factory,
      merch: detail.merch || task?.merch,
      originalMot: detail.originalMot || detail["Original MOT"] || task?.originalMot || task?.["Original MOT"],
      crd: detail.crd || detail.CRD || task?.crd || task?.CRD,
      podd: detail.podd || detail.PODD || task?.podd || task?.PODD,
      requestReason: detail.requestReason || detail["Request Reason"] || task?.requestReason || task?.["Request Reason"],
      requestedMot: detail.requestedMot || detail["Requested MOT"] || task?.requestedMot || task?.["Requested MOT"],
      requestedPodd: detail.requestedPodd || detail["Requested PODD"] || task?.requestedPodd || task?.["Requested PODD"],
      customerComments: detail.customerComments || detail["Customer Comments"] || task?.customerComments || task?.["Customer Comments"],
    }
  );
  if (poItems.length === 0) {
    return [resolveTicketOwnerRow(task, detail, options)];
  }

  const scalarPoNumber = normalizePoNumber(detail.poNumber || task?.poNumber);
  const multiplePoNumbers = poItems.length > 1;
  return poItems.map((item) => {
    const scalarBelongsToItem = !multiplePoNumbers || (
      scalarPoNumber && scalarPoNumber === item.poNumber
    );
    return resolveTicketOwnerRow(task, {
      ...detail,
      poNumber: item.poNumber,
      workingNumber: item.workingNumber || (scalarBelongsToItem
        ? (detail.workingNumber || task?.workingNumber)
        : ""),
      factoryCode: item.factoryCode || item.factory || (scalarBelongsToItem
        ? (detail.factoryCode || detail.factory || task?.factoryCode || task?.factory)
        : ""),
      factory: item.factory || item.factoryCode || (scalarBelongsToItem
        ? (detail.factory || detail.factoryCode || task?.factory || task?.factoryCode)
        : ""),
      merch: item.merch || (scalarBelongsToItem ? (detail.merch || task?.merch) : ""),
      originalMot: item.originalMot || (scalarBelongsToItem
        ? (detail.originalMot || detail["Original MOT"] || task?.originalMot || task?.["Original MOT"])
        : ""),
      crd: item.crd || (scalarBelongsToItem
        ? (detail.crd || detail.CRD || task?.crd || task?.CRD)
        : ""),
      podd: item.podd || (scalarBelongsToItem
        ? (detail.podd || detail.PODD || task?.podd || task?.PODD)
        : ""),
      requestReason: item.requestReason || (scalarBelongsToItem
        ? (detail.requestReason || detail["Request Reason"] || task?.requestReason || task?.["Request Reason"])
        : ""),
      requestedMot: item.requestedMot
        || detail.requestedMot
        || detail["Requested MOT"]
        || task?.requestedMot
        || task?.["Requested MOT"],
      requestedPodd: item.requestedPodd
        || detail.requestedPodd
        || detail["Requested PODD"]
        || task?.requestedPodd
        || task?.["Requested PODD"],
      customerComments: item.customerComments
        || detail.customerComments
        || detail["Customer Comments"]
        || task?.customerComments
        || task?.["Customer Comments"],
    }, options);
  });
}

export function normalizeTicketPoItems(...sources) {
  const byPo = new Map();
  const visitedObjects = new WeakSet();

  const addItem = (poNumber, values = {}) => {
    const normalizedPo = normalizePoNumber(poNumber);
    if (!normalizedPo) {
      return;
    }
    const existing = byPo.get(normalizedPo) || {
      poNumber: normalizedPo,
      workingNumber: "",
      factoryCode: "",
      factory: "",
      merch: "",
      originalMot: "",
      crd: "",
      podd: "",
      requestReason: "",
      requestedMot: "",
      requestedPodd: "",
      customerComments: "",
    };
    const next = {
      ...existing,
      workingNumber: existing.workingNumber || normalizeWorkingNumber(values.workingNumber),
      factoryCode: existing.factoryCode || normalizeText(values.factoryCode || values.factory),
      factory: existing.factory || normalizeText(values.factory || values.factoryCode),
      merch: existing.merch || normalizeText(values.merch),
      originalMot: existing.originalMot || normalizeText(values.originalMot || values["Original MOT"]),
      crd: existing.crd || normalizeText(values.crd || values.CRD),
      podd: existing.podd || normalizeText(values.podd || values.PODD),
      requestReason: existing.requestReason || normalizeText(values.requestReason || values["Request Reason"]),
      requestedMot: existing.requestedMot || normalizeText(values.requestedMot || values["Requested MOT"]),
      requestedPodd: existing.requestedPodd || normalizeText(values.requestedPodd || values["Requested PODD"]),
      customerComments: existing.customerComments || normalizeText(values.customerComments || values["Customer Comments"]),
    };
    byPo.set(normalizedPo, next);
  };

  const visit = (source) => {
    if (source == null || source === "") {
      return;
    }
    if (Array.isArray(source)) {
      source.forEach(visit);
      return;
    }
    if (typeof source !== "object") {
      extractPoNumbers(source).forEach((poNumber) => addItem(poNumber));
      return;
    }
    if (visitedObjects.has(source)) {
      return;
    }
    visitedObjects.add(source);

    const nestedItems = [
      source.poItems,
      source.poNumbers,
      source.items,
      source.Items,
      source.to_Items,
      source.PODetails,
      source.poDetails,
      source.ProcessRequests_Items,
      source.ProcessRequests_Details_AggregationTree,
      source.MainAndSubProcessRequestItems,
      source.results,
      source.value,
      source.d,
      source.d?.results,
      ...Object.values(source).filter((value) => value && typeof value === "object"),
    ].filter((value, index, values) => (
      value != null
      && value !== source
      && values.indexOf(value) === index
    ));
    const rawPoValues = [
      source.poNumber,
      source["PO Number"],
      source.POContractNumber,
      source.purchaseOrderNumber,
      source.marketPurchaseOrderNumber,
      source.purchaseOrderOrMarketPurchaseOrderNumber,
      source.s4PONumber,
      source.s4marketPoNumber,
      source.contractNumber,
      source.legacyPONumber,
    ];
    const poNumbers = [...new Set(rawPoValues.flatMap(extractPoNumbers))];
    const poItemAttributes = source.POsWithItemAttributes && typeof source.POsWithItemAttributes === "object"
      ? source.POsWithItemAttributes
      : {};
    for (const poNumber of poNumbers) {
      addItem(poNumber, poNumbers.length === 1 ? {
        workingNumber: source.workingNumber
          || source.WorkingNumber
          || source.POsWithItemAttributes_workingNumber
          || source.POsWithItemAttributesWorkingNumber
          || poItemAttributes.workingNumber
          || poItemAttributes.WorkingNumber,
        factoryCode: source.factoryCode
          || source.FactoryCode
          || source.factory
          || source.Factory
          || source.POsWithItemAttributes_factoryCode
          || source.POsWithItemAttributesFactoryCode
          || poItemAttributes.factoryCode
          || poItemAttributes.FactoryCode
          || poItemAttributes.factory
          || poItemAttributes.Factory,
        factory: source.factory
          || source.Factory
          || source.factoryCode
          || source.FactoryCode
          || source.POsWithItemAttributes_factoryCode
          || source.POsWithItemAttributesFactoryCode
          || poItemAttributes.factory
          || poItemAttributes.Factory
          || poItemAttributes.factoryCode
          || poItemAttributes.FactoryCode,
        merch: source.merch || source.Merch,
        originalMot: source.originalMot
          || source["Original MOT"]
          || source.modeOfTransportExternal_name
          || source.modeOfTransportExternalName
          || source.modeOfTransportLabel,
        crd: source.crd
          || source.CRD
          || source.customerRequestedDate,
        podd: source.podd
          || source.PODD
          || source.purchaseOrderDeliveryDate,
        requestReason: source.requestReason
          || source["Request Reason"]
          || source.RequestReasonLabel,
        requestedMot: source.requestedMot
          || source.requestedMOT
          || source["Requested MOT"]
          || source.requestedModeOfTransport
          || source.requestedModeOfTransport_name,
        requestedPodd: source.requestedPodd
          || source.requestedPODD
          || source["Requested PODD"],
        customerComments: source.customerComments
          || source["Customer Comments"]
          || source.comment
          || source.Comment,
      } : {});
    }
    nestedItems.forEach(visit);
  };

  sources.forEach(visit);
  return Array.from(byPo.values());
}

export function extractPoNumbers(value) {
  PO_NUMBER_REGEX.lastIndex = 0;
  return [...new Set(
    [...String(value ?? "").matchAll(PO_NUMBER_REGEX)]
      .map((match) => normalizePoNumber(match[0]))
      .filter(Boolean)
  )];
}

export function normalizeCaseNumber(value) {
  const normalized = normalizeText(value).replace(/^Case Number\s*:\s*/i, "");
  const match = normalized.match(CASE_NUMBER_REGEX);
  return match?.[0] || normalized;
}

export function toTicketOwnerWorkbookRows(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    const normalized = {};
    for (const column of TICKET_OWNER_COLUMNS) {
      normalized[column] = normalizeText(row?.[column]);
    }
    return normalized;
  });
}

function extractCaseNumber(text, cells) {
  const labelValue = extractByLabels(text, [
    "Case Number",
    "Case No",
    "Case",
    "Ticket Number",
  ]);
  if (labelValue) {
    return labelValue;
  }

  const cellMatch = cells.find((cell) => {
    CASE_NUMBER_REGEX.lastIndex = 0;
    return CASE_NUMBER_REGEX.test(cell);
  });
  if (cellMatch) {
    CASE_NUMBER_REGEX.lastIndex = 0;
    return cellMatch.match(CASE_NUMBER_REGEX)?.[0] || "";
  }

  CASE_NUMBER_REGEX.lastIndex = 0;
  return text.match(CASE_NUMBER_REGEX)?.[0] || "";
}

function extractKnownValue(text, cells, candidates) {
  const lowerText = normalizeComparable(text);
  const candidate = candidates.find((item) => lowerText.includes(item.toLowerCase()));
  if (candidate) {
    return candidate;
  }

  for (const cell of cells) {
    const lowerCell = normalizeComparable(cell);
    const matched = candidates.find((item) => lowerCell === item.toLowerCase());
    if (matched) {
      return matched;
    }
  }

  return "";
}

function extractPoNumber(text) {
  return extractPoNumbers(text)[0] || "";
}

function extractWorkingNumber(text) {
  WORKING_NUMBER_REGEX.lastIndex = 0;
  const match = String(text || "").match(WORKING_NUMBER_REGEX);
  return match?.[0] || "";
}

function extractWorkingNumberNearPo(text, poNumber) {
  const normalizedPo = normalizePoNumber(poNumber);
  if (!normalizedPo) {
    return "";
  }

  const lines = String(text || "")
    .split(/[\r\n]+| {2,}/)
    .map(normalizeText)
    .filter(Boolean);

  for (const line of lines) {
    if (!line.includes(normalizedPo)) {
      continue;
    }
    const workingNumber = extractWorkingNumber(line);
    if (workingNumber) {
      return workingNumber;
    }
  }

  const index = text.indexOf(normalizedPo);
  if (index < 0) {
    return "";
  }

  const nearby = text.slice(Math.max(0, index - 180), index + 240);
  return extractWorkingNumber(nearby);
}

function extractTicketPoItemsFromText(text) {
  return extractPoNumbers(text).map((poNumber) => ({
    poNumber,
    workingNumber: extractWorkingNumberNearPo(String(text || ""), poNumber),
  }));
}

function extractByLabels(text, labels) {
  for (const label of labels) {
    const escaped = escapeRegex(label);
    const pattern = new RegExp(`${escaped}\\s*[:：]?\\s*([^\\n\\r|]{2,80})`, "i");
    const match = String(text || "").match(pattern);
    if (!match?.[1]) {
      continue;
    }
    const value = normalizeText(match[1])
      .replace(/^(is|=)\s+/i, "")
      .replace(/\s+(Task Type|Request|PO Number|Working Number|Factory|Merch)\b.*$/i, "")
      .trim();
    if (value && value.toLowerCase() !== label.toLowerCase()) {
      return value;
    }
  }

  return "";
}

function normalizePoNumber(value) {
  const normalized = normalizeText(value)
    .replace(/\s+/g, "")
    .replace(/^O(?=\d)/i, "0")
    .replace(/\.0+$/, "");
  PO_NUMBER_REGEX.lastIndex = 0;
  const match = normalized.match(PO_NUMBER_REGEX);
  return match?.[0] || normalized.replace(/^#+/, "");
}

function normalizeWorkingNumber(value) {
  const normalized = normalizeText(value).replace(/\s+/g, "").toUpperCase();
  WORKING_NUMBER_REGEX.lastIndex = 0;
  const match = normalized.match(WORKING_NUMBER_REGEX);
  return match?.[0] || normalized.replace(/^#+/, "");
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
