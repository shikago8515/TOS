import { persistTicketOwnerStatisticsArtifacts } from "./artifacts.mjs";
import { collectTicketOwnerStatistics } from "./task-center-page.mjs";
import { resolveTicketOwnerRows } from "./ticket-fields.mjs";
import {
  applyTicketOwnerBrowserMetadata,
  createTicketOwnerBrowserRunOptions,
} from "./browser-policy.mjs";
import {
  buildTicketOwnerExcelLookups,
  enrichTicketOwnerRowsWithExcelLookups,
} from "./excel-lookups.mjs";

const UNLIMITED_TICKET_COUNT = Number.MAX_SAFE_INTEGER;

export async function runTicketOwnerStatisticsWorkflow(deps, { activeRun, runOptions, body, moduleDefinition, reportProgress }) {
  const excelLookups = buildTicketOwnerExcelLookups(deps.xlsx, body);

  if (body?.simulate === true) {
    const collection = buildSimulatedTicketOwnerStatistics(body, excelLookups);
    const artifacts = await persistTicketOwnerStatisticsArtifacts(deps, collection);
    return buildWorkflowResult({
      loginSuccess: true,
      finalUrl: "simulation://sap-btp-task-center",
      message: "模拟请求已生成 Ticket ownership Excel。",
      moduleDefinition,
      collection: {
        ...collection,
        artifacts,
      },
      workflowMode: "ticket-owner-statistics-simulated",
      simulated: true,
    });
  }

  const ticketOwnerRunOptions = createTicketOwnerBrowserRunOptions(runOptions);
  applyTicketOwnerBrowserMetadata(activeRun, ticketOwnerRunOptions);

  const loginResult = await deps.runLogin([], {
    ...ticketOwnerRunOptions,
    activeRun,
    maxTicketCount: normalizeTicketLimit(body?.maxTicketCount),
    maxTicketAttemptCount: normalizePositiveInteger(body?.maxTicketAttemptCount, undefined),
    detailConcurrency: normalizePositiveInteger(body?.detailConcurrency, 6),
    requestLookupTaskTimeoutMs: normalizePositiveInteger(body?.requestLookupTaskTimeoutMs, 120000),
    navigationTimeoutMs: normalizePositiveInteger(body?.navigationTimeoutMs, 300000),
    detailPageTimeoutMs: normalizePositiveInteger(body?.detailPageTimeoutMs, 300000),
    keepBrowserOpenOnErrorMs: normalizeNonNegativeInteger(
      body?.keepBrowserOpenOnErrorMs,
      runOptions.keepBrowserOpenOnErrorMs
    ),
    // Closing the visible browser is an explicit stop signal for this module.
    // A whole-workflow browser recovery would discard the in-memory detail
    // checkpoint and re-crawl tickets that were already completed.
    recoverBrowserSessionOnClose: body?.recoverBrowserSessionOnClose === true,
    requestFirst: body?.requestFirst !== false,
    diagnoseOnly: body?.diagnoseOnly === true,
    diagnoseOpenUiLinks: body?.diagnoseOpenUiLinks === true,
    diagnoseAppSources: body?.diagnoseAppSources === true,
    diagnoseSkipODataLookup: body?.diagnoseSkipODataLookup === true,
    diagnoseWorkflowTaskOnly: body?.diagnoseWorkflowTaskOnly === true,
    diagnoseUiLinkCount: normalizePositiveInteger(body?.diagnoseUiLinkCount, undefined),
    diagnoseUiLinkWaitMs: normalizePositiveInteger(body?.diagnoseUiLinkWaitMs, undefined),
    detailFirst: body?.detailFirst === true,
    sampleAcrossBranches: body?.sampleAcrossBranches === true,
    excelLookups,
    reportProgress,
    workflowMode: "ticket-owner-statistics",
    workflowLabel: moduleDefinition.title,
    successMessage: "已完成 SAP BTP ticket 归属采集，并生成 Ticket ownership Excel。",
    afterLogin: async (page, options) => {
      const collection = await collectTicketOwnerStatistics(page, options);
      const artifacts = await persistTicketOwnerStatisticsArtifacts(deps, collection);
      return {
        ...collection,
        artifacts,
      };
    },
  });

  const collection = loginResult.workflowResult || null;
  if (collection) {
    loginResult.ticketOwnerStatistics = buildTicketOwnerStatisticsPayload(collection);
    loginResult.artifacts = collection.artifacts;
    loginResult.ok = Boolean(loginResult.loginSuccess && collection.ok);
    loginResult.message = collection.message || loginResult.message;
  }

  return loginResult;
}

