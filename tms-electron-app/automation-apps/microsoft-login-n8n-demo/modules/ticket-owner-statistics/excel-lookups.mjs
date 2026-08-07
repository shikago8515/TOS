import {
  getTicketOwnerFieldPolicy,
  normalizeText,
} from "./ticket-fields.mjs";

const RELEASE_PAYLOAD_KEYS = [
  ["releaseLookupFileName", "releaseLookupFileBase64"],
  ["releaseUnreleaseFileName", "releaseUnreleaseFileBase64"],
  ["releaseFileName", "releaseFileBase64"],
  ["unreleaseFileName", "unreleaseFileBase64"],
];

const RELEASE_PAYLOAD_LIST_KEYS = [
  "releaseLookupFiles",
  "releaseUnreleaseFiles",
  "releaseFiles",
  "unreleaseFiles",
];

const FACTORY_PRICE_PAYLOAD_KEYS = [
  ["factoryPriceFileName", "factoryPriceFileBase64"],
  ["factoryLookupFileName", "factoryLookupFileBase64"],
];

const FACTORY_PRICE_PAYLOAD_LIST_KEYS = [
  "factoryPriceFiles",
  "factoryLookupFiles",
];

const HEADER_ALIASES = {
  poNumber: [
    "po",
    "po no",
    "po no.",
    "po number",
    "po#",
    "po / contract no#",
    "po/contract no#",
    "po contract no",
    "purchase order",
    "purchase order number",
  ],
  factory: [
    "factory",
    "factory code",
    "factorycode",
    "factory id",
    "factory no",
    "supplier factory",
    "vendor factory",
  ],
  workingNumber: [
    "working",
    "working no",
    "working no.",
    "working no#",
    "working#",
    "working number",
    "workingnumber",
    "work no",
    "article no",
    "article no.",
    "article number",
  ],
  merch: [
    "merch",
    "merchant",
    "merchandiser",
    "merchandiser name",
    "merch name",
    "owner",
    "pic",
  ],
};

export function buildTicketOwnerExcelLookups(xlsx, body = {}) {
  const releasePayloads = findWorkbookPayloads(body, RELEASE_PAYLOAD_KEYS, RELEASE_PAYLOAD_LIST_KEYS);
  const factoryPricePayloads = findWorkbookPayloads(body, FACTORY_PRICE_PAYLOAD_KEYS, FACTORY_PRICE_PAYLOAD_LIST_KEYS);
  const releaseLookup = releasePayloads.length
    ? parseReleaseLookupWorkbooks(xlsx, releasePayloads)
    : createEmptyLookup("release-unrelease");
  const factoryPriceLookup = factoryPricePayloads.length
    ? parseFactoryPriceWorkbooks(xlsx, factoryPricePayloads)
    : createEmptyLookup("factory-price");

  return {
    releaseLookup,
    factoryPriceLookup,
    hasReleaseLookup: releasePayloads.length > 0,
    hasFactoryPriceLookup: factoryPricePayloads.length > 0,
    summary: {
      releaseLookupFileName: releasePayloads.map((payload) => payload.fileName).join(", "),
      releaseLookupFileCount: releasePayloads.length,
      releaseLookupRowCount: releaseLookup.rowCount,
      factoryPriceFileName: factoryPricePayloads.map((payload) => payload.fileName).join(", "),
      factoryPriceFileCount: factoryPricePayloads.length,
      factoryPriceRowCount: factoryPriceLookup.rowCount,
      warnings: [
        ...releaseLookup.warnings,
        ...factoryPriceLookup.warnings,
      ],
    },
  };
}

