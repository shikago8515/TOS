import { normalizeTicketPoItems } from "./ticket-fields.mjs";

export async function prepareEarlyHoldShipmentSections(target) {
  if (!target || typeof target.locator !== "function") {
    return;
  }
  for (const selector of [
    "[id*='--requestedUpdateTable']",
    "[id*='--outcomeTable']",
    "[id*='--listComments']",
  ]) {
    const section = target.locator(selector).first();
    if (await section.count().catch(() => 0) <= 0) {
      continue;
    }
    await section.scrollIntoViewIfNeeded().catch(() => {});
    if (typeof target.waitForTimeout === "function") {
      await target.waitForTimeout(250).catch(() => {});
    }
  }
}

export async function extractEarlyHoldShipmentFieldsFromBusinessFrame(target, options = {}) {
  const emptyResult = {
    originalMot: "",
    podd: "",
    requestReason: "",
    requestedPodd: "",
    customerComments: "",
    poItems: [],
  };
  if (!target || typeof target.evaluate !== "function") {
    return emptyResult;
  }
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
      return /^(?:-|–|—|Empty Value)$/i.test(normalized) ? "" : normalized;
    };
    const textOf = (element) => cleanValue(
      element?.innerText || element?.textContent || element?.value || ""
    );
    const firstPo = (value) => normalize(value).match(/\b(?:0\d{8,11}|[1-9]\d{8,11})\b/)?.[0] || "";
    const queryAll = (root, selector) => {
      try {
        return root?.querySelectorAll ? [...root.querySelectorAll(selector)] : [];
      } catch {
        return [];
      }
    };
    const queryOne = (root, selector) => {
      try {
        return root?.querySelector?.(selector) || null;
      } catch {
        return null;
      }
    };
    const objectPage = document.getElementById("__component1---ObjectPage")
      || document.getElementById("__component0---ObjectPage")
      || document.querySelector("[id$='---ObjectPage']")
      || document.body;
    const requestedUpdateTable = queryOne(objectPage, "[id*='--requestedUpdateTable']")
      || document.querySelector("[id*='--requestedUpdateTable']");
    const poItemsByNumber = new Map();
    let originalMot = "";
    let podd = "";
    let requestReason = "";

    const addRequestedUpdate = (values = {}, rowIndex = 0) => {
      const normalizedValues = {
        originalMot: cleanValue(values.originalMot),
        podd: cleanValue(values.podd),
        requestReason: cleanValue(values.requestReason),
      };
      originalMot = originalMot || normalizedValues.originalMot;
      podd = podd || normalizedValues.podd;
      requestReason = requestReason || normalizedValues.requestReason;
      const poNumber = firstPo(values.poNumber)
        || suppliedPoNumbers[rowIndex]
        || (suppliedPoNumbers.length === 1 ? suppliedPoNumbers[0] : "");
      if (!poNumber) {
        return;
      }
      const existing = poItemsByNumber.get(poNumber) || {
        poNumber,
        originalMot: "",
        podd: "",
        requestReason: "",
      };
      existing.originalMot = existing.originalMot || normalizedValues.originalMot;
      existing.podd = existing.podd || normalizedValues.podd;
      existing.requestReason = existing.requestReason || normalizedValues.requestReason;
      poItemsByNumber.set(poNumber, existing);
    };

    if (requestedUpdateTable) {
      const headers = queryAll(
        requestedUpdateTable,
        "th[role='columnheader'], thead th, [role='columnheader']"
      );
      const headerIndex = (pattern) => {
        const header = headers.find((element) => pattern.test([
          element?.id,
          element?.getAttribute?.("data-sap-ui-column"),
          element?.getAttribute?.("title"),
          textOf(element),
        ].filter(Boolean).join(" ")));
        const ariaIndex = Number(header?.getAttribute?.("aria-colindex"));
        if (Number.isFinite(ariaIndex) && ariaIndex > 0) {
          return ariaIndex - 1;
        }
        return header ? headers.indexOf(header) : -1;
      };
      const indexes = {
        originalMot: headerIndex(/modeOfTransportExternal_name|Original\s*MOT/i),
        podd: headerIndex(/purchaseOrderDeliveryDate|\bPODD\b/i),
        requestReason: headerIndex(/RequestReasonLabel|Request\s*Reason/i),
      };
      const rows = [...new Set(queryAll(
        requestedUpdateTable,
        "tbody tr, tr.sapMListTblRow, tr[role='row']"
      ))];
      rows.forEach((row, rowIndex) => {
        const cells = queryAll(row, "td[role='gridcell'], td.sapMListTblCell, td, [role='gridcell']");
        if (cells.length === 0) {
          return;
        }
        const semanticCell = (suffix, fallbackIndex) => queryOne(
          row,
          `[data-sap-ui-column*='${suffix}']`
        ) || (fallbackIndex >= 0 ? cells[fallbackIndex] : null);
        const poCell = [
          "purchaseOrderNumber",
          "POContractNumber",
          "s4PONumber",
          "marketPurchaseOrderNumber",
        ].map((suffix) => queryOne(row, `[data-sap-ui-column*='${suffix}']`)).find(Boolean);
        addRequestedUpdate({
          poNumber: textOf(poCell) || firstPo(textOf(row)),
          originalMot: textOf(semanticCell(
            "requestedUpdateTable-modeOfTransportExternal_name",
            indexes.originalMot
          )),
          podd: textOf(semanticCell(
            "requestedUpdateTable-purchaseOrderDeliveryDate",
            indexes.podd
          )),
          requestReason: textOf(semanticCell(
            "requestedUpdateTable-RequestReasonLabel",
            indexes.requestReason
          )),
        }, rowIndex);
      });

      const readRecordValue = (source, keys, depth = 0, seen = new Set()) => {
        if (!source || typeof source !== "object" || depth > 4 || seen.has(source)) {
          return "";
        }
        seen.add(source);
        for (const key of keys) {
          const value = source[key];
          if (value != null && typeof value !== "object" && cleanValue(value)) {
            return cleanValue(value);
          }
        }
        for (const value of Object.values(source)) {
          if (!value || typeof value !== "object") {
            continue;
          }
          const nested = readRecordValue(value, keys, depth + 1, seen);
          if (nested) {
            return nested;
          }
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
        try {
          record = context?.getObject?.() || null;
        } catch {
          record = null;
        }
        if (!record) {
          return;
        }
        addRequestedUpdate({
          poNumber: readRecordValue(record, [
            "POContractNumber",
            "purchaseOrderNumber",
            "s4PONumber",
            "marketPurchaseOrderNumber",
          ]),
          originalMot: readRecordValue(record, [
            "modeOfTransportExternal_name",
            "modeOfTransportExternalName",
            "OriginalMOT",
          ]),
          podd: readRecordValue(record, [
            "purchaseOrderDeliveryDate",
            "PODD",
          ]),
          requestReason: readRecordValue(record, [
            "RequestReasonLabel",
            "requestReason",
          ]),
        }, rowIndex);
      });
    }

    let requestedPodd = "";
    const outcomeLabels = queryAll(
      objectPage,
      "[id*='columnListItemName-'][id*='outcomeTable']"
    );
    for (const label of outcomeLabels) {
      if (!/^Requested\s+PODD$/i.test(textOf(label))) {
        continue;
      }
      const valueId = String(label.id || "").replace("columnListItemName", "columnListItemValue");
      requestedPodd = textOf(document.getElementById(valueId));
      const row = label.closest?.("tr, [role='row']") || null;
      if (!requestedPodd && row) {
        const cells = queryAll(row, "td[role='gridcell'], td, [role='gridcell']");
        requestedPodd = cells.map(textOf).find((value) => (
          value && !/^Requested\s+PODD$/i.test(value)
        )) || "";
      }
      if (requestedPodd) {
        break;
      }
    }

    const comments = [];
    for (const element of queryAll(
      objectPage,
      "[id*='--listComments-'][id$='-realtext'], .sapMFeedListItem [id$='-realtext'], .sapMFeedListItemTextString"
    )) {
      const value = textOf(element);
      if (value && !comments.includes(value)) {
        comments.push(value);
      }
    }

    return {
      originalMot,
      podd,
      requestReason,
      requestedPodd,
      customerComments: comments.join(" | "),
      poItems: Array.from(poItemsByNumber.values()),
    };
  }, { knownPoNumbers }).catch(() => emptyResult);
}
