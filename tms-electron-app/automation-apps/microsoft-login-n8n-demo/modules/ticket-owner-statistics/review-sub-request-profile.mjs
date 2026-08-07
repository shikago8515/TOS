export const REVIEW_SUB_TICKET_TASK_TYPE = "Review Sub-Ticket Resolution";
export const REVIEW_SUB_ITEM_ENTITY_SET = "MainAndSubProcessRequestItems";
export const REVIEW_SUB_ITEM_SELECT = [
  "RequestID",
  "mainRequestID",
  "BTPTicketNumber",
  "POContractNumber",
  "s4PONumber",
  "s4marketPoNumber",
  "contractNumber",
].join(",");

export function isReviewSubTicketResolutionTask(taskOrType) {
  return taskTypeSearchText(taskOrType).includes("review sub-ticket resolution");
}

// C-class tickets stay on the authenticated Task Center request/OData path.
// The profile deliberately queries only the authoritative sub-ticket and item
// collections: Working Number / Factory belong to optional workbook enrichment.
export async function lookupReviewSubTicketRequest(input = {}, adapter = {}) {
  const queryItemsByFilter = adapter.queryItemsByFilter;
  const queryTicketByFilter = adapter.queryTicketByFilter;
  const normalizePoItems = adapter.normalizePoItems;
  const pickItemByPo = adapter.pickItemByPo;
  if (
    typeof queryItemsByFilter !== "function"
    || typeof queryTicketByFilter !== "function"
    || typeof normalizePoItems !== "function"
    || typeof pickItemByPo !== "function"
  ) {
    throw new TypeError("Review Sub request lookup adapter is incomplete.");
  }

  const preferredPoNumber = normalizeValue(input.preferredPoNumber);
  const visitedRequestIds = new Set();

  const lookupItems = async (requestIds) => {
    for (const requestId of uniqueValues(requestIds)) {
      if (visitedRequestIds.has(requestId)) {
        continue;
      }
      visitedRequestIds.add(requestId);

      for (const field of ["RequestID", "mainRequestID"]) {
        const filter = `${field} eq guid'${escapeODataString(requestId)}'`;
        const items = await queryItemsByFilter(filter);
        const poItems = normalizePoItems(items);
        if (poItems.length > 0) {
          const selected = pickItemByPo(poItems, preferredPoNumber) || poItems[0];
          return {
            poNumber: selected?.poNumber || "",
            workingNumber: "",
            factoryCode: "",
            poItems: poItems.map(clearPageOnlySupplementalFields),
            requestId,
            source: `${REVIEW_SUB_ITEM_ENTITY_SET}:${field}`,
          };
        }
      }
    }
    return null;
  };

  const direct = await lookupItems([input.requestId]);
  if (direct) {
    return direct;
  }

  const caseNumber = normalizeValue(input.caseNumber);
  if (caseNumber) {
    for (const filter of buildReviewSubTicketFilters(caseNumber)) {
      const ticket = await queryTicketByFilter(filter);
      const requestIds = [
        ticket?.RequestID,
        ticket?.requestId,
        ticket?.mainRequestID,
        ticket?.MainRequestID,
      ];
      const resolved = await lookupItems(requestIds);
      if (resolved) {
        return resolved;
      }
    }
  }

  return {
    poNumber: "",
    workingNumber: "",
    factoryCode: "",
    poItems: [],
    requestId: normalizeValue(input.requestId),
    source: "",
  };
}

export function buildReviewSubTicketFilters(caseNumber) {
  const normalized = normalizeValue(caseNumber);
  if (!normalized) {
    return [];
  }
  const escaped = escapeODataString(normalized);
  return [
    `BTPTicketNumber eq '${escaped}'`,
    `substringof('${escaped}',BTPTicketNumber)`,
  ];
}

function clearPageOnlySupplementalFields(item = {}) {
  return {
    ...item,
    workingNumber: "",
    factoryCode: "",
    factory: "",
  };
}

function taskTypeSearchText(taskOrType) {
  if (!taskOrType || typeof taskOrType !== "object") {
    return normalizeValue(taskOrType).toLowerCase();
  }
  return [taskOrType.taskType, taskOrType.subject, taskOrType.text]
    .map(normalizeValue)
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function uniqueValues(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map(normalizeValue)
    .filter(Boolean))];
}

function normalizeValue(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function escapeODataString(value) {
  return normalizeValue(value).replace(/'/g, "''");
}