export function applyTicketOwnerExcelLookups({ task, fields, row, lookups }) {
  const nextFields = { ...(fields || {}) };
  const attempts = [];
  if (!lookups) {
    return { fields: nextFields, attempts, changed: false, source: "" };
  }

  let changed = false;
  const taskType = normalizeText(nextFields.taskType || row?.["Task Type"] || task?.taskType);
  const isReviewSubTicket = taskType.toLowerCase().includes("review sub-ticket resolution");
  const fieldPolicy = getTicketOwnerFieldPolicy(task || {}, {
    ...nextFields,
    taskType,
  });

  // First remove values that came from hidden OData properties rather than
  // from a field that exists on this Task Type's business page.
  if (!fieldPolicy.page.workingNumber && normalizeWorkingNumber(nextFields.workingNumber || row?.["Working Number"] || task?.workingNumber)) {
    nextFields.workingNumber = "";
    changed = true;
  }
  if (!fieldPolicy.page.factory && normalizeText(nextFields.factory || nextFields.factoryCode || row?.Factory || task?.factory || task?.factoryCode)) {
    nextFields.factory = "";
    nextFields.factoryCode = "";
    changed = true;
  }
  if (!fieldPolicy.page.merch && normalizeText(nextFields.merch || row?.Merch || task?.merch)) {
    nextFields.merch = "";
    changed = true;
  }

  const poNumber = normalizePoNumber(nextFields.poNumber || row?.["PO Number"] || task?.poNumber);
  const workingNumber = normalizeWorkingNumber(
    nextFields.workingNumber
    || (fieldPolicy.page.workingNumber ? (row?.["Working Number"] || task?.workingNumber) : "")
  );
  const factory = normalizeText(
    nextFields.factory
    || nextFields.factoryCode
    || (fieldPolicy.page.factory ? (row?.Factory || task?.factory || task?.factoryCode) : "")
  );
  const hasReleaseLookup = lookups.hasReleaseLookup === true || Boolean(lookups.releaseLookup?.byPo?.size);
  const hasFactoryPriceLookup = lookups.hasFactoryPriceLookup === true || Boolean(lookups.factoryPriceLookup?.byWorking?.size);
  const canUseReleaseLookup = hasReleaseLookup && (
    fieldPolicy.supplemental.factory || fieldPolicy.supplemental.workingNumber
  );
  const canUseFactoryPriceLookup = hasFactoryPriceLookup && (
    fieldPolicy.supplemental.merch || fieldPolicy.supplemental.workingNumber
  );

  if (canUseReleaseLookup && poNumber && (!factory || !workingNumber)) {
    const releaseMatch = lookups.releaseLookup?.byPo?.get(normalizePoKey(poNumber));
    attempts.push({
      type: "release-unrelease",
      key: poNumber,
      found: Boolean(releaseMatch),
    });
    if (releaseMatch?.factory && !factory) {
      nextFields.factory = releaseMatch.factory;
      nextFields.factoryCode = nextFields.factoryCode || releaseMatch.factory;
      changed = true;
    }
    if (!isReviewSubTicket && releaseMatch?.workingNumber && !workingNumber) {
      nextFields.workingNumber = releaseMatch.workingNumber;
      changed = true;
    }
  }

  const currentWorkingNumber = normalizeWorkingNumber(nextFields.workingNumber || workingNumber);
  const currentFactory = normalizeText(nextFields.factory || nextFields.factoryCode || factory);
  const factoryPriceMatch = canUseFactoryPriceLookup
    ? findFactoryPriceMatch(lookups.factoryPriceLookup, {
      factory: isReviewSubTicket ? currentFactory : "",
      workingNumber: currentWorkingNumber,
    })
    : null;
  if (canUseFactoryPriceLookup) {
    attempts.push({
      type: "factory-price",
      factory: currentFactory,
      workingNumber: currentWorkingNumber,
      found: Boolean(factoryPriceMatch),
      matchMode: factoryPriceMatch?.matchMode || "",
    });
  }

  if (isReviewSubTicket && factoryPriceMatch?.workingNumber && !normalizeWorkingNumber(nextFields.workingNumber)) {
    nextFields.workingNumber = factoryPriceMatch.workingNumber;
    changed = true;
  }
  if (factoryPriceMatch?.merch && !normalizeText(nextFields.merch)) {
    nextFields.merch = factoryPriceMatch.merch;
    changed = true;
  }

  const source = attempts.find((attempt) => attempt.found)?.type || "";
  return { fields: nextFields, attempts, changed, source };
}