function buildWorkflowResult({
  loginSuccess,
  finalUrl,
  message,
  moduleDefinition,
  collection,
  workflowMode,
  simulated,
}) {
  return {
    ok: Boolean(collection.ok),
    loginSuccess,
    uploadedRowCount: 0,
    generatedAt: new Date().toISOString(),
    finalUrl,
    title: moduleDefinition.title,
    pageTextSnippet: simulated ? "Simulated SAP BTP Task Center ticket ownership run." : "",
    visibleError: "",
    rowsPreview: [],
    taskCenter: null,
    workflowResult: collection,
    workflowMode,
    workflowLabel: moduleDefinition.title,
    simulated: Boolean(simulated),
    ticketOwnerStatistics: buildTicketOwnerStatisticsPayload(collection),
    artifacts: collection.artifacts,
    message,
  };
}

function buildTicketOwnerStatisticsPayload(collection) {
  return {
    rowCount: collection.rowCount ?? 0,
    failedTicketCount: collection.failedTicketCount ?? 0,
    attemptedTicketCount: collection.attemptedTicketCount ?? 0,
    selectedTaskTypes: collection.selectedTaskTypes || [],
    ticketResults: collection.ticketResults || [],
    failedTickets: collection.failedTickets || [],
    requestFirst: collection.requestFirst || null,
    odataLookup: collection.odataLookup || null,
    candidateCoverage: collection.candidateCoverage || null,
    excelLookup: collection.excelLookup || null,
    uiLinkDiagnostics: collection.uiLinkDiagnostics || [],
    expectedOutput: "Ticket ownership.xlsx",
    generatedWorkbookName: collection.artifacts?.workbookFileName || "Ticket ownership.xlsx",
  };
}

function buildSimulatedTicketOwnerStatistics(body, excelLookups) {
  const simulatedRows = Array.isArray(body?.simulatedRows) && body.simulatedRows.length > 0
    ? body.simulatedRows
    : defaultSimulatedRows();
  const rows = enrichTicketOwnerRowsWithExcelLookups(
    simulatedRows.flatMap((item) => resolveTicketOwnerRows(item.task || item, item.detail || item)),
    excelLookups
  );
  const ticketResults = rows.map((row, index) => ({
    ok: true,
    simulated: true,
    taskKey: `simulated-${index + 1}`,
    branchId: row.branchId,
    caseNumber: row["Case Number"],
    taskType: row["Task Type"],
    request: row.Request,
    poNumber: row["PO Number"],
    workingNumber: row["Working Number"],
    warnings: [],
    claim: {
      clicked: false,
      simulated: true,
    },
    openInApp: {
      openedIn: "simulated",
      finalUrl: "simulation://sap-btp-task-center/open-in-app",
      title: "Simulated My Inbox",
    },
  }));

  return {
    ok: true,
    simulated: true,
    rowCount: rows.length,
    failedTicketCount: 0,
    attemptedTicketCount: rows.length,
    selectedTaskTypes: [
      "Provide Feedback",
      "Review Main Ticket Resolution",
      "Review Sub-Ticket Resolution",
      "Handle Request",
      "Proceed with Request",
      "Update System and Proceed with Request",
      "Provide Information",
    ],
    rows,
    ticketResults,
    failedTickets: [],
    finalTaskCenterUrl: "simulation://sap-btp-task-center",
    excelLookup: excelLookups?.summary || null,
    message: `模拟请求已生成 ${rows.length} 条 Ticket ownership 记录。`,
  };
}

function defaultSimulatedRows() {
  return [
    {
      caseNumber: "10682971",
      taskType: "Provide Feedback",
      request: "Transport Mode Change",
      poNumber: "0902793368",
      workingNumber: "RC2606OW001",
    },
    {
      caseNumber: "GTS82580",
      taskType: "Review Main Ticket Resolution",
      request: "Order Cancellation",
      poNumber: "4501913718",
      workingNumber: "RC2617OW009",
    },
    {
      caseNumber: "GTS71240-3",
      taskType: "Review Sub-Ticket Resolution",
      request: "Bulk - Additional Support on WFM",
      poNumber: "0901943835",
      releaseLookupWorkingNumber: "RC2610OM005",
    },
    {
      caseNumber: "GTS86696-4",
      taskType: "Handle Request",
      request: "Bulk - PO Adjustments",
      poNumber: "0903206315",
    },
    {
      caseNumber: "10710998",
      taskType: "Proceed with Request",
      request: "Transport Mode Change",
      poNumber: "0903209880",
      workingNumber: "RC2703OM001",
      factoryCode: "1L8006",
    },
    {
      caseNumber: "10710841",
      taskType: "Update System and Proceed with Request",
      request: "Partial Shipment",
      poNumber: "0902793115",
      workingNumber: "RC2606OW000",
      factoryCode: "3LP001",
    },
    {
      caseNumber: "GTS87595-6",
      taskType: "Provide Information",
      request: "Bulk - Delivery",
      poItems: [
        { poNumber: "0902600165" },
        { poNumber: "0902600170" },
        { poNumber: "0902600171" },
        { poNumber: "0902600180" },
        { poNumber: "0902600183" },
      ],
    },
  ];
}

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function normalizeTicketLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return UNLIMITED_TICKET_COUNT;
  }
  return Math.min(Math.floor(parsed), UNLIMITED_TICKET_COUNT);
}

function normalizeNonNegativeInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}
