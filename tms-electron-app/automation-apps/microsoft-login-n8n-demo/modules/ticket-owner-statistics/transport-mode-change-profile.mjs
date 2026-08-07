import { normalizeTicketPoItems } from "./ticket-fields.mjs";

export async function prepareTransportModeChangeSections(target) {
  if (!target || typeof target.locator !== "function") return;
  for (const selector of [
    "[id*='--requestedUpdateTable']",
    "[id*='--outcomeTable']",
    "[id*='--listComments']",
  ]) {
    const section = target.locator(selector).first();
    if (await section.count().catch(() => 0) <= 0) continue;
    await section.scrollIntoViewIfNeeded().catch(() => {});
    if (typeof target.waitForTimeout === "function") {
      await target.waitForTimeout(250).catch(() => {});
    }
  }
}

// Read-only diagnostic fallback for the real Transport Mode Change object page.
// The normal Ticket ownership run uses the OData parser and does not open this page.
export async function extractTransportModeChangeFieldsFromBusinessFrame(target, options = {}) {
  const emptyResult = {
    originalMot: "",
    crd: "",
    podd: "",
    requestReason: "",
    requestedMot: "",
    customerComments: "",
    poItems: [],
  };
  if (!target || typeof target.evaluate !== "function") return emptyResult;

  const knownPoNumbers = normalizeTicketPoItems(
    options.poItems,
    options.poNumbers,
    options.poNumber
  ).map((item) => item.poNumber);

  return await target.evaluate(({ knownPoNumbers: suppliedPoNumbers }) => {
    const normalize = (value) => String(value ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const cleanValue = (value) => {
      const normalized = normalize(value);
      return /^(?:-|–|Empty Value|空值|无数据)$/i.test(normalized) ? "" : normalized;
    };
    const textOf = (element) => cleanValue(
      element?.innerText || element?.textContent || element?.value || ""
    );
    const firstPo = (value) => normalize(value)
      .match(/\b(?:0\d{8,11}|[1-9]\d{8,11})\b/)?.[0] || "";
    const queryAll = (root, selector) => {
      try { return root?.querySelectorAll ? [...root.querySelectorAll(selector)] : []; }
      catch { return []; }
    };
    const queryOne = (root, selector) => {
      try { return root?.querySelector?.(selector) || null; }
      catch { return null; }
    };
    const objectPage = document.getElementById("__component1---ObjectPage")
      || document.getElementById("__component0---ObjectPage")
      || document.querySelector("[id$='---ObjectPage']")
      || document.body;
    const requestedUpdateTable = queryOne(objectPage, "[id*='--requestedUpdateTable']")
      || document.querySelector("[id*='--requestedUpdateTable']");
    const poItemsByNumber = new Map();
    let originalMot = "";
    let crd = "";
    let podd = "";
    let requestReason = "";

    const addRequestedUpdate = (values = {}, rowIndex = 0) => {
      const normalizedValues = {
        originalMot: cleanValue(values.originalMot),
        crd: cleanValue(values.crd),
        podd: cleanValue(values.podd),
        requestReason: cleanValue(values.requestReason),
      };
      originalMot = originalMot || normalizedValues.originalMot;
      crd = crd || normalizedValues.crd;
      podd = podd || normalizedValues.podd;
      requestReason = requestReason || normalizedValues.requestReason;
      const poNumber = firstPo(values.poNumber)
        || suppliedPoNumbers[rowIndex]
        || (suppliedPoNumbers.length === 1 ? suppliedPoNumbers[0] : "");
      if (!poNumber) return;
      const existing = poItemsByNumber.get(poNumber) || {
        poNumber,
        originalMot: "",
        crd: "",
        podd: "",
        requestReason: "",
      };
      existing.originalMot ||= normalizedValues.originalMot;
      existing.crd ||= normalizedValues.crd;
      existing.podd ||= normalizedValues.podd;
      existing.requestReason ||= normalizedValues.requestReason;
      poItemsByNumber.set(poNumber, existing);
    };

    if (requestedUpdateTable) {
      const rows = [...new Set(queryAll(
        requestedUpdateTable,
        "tbody tr.sapMListTblRow, tbody tr[role='row'], tr.sapMListTblRow"
      ))];
      rows.forEach((row, rowIndex) => {
        const semanticValues = {};
        for (const popin of queryAll(row, ".sapMListTblSubCntRow")) {
          const label = textOf(queryOne(popin, ".sapMListTblSubCntHdr"));
          const value = textOf(queryOne(popin, ".sapMListTblSubCntVal"));
          if (/^Original\s+MOT$/i.test(label)) semanticValues.originalMot = value;
          else if (/^CRD$/i.test(label)) semanticValues.crd = value;
          else if (/^PODD$/i.test(label)) semanticValues.podd = value;
          else if (/^Request\s+Reason$/i.test(label)) semanticValues.requestReason = value;
        }
        const semanticCell = (suffix) => textOf(queryOne(
          row,
          `[data-sap-ui-column*='${suffix}']`
        ));
        addRequestedUpdate({
          poNumber: semanticCell("purchaseOrderNumber") || firstPo(textOf(row)),
          originalMot: semanticValues.originalMot
            || semanticCell("requestedUpdateTable-modeOfTransportExternal_name"),
          crd: semanticValues.crd
            || semanticCell("requestedUpdateTable-customerRequestedDate"),
          podd: semanticValues.podd
            || semanticCell("requestedUpdateTable-purchaseOrderDeliveryDate"),
          requestReason: semanticValues.requestReason
            || semanticCell("requestedUpdateTable-RequestReasonLabel"),
        }, rowIndex);
      });

      const readRecordValue = (source, keys, depth = 0, seen = new Set()) => {
        if (!source || typeof source !== "object" || depth > 4 || seen.has(source)) return "";
        seen.add(source);
        for (const key of keys) {
          const value = source[key];
          if (value != null && typeof value !== "object" && cleanValue(value)) {
            return cleanValue(value);
          }
        }
        for (const value of Object.values(source)) {
          const nested = readRecordValue(value, keys, depth + 1, seen);
          if (nested) return nested;
        }
        return "";
      };
      const tableControl = requestedUpdateTable.id
        ? window.sap?.ui?.getCore?.()?.byId?.(requestedUpdateTable.id)
        : null;
      const binding = tableControl?.getBinding?.("items") || tableControl?.getBinding?.("rows");
      let contexts = [];
      try {
        contexts = binding?.getCurrentContexts?.()
          || binding?.getContexts?.(0, Number(binding?.getLength?.()) || 200)
          || [];
      } catch {
        contexts = [];
      }
      contexts.forEach((context, rowIndex) => {
        let record = null;
        try { record = context?.getObject?.() || null; } catch { record = null; }
        if (!record) return;
        addRequestedUpdate({
          poNumber: readRecordValue(record, [
            "POContractNumber", "purchaseOrderNumber", "s4PONumber", "marketPurchaseOrderNumber",
          ]),
          originalMot: readRecordValue(record, [
            "modeOfTransportExternal_name", "modeOfTransportExternalName", "OriginalMOT",
          ]),
          crd: readRecordValue(record, ["customerRequestedDate", "CRD"]),
          podd: readRecordValue(record, ["purchaseOrderDeliveryDate", "PODD"]),
          requestReason: readRecordValue(record, ["RequestReasonLabel", "requestReason"]),
        }, rowIndex);
      });
    }

    let requestedMot = "";
    for (const label of queryAll(objectPage, "[id*='columnListItemName-'][id*='outcomeTable']")) {
      if (!/^Requested\s+MOT$/i.test(textOf(label))) continue;
      const valueId = String(label.id || "").replace("columnListItemName", "columnListItemValue");
      requestedMot = textOf(document.getElementById(valueId));
      if (!requestedMot) {
        const row = label.closest?.("tr, [role='row']");
        requestedMot = queryAll(row, "td[role='gridcell'], td, [role='gridcell']")
          .map(textOf)
          .find((value) => value && !/^Requested\s+MOT$/i.test(value)) || "";
      }
      if (requestedMot) break;
    }

    const comments = [];
    for (const element of queryAll(
      objectPage,
      "[id*='--listComments-'][id$='-realtext'], .sapMFeedListItem [id$='-realtext'], .sapMFeedListItemTextString"
    )) {
      const value = textOf(element);
      if (value && !comments.includes(value)) comments.push(value);
    }

    return {
      originalMot,
      crd,
      podd,
      requestReason,
      requestedMot,
      customerComments: comments.join(" | "),
      poItems: Array.from(poItemsByNumber.values()),
    };
  }, { knownPoNumbers }).catch(() => emptyResult);
}