export function enrichTicketOwnerRowsWithExcelLookups(rows, lookups) {
  if (!Array.isArray(rows) || !lookups) {
    return rows;
  }
  return rows.map((row) => enrichTicketOwnerRowWithExcelLookups(row, lookups));
}

export function enrichTicketOwnerRowWithExcelLookups(row, lookups) {
  if (!row || !lookups) {
    return row;
  }

  const next = { ...row };
  const isReviewSubTicket = normalizeText(next["Task Type"])
    .toLowerCase()
    .includes("review sub-ticket resolution");
  const fieldPolicy = getTicketOwnerFieldPolicy(row, row);
  if (!fieldPolicy.page.workingNumber) {
    next["Working Number"] = "";
  }
  if (!fieldPolicy.page.factory) {
    next.Factory = "";
  }
  if (!fieldPolicy.page.merch) {
    next.Merch = "";
  }

  const poNumber = normalizePoNumber(next["PO Number"]);
  let factory = normalizeText(next.Factory);
  let workingNumber = normalizeWorkingNumber(next["Working Number"]);
  const hasReleaseLookup = lookups.hasReleaseLookup === true || Boolean(lookups.releaseLookup?.byPo?.size);
  const hasFactoryPriceLookup = lookups.hasFactoryPriceLookup === true || Boolean(lookups.factoryPriceLookup?.byWorking?.size);
  const canUseReleaseLookup = hasReleaseLookup && (
    fieldPolicy.supplemental.factory || fieldPolicy.supplemental.workingNumber
  );
  const canUseFactoryPriceLookup = hasFactoryPriceLookup && (
    fieldPolicy.supplemental.merch || fieldPolicy.supplemental.workingNumber
  );

  if (canUseReleaseLookup && poNumber && (!factory || !workingNumber)) {
    const releaseMatch = lookups.releaseLookup?.byPo?.get(normalizePoKey(poNumber));
    if (fieldPolicy.supplemental.factory && releaseMatch?.factory && !factory) {
      factory = releaseMatch.factory;
      next.Factory = factory;
    }
    if (!isReviewSubTicket && fieldPolicy.supplemental.workingNumber && releaseMatch?.workingNumber && !workingNumber) {
      workingNumber = releaseMatch.workingNumber;
      next["Working Number"] = workingNumber;
    }
  }

  const factoryPriceMatch = canUseFactoryPriceLookup
    ? findFactoryPriceMatch(lookups.factoryPriceLookup, {
      factory: isReviewSubTicket ? factory : "",
      workingNumber,
    })
    : null;
  if (isReviewSubTicket && factoryPriceMatch?.workingNumber && !workingNumber) {
    workingNumber = factoryPriceMatch.workingNumber;
    next["Working Number"] = workingNumber;
  }
  if (factoryPriceMatch?.merch && !normalizeText(next.Merch)) {
    next.Merch = factoryPriceMatch.merch;
  }
  return next;
}

function parseReleaseLookupWorkbooks(xlsx, payloads) {
  const lookup = createEmptyLookup("release-unrelease");
  for (const payload of payloads) {
    for (const sheet of readWorkbookSheets(xlsx, payload)) {
      const table = findHeaderTable(sheet.rows, ["poNumber"], 1);
      if (!table || table.columns.factory === undefined) {
        lookup.warnings.push(`${payload.fileName || "Release/Unrelease"}:${sheet.name} missing PO/Factory headers`);
        continue;
      }
      for (let index = table.headerRowIndex + 1; index < sheet.rows.length; index += 1) {
        const record = readRecordFromRow(sheet.rows[index], table.columns);
        const poNumber = normalizePoNumber(record.poNumber);
        const factory = normalizeText(record.factory);
        const workingNumber = normalizeWorkingNumber(record.workingNumber);
        if (!poNumber || !factory) {
          continue;
        }
        const poKey = normalizePoKey(poNumber);
        const existing = lookup.byPo.get(poKey);
        if (existing) {
          existing.factory = existing.factory || factory;
          existing.workingNumber = existing.workingNumber || workingNumber;
        } else {
          lookup.byPo.set(poKey, {
            poNumber,
            factory,
            workingNumber,
            fileName: payload.fileName,
            sheetName: sheet.name,
            rowNumber: index + 1,
          });
          lookup.rowCount += 1;
        }
      }
    }
  }
  return lookup;
}

