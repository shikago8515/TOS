export function createShippingRequestUpdateId(now = Date.now(), ordinal = 0) {
  return Math.abs((Number(now) + Number(ordinal || 0)) % 2_000_000_000) || 1;
}

export function extractPackByScanSessionToken(value) {
  const text = String(value || "");
  const patterns = [
    /["']sToken["']\s*[,=:]\s*["']([^"']+)["']/i,
    /\bsToken\s*[:=]\s*["']([^"']+)["']/i,
    /[?&]sToken=([^&"'\\\s]+)/i,
    /\bsToken\s*\)\s*;?\s*["']([^"']+)["']/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return decodeTokenCandidate(match[1]);
  }
  for (const assignment of collectBootstrapAssignments(text)) {
    if (/(?:^|_)(?:s?token|sessiontoken|csrftoken)(?:$|_)/i.test(assignment.name)) {
      const candidate = decodeJavaScriptStringLiteral(assignment.literal);
      if (candidate) return candidate;
    }
  }
  return "";
}

export function summarizePackByScanBootstrap(value) {
  const text = String(value || "");
  const tokenIndex = text.search(/sToken/i);
  const start = tokenIndex >= 0 ? Math.max(0, tokenIndex - 120) : 0;
  const excerpt = text.slice(start, start + 500)
    .replace(/(["'])(?=[^"']{8,}\1)[^"']+/g, "$1[REDACTED]")
    .replace(/[A-Za-z0-9_=-]{20,}/g, "[REDACTED]");
  return {
    byteLength: Buffer.byteLength(text),
    hasSTokenMarker: tokenIndex >= 0,
    assignments: collectBootstrapAssignments(text).map((item) => {
      const decoded = decodeJavaScriptStringLiteral(item.literal);
      return {
        name: item.name,
        valueLength: decoded.length,
        rootFields: summarizeJsonRootFields(decoded),
        sensitiveNamedFields: summarizeJsonFieldStructure(decoded).filter((field) => (
          /token|session|csrf|security|auth/i.test(field.path)
        )),
      };
    }),
    excerpt,
  };
}

export function buildShipmentScanQuery(poNo) {
  return {
    $t: "PackAppRepositoryFilterJM",
    task: "shipUnScan",
    scannerType: "MANUAL",
    poNum: String(poNo || "").trim(),
    plRef: null,
    range: null,
    xOfYRange: null,
    buyerName: null,
    sellerName: null,
    factoryName: null,
    equipmentRef: null,
    executionDateDays: 60,
    cartonFilter: null,
  };
}

export function collectShipmentScanCartonRanges(responseValue) {
  return Array.isArray(responseValue?.queryResult?.$c)
    ? responseValue.queryResult.$c.filter((item) => item?.$t === "CartonRangeJM")
    : [];
}

export function buildChangeEquipmentUpdate(responseValue, changeEquipmentId, options = {}) {
  const equipmentId = String(changeEquipmentId || "").trim();
  if (!equipmentId) throw new Error("Shipping request mode change equipment ID is empty.");
  const ranges = collectShipmentScanCartonRanges(responseValue);
  if (ranges.length === 0) throw new Error("Shipping request mode query returned no carton ranges.");
  const entries = ranges.map((range) => {
    const count = Math.max(1, Number(range?.count || 1));
    const metadata = structuredCloneSafe(range?.metadata || {});
    metadata.bits ||= {};
    metadata.facts ||= {};
    metadata.adjs ||= {};
    metadata.facts.EQUPMENTNUM = {
      [equipmentId]: count > 1 ? `0-${count - 1}` : "0",
    };
    return {
      $t: "RangeUpdateEntryJM",
      refId: range.$k,
      updatedAt: Number(range.modifyRevision || 0),
      lpnFrom: String(range.lpnFrom || ""),
      lpnTo: String(range.lpnTo || ""),
      lpnSerialFrom: Number(range.lpnSerialFrom || 0),
      lpnSerialTo: Number(range.lpnSerialTo || 0),
      count,
      capabilityLkUp: String(range.capabilityLkUp || ""),
      serializedSchemeType: String(range.schemeType || ""),
      metadata,
    };
  });
  return {
    $t: "Container",
    $c: [{
      $t: "PackAppUpdateJM",
      updateId: options.updateId || createShippingRequestUpdateId(options.now, options.ordinal),
      updateTask: 19,
      updateEntry: { $t: "Container", $c: entries },
      desktopConnectionType: "webExt",
      duUserOSName: null,
      duUserOSArch: null,
      duUserOSVersion: null,
      duUserNETVersions: null,
      duVersion: null,
    }],
  };
}

export function buildCreateShipmentQuery(changeEquipmentId) {
  return {
    $t: "PackAppRepositoryFilterJM",
    returnType: "EquipmentJM",
    task: "manifest",
    equipmentIncludeDests: false,
    equipmentIncludePoNumbers: true,
    equipmentIncludeCustomCartonGrouping: "false",
    withLabelDef: false,
    poNum: null,
    plRef: null,
    cartonType: null,
    range: null,
    buyerName: null,
    sellerName: null,
    factoryName: null,
    cartonFilter: null,
    equipmentRef: String(changeEquipmentId || "").trim(),
    executionDateDays: 601,
  };
}

export function buildCreateShipmentQueryByPo(poNo) {
  return {
    ...buildCreateShipmentQuery(""),
    poNum: String(poNo || "").trim(),
    equipmentRef: null,
  };
}

export function buildCreateShipmentUpdate(responseValue, targetPoNos = [], options = {}) {
  const targetSet = new Set((targetPoNos || []).map((value) => String(value || "").trim()).filter(Boolean));
  const equipmentRows = Array.isArray(responseValue?.queryResult?.$c)
    ? responseValue.queryResult.$c.filter((item) => item?.$t === "EquipmentJM")
    : [];
  const entries = [];
  for (const equipment of equipmentRows) {
    const poNums = String(equipment?.poNums || "").split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean);
    if (targetSet.size > 0 && !poNums.some((poNo) => targetSet.has(poNo))) continue;
    const executionRows = Array.isArray(equipment?.execEquipment?.$c) ? equipment.execEquipment.$c : [];
    for (const execution of executionRows) {
      entries.push({
        $t: "PackingManifestCreateEntryJM",
        refId: execution.execEquipmentUID,
        execEquipment: {
          $t: "ExecutionEquipmentJM",
          execEquipmentUID: execution.execEquipmentUID,
          packingExecUID: execution.packingExecUID,
          cleanPlanRef: String(execution.cleanPlanRef || equipment.cleanPlanRef || ""),
        },
        customGrouping: null,
        poNums: poNums.join(","),
      });
    }
  }
  if (entries.length === 0) {
    const diagnostics = equipmentRows.slice(0, 5).map((equipment) => ({
      equipmentRef: String(
        equipment?.equipmentRef
          || equipment?.equipmentNum
          || equipment?.equipmentNumber
          || equipment?.equipmentId
          || "",
      ),
      poNums: String(equipment?.poNums || ""),
      executionCount: Array.isArray(equipment?.execEquipment?.$c)
        ? equipment.execEquipment.$c.length
        : 0,
    }));
    throw new Error(
      `Shipping request mode equipment query returned no matching manifest entries: ${JSON.stringify(diagnostics)}`,
    );
  }
  return {
    $t: "Container",
    $c: [{
      $t: "PackingManifestCreateRequestJM",
      updateId: options.updateId || createShippingRequestUpdateId(options.now, options.ordinal),
      updateTask: 4,
      useSysUid: true,
      updateEntry: { $t: "Container", $c: entries },
      isNewManifest: true,
      desktopConnectionType: "webExt",
      duUserOSName: null,
      duUserOSArch: null,
      duUserOSVersion: null,
      duUserNETVersions: null,
      duVersion: null,
    }],
  };
}

export function isPackByScanUpdateSuccessful(responseValue) {
  if (Number(responseValue?.$s || 0) === 200 && Number(responseValue?.conflictCount || 0) === 0) return true;
  const entries = Object.values(responseValue?.responseMap?.$c || {});
  return entries.length > 0 && entries.every((entry) => Number(entry?.$s || 0) === 200);
}

export function findPackingManifestKey(value) {
  const visited = new Set();
  const visit = (current, key = "") => {
    if (current == null) return "";
    if (typeof current === "string") {
      const match = current.match(/PackingManifest[^\s'\"]*[?&]key=(\d+)/i) || current.match(/^\d{9,}$/);
      return match ? (match[1] || match[0]) : "";
    }
    if (typeof current === "number" && /(?:manifest|document|root).*?(?:id|key|uid)/i.test(key)) {
      return String(current);
    }
    if (typeof current !== "object" || visited.has(current)) return "";
    visited.add(current);
    for (const [childKey, child] of Object.entries(current)) {
      const found = visit(child, childKey);
      if (found) return found;
    }
    return "";
  };
  return visit(value);
}

function structuredCloneSafe(value) {
  return value == null ? {} : JSON.parse(JSON.stringify(value));
}

function decodeTokenCandidate(value) {
  const raw = String(value || "").replace(/\\x([0-9a-f]{2})/gi, "%$1");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function collectBootstrapAssignments(text) {
  const assignments = [];
  const pattern = /__TC_djb(?:\.([A-Za-z_$][\w$]*)|\[(["'])([^"']+)\2\])\s*=\s*((?:"(?:\\.|[^"\\])*")|(?:'(?:\\.|[^'\\])*'))/g;
  for (const match of String(text || "").matchAll(pattern)) {
    assignments.push({
      name: match[1] || match[3] || "",
      literal: match[4] || "",
    });
  }
  return assignments;
}

function decodeJavaScriptStringLiteral(literal) {
  const raw = String(literal || "");
  if (!raw) return "";
  try {
    if (raw.startsWith('"')) return JSON.parse(raw);
    if (raw.startsWith("'")) {
      return JSON.parse(`"${raw.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`);
    }
  } catch {
    return raw.slice(1, -1);
  }
  return raw;
}

function summarizeJsonFieldStructure(value) {
  const normalized = normalizeEscapedJsonPunctuation(value);
  let parsed;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    return [];
  }
  const fields = [];
  const visit = (current, path = "$") => {
    if (fields.length >= 240) return;
    if (Array.isArray(current)) {
      fields.push({ path, type: "array", length: current.length });
      current.slice(0, 3).forEach((item, index) => visit(item, `${path}[${index}]`));
      return;
    }
    if (current && typeof current === "object") {
      const entries = Object.entries(current);
      fields.push({ path, type: "object", length: entries.length });
      if (entries.length > 80) return;
      for (const [name, item] of entries) visit(item, `${path}.${name}`);
      return;
    }
    fields.push({
      path,
      type: current === null ? "null" : typeof current,
      ...(typeof current === "string" ? { length: current.length } : {}),
    });
  };
  visit(parsed);
  return fields;
}

function summarizeJsonRootFields(value) {
  const normalized = normalizeEscapedJsonPunctuation(value);
  let parsed;
  try {
    parsed = JSON.parse(normalized);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  return Object.entries(parsed).map(([name, item]) => ({
    name,
    type: Array.isArray(item) ? "array" : item === null ? "null" : typeof item,
    ...(typeof item === "string" || Array.isArray(item) ? { length: item.length } : {}),
  }));
}

function normalizeEscapedJsonPunctuation(value) {
  return String(value || "")
    .replace(/\\u002c/gi, ",")
    .replace(/\\u003a/gi, ":")
    .replace(/\\u005b/gi, "[")
    .replace(/\\u005d/gi, "]")
    .replace(/\\u007b/gi, "{")
    .replace(/\\u007d/gi, "}");
}
