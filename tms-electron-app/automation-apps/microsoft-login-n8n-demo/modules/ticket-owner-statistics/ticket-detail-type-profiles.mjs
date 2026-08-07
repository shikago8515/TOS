const freezeSelectors = (selectors) => Object.freeze(
  Object.fromEntries(Object.entries(selectors).map(([key, value]) => [
    key,
    Object.freeze(Array.isArray(value) ? [...value] : [value]),
  ]))
);

const profile = (branchId, taskType, selectors, options = {}) => Object.freeze({
  branchId,
  taskType,
  implemented: options.implemented !== false,
  lookupPolicy: options.lookupPolicy || "none",
  selectors: freezeSelectors(selectors),
});

// SAP Ticket Owner Statistics detail-page profiles. Keep every Task Type in a
// separate immutable component so a future SAP UI change can be repaired for
// one branch without changing the other branches' extraction logic.
export const TICKET_DETAIL_TYPE_PROFILES = Object.freeze([
  profile("A", "Provide Feedback", {
    taskType: "#__title0-inner",
    request: [
      "#__component1---ObjectPage--titleExpandedHeading-inner",
      "#__component1---ObjectPage--titleSnappedHeading-inner",
      "#__component0---ObjectPage--titleExpandedHeading-inner",
      "#__component0---ObjectPage--titleSnappedHeading-inner",
    ],
    caseNumber: [
      "#__component1---ObjectPage--btpTicketNumberSmartField-text",
      "#__component0---ObjectPage--btpTicketNumberSmartField-text",
    ],
    poNumber: [
      "#__component1---ObjectPage--purchaseOrderNumberSmartField-text",
      "#__component0---ObjectPage--purchaseOrderNumberSmartField-text",
    ],
    factory: [
      "#__component1---ObjectPage--factoryCodeSmartField-text",
      "#__component0---ObjectPage--factoryCodeSmartField-text",
    ],
    workingNumber: [
      "#__component1---ObjectPage--workingNumberSmartField-text",
      "#__component0---ObjectPage--workingNumberSmartField-text",
    ],
    originalMotColumn: "#__component0---ObjectPage--requestedUpdateTable-modeOfTransportExternal_name",
    crdColumn: "#__component0---ObjectPage--requestedUpdateTable-customerRequestedDate",
    poddColumn: "#__component0---ObjectPage--requestedUpdateTable-purchaseOrderDeliveryDate",
    requestReasonColumn: "#__component0---ObjectPage--requestedUpdateTable-RequestReasonLabel",
    requestedMotValue: "[id^='__component0---ObjectPage--columnListItemValue-'][id*='outcomeTable']",
    requestedPoddValue: "[id^='__component0---ObjectPage--columnListItemValue-'][id*='outcomeTable']",
    customerComments: "[id^='__component0---ObjectPage--item-'][id*='listComments'][id$='-realtext']",
  }, { lookupPolicy: "optional-factory-price-by-working-and-factory" }),
  profile("B", "Review Main Ticket Resolution", {
    taskType: "#__title0-inner",
    request: "#__xmlview3--smartfield.RequestCategory_ID-text",
    caseNumber: "#__xmlview3--header-innerTitle",
    poNumber: "[data-sap-ui-colid='__xmlview3--smartTable.PODetails-POContractNumber']",
    workingNumber: "[data-sap-ui-colid='__xmlview3--smartTable.PODetails-POsWithItemAttributes_workingNumber']",
  }),
  profile("C", "Review Sub-Ticket Resolution", {
    taskType: "#__title0-inner",
    request: "#__xmlview3--smartfield.requestArea-text",
    caseNumber: "#__xmlview3--header-innerTitle",
    poNumber: ".sapUiTableCellInner [id^='__field0-'][id$='-text']",
  }, { lookupPolicy: "optional-release-and-factory-price" }),
  profile("D", "Handle Request", {
    taskType: "#__title0-inner",
    request: "#__xmlview3--smartfield.requestArea-text",
    caseNumber: "#__xmlview3--header-innerTitle",
    poNumber: ".sapUiTableCellInner [id^='__field0-'][id$='-text']",
  }),
  profile("E", "Provide Final Cost", {
    taskType: "#__title0-inner",
  }, { implemented: false }),
  profile("F", "Proceed with Request", {
    taskType: "#__title0-inner",
    request: "#__component1---ObjectPage--titleExpandedHeading-inner",
    caseNumber: "#__component1---ObjectPage--btpTicketNumberSmartField-text",
    poNumber: "#__component1---ObjectPage--purchaseOrderNumberSmartField-text",
    factory: "#__component1---ObjectPage--factoryCodeSmartField-text",
    workingNumber: "#__component1---ObjectPage--workingNumberSmartField-text",
  }),
  profile("G", "Update System and Proceed with Request", {
    taskType: "#__title0-inner",
    request: "#__component0---ObjectPage--titleExpandedHeading-inner",
    caseNumber: "#__component0---ObjectPage--btpTicketNumberSmartField-text",
    poNumber: "#__component0---ObjectPage--purchaseOrderNumberSmartField-text",
    factory: "#__component0---ObjectPage--factoryCodeSmartField-text",
    workingNumber: "#__component0---ObjectPage--workingNumberSmartField-text",
  }),
  profile("H", "Provide Information", {
    taskType: "#__title0-inner",
    request: "#__xmlview3--smartfield.requestArea-text",
    caseNumber: "#__xmlview3--header-innerTitle",
    poNumber: "[data-sap-ui-colid='__xmlview3--smartTable.PODetails-POContractNumber']",
  }),
]);

export function getTicketDetailTypeProfile(taskType) {
  const normalized = String(taskType || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!normalized) return null;
  return TICKET_DETAIL_TYPE_PROFILES.find((candidate) => (
    candidate.taskType.toLowerCase() === normalized
  )) || null;
}