function parseFactoryPriceWorkbooks(xlsx, payloads) {
  const lookup = createEmptyLookup("factory-price");
  lookup.byFactory = new Map();
  lookup.byWorking = new Map();
  lookup.ambiguousFactories = new Set();

  for (const payload of payloads) {
    for (const sheet of readWorkbookSheets(xlsx, payload)) {
      const table = findHeaderTable(sheet.rows, ["factory"], 1);
      if (!table || (table.columns.workingNumber === undefined && table.columns.merch === undefined)) {
        lookup.warnings.push(`${payload.fileName || "Factory Price"}:${sheet.name} missing Factory and Working/Merch headers`);
        continue;
      }
      for (let index = table.headerRowIndex + 1; index < sheet.rows.length; index += 1) {
        const record = normalizeFactoryPriceRecord(
          readRecordFromRow(sheet.rows[index], table.columns),
          sheet.name,
          index + 1,
          payload.fileName,
        );
        if (!record.factory || (!record.workingNumber && !record.merch)) {
          continue;
        }
        addFactoryPriceRecord(lookup, record);
      }
    }
  }

  return lookup;
}

function addFactoryPriceRecord(lookup, record) {
  const factoryKey = normalizeFactoryKey(record.factory);
  if (factoryKey && !lookup.ambiguousFactories?.has(factoryKey)) {
    const existing = lookup.byFactory.get(factoryKey);
    if (!existing) {
      lookup.byFactory.set(factoryKey, record);
    } else if (!hasSameFactoryPriceValues(existing, record)) {
      lookup.byFactory.delete(factoryKey);
      lookup.ambiguousFactories ??= new Set();
      lookup.ambiguousFactories.add(factoryKey);
      lookup.warnings.push(
        `${record.fileName || "Factory Price"}: Factory ${record.factory} maps to multiple Working Number/Merch values; C-type Working Number and Merch were left blank`,
      );
    }
  }
  const workingKey = normalizeWorkingKey(record.workingNumber);
  if (workingKey && !lookup.byWorking.has(workingKey)) {
    lookup.byWorking.set(workingKey, record);
  }
  lookup.rowCount += 1;
}

function findFactoryPriceMatch(lookup, { factory, workingNumber }) {
  if (!lookup) {
    return null;
  }
  const factoryKey = normalizeFactoryKey(factory);
  if (factoryKey) {
    if (lookup.ambiguousFactories?.has(factoryKey)) {
      return null;
    }
    const byFactory = lookup.byFactory?.get(factoryKey);
    if (byFactory) {
      return { ...byFactory, matchMode: "factory" };
    }
  }
  const workingKey = normalizeWorkingKey(workingNumber);
  if (workingKey) {
    const byWorking = lookup.byWorking?.get(workingKey);
    if (byWorking) {
      return { ...byWorking, matchMode: "working" };
    }
  }
  return null;
}

function hasSameFactoryPriceValues(left, right) {
  return normalizeWorkingKey(left?.workingNumber) === normalizeWorkingKey(right?.workingNumber)
    && normalizeText(left?.merch).toLowerCase() === normalizeText(right?.merch).toLowerCase();
}

function normalizeFactoryPriceRecord(record, sheetName, rowNumber, fileName = "") {
  return {
    poNumber: normalizePoNumber(record.poNumber),
    factory: normalizeText(record.factory),
    workingNumber: normalizeWorkingNumber(record.workingNumber),
    merch: normalizeText(record.merch),
    fileName,
    sheetName,
    rowNumber,
  };
}

function findWorkbookPayloads(body, keys, listKeys = []) {
  const payloads = [];
  for (const listKey of listKeys) {
    const value = body?.[listKey];
    if (!Array.isArray(value)) {
      continue;
    }
    for (const item of value) {
      const payload = normalizeWorkbookPayload(item);
      if (payload) {
        payloads.push(payload);
      }
    }
  }

  for (const [fileNameKey, fileBase64Key] of keys) {
    const payload = normalizeWorkbookPayload({
      fileName: body?.[fileNameKey],
      fileBase64: body?.[fileBase64Key],
    });
    if (payload) {
      payloads.push(payload);
    }
  }

  const seen = new Set();
  return payloads.filter((payload) => {
    const key = `${payload.fileName}::${payload.fileBase64.slice(0, 64)}::${payload.fileBase64.length}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function normalizeWorkbookPayload(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const fileBase64 = normalizeText(value.fileBase64 || value.base64 || value.contentBase64);
  if (!fileBase64) {
    return null;
  }
  return {
    fileName: normalizeText(value.fileName || value.name || value.originalFilename) || "lookup.xlsx",
    fileBase64,
  };
}

function readWorkbookSheets(xlsx, payload) {
  if (!xlsx?.read || !xlsx?.utils?.sheet_to_json) {
    throw new Error("ticket-owner-statistics Excel lookup dependency is missing: xlsx");
  }
  const buffer = Buffer.from(stripDataUrlPrefix(payload.fileBase64), "base64");
  const workbook = xlsx.read(buffer, { type: "buffer", cellDates: false });
  return workbook.SheetNames.map((name) => ({
    name,
    rows: xlsx.utils.sheet_to_json(workbook.Sheets[name], {
      header: 1,
      defval: "",
      raw: false,
      blankrows: false,
    }),
  }));
}

function findHeaderTable(rows, requiredFields, minMatches) {
  for (let rowIndex = 0; rowIndex < Math.min(rows.length, 40); rowIndex += 1) {
    const columns = {};
    const row = rows[rowIndex] || [];
    for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
      const fieldName = identifyHeaderField(row[columnIndex]);
      if (fieldName && columns[fieldName] === undefined) {
        columns[fieldName] = columnIndex;
      }
    }
    const matchCount = requiredFields.filter((field) => columns[field] !== undefined).length;
    if (matchCount >= minMatches) {
      return { headerRowIndex: rowIndex, columns };
    }
  }
  return null;
}

function identifyHeaderField(value) {
  const header = normalizeHeader(value);
  if (!header) {
    return "";
  }
  for (const [fieldName, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.some((alias) => normalizeHeader(alias) === header)) {
      return fieldName;
    }
  }
  return "";
}

function readRecordFromRow(row, columns) {
  const record = {};
  for (const [fieldName, columnIndex] of Object.entries(columns || {})) {
    record[fieldName] = row?.[columnIndex] ?? "";
  }
  return record;
}

function createEmptyLookup(type) {
  return {
    type,
    rowCount: 0,
    warnings: [],
    byPo: new Map(),
    byFactory: new Map(),
    byWorking: new Map(),
    ambiguousFactories: new Set(),
  };
}

function stripDataUrlPrefix(value) {
  return String(value || "").replace(/^data:[^,]+,/i, "");
}

function normalizeHeader(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[#/\\_.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePoNumber(value) {
  const normalized = normalizeText(value)
    .replace(/\s+/g, "")
    .replace(/^O(?=\d)/i, "0")
    .replace(/\.0+$/, "");
  const match = normalized.match(/\b(?:0\d{8,11}|[1-9]\d{8,11})\b/);
  return match?.[0] || normalized.replace(/^#+/, "");
}

function normalizeWorkingNumber(value) {
  const normalized = normalizeText(value).replace(/\s+/g, "").toUpperCase();
  const match = normalized.match(/\bRC[A-Z0-9]{6,}\b/i);
  return match?.[0]?.toUpperCase() || normalized.replace(/^#+/, "");
}

function normalizePoKey(value) {
  return normalizePoNumber(value).toUpperCase();
}

function normalizeFactoryKey(value) {
  return normalizeText(value).replace(/\s+/g, "").toUpperCase();
}

function normalizeWorkingKey(value) {
  return normalizeWorkingNumber(value).toUpperCase();
}
