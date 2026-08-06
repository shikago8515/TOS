import {
  isEarlyHoldShipmentRequest,
  normalizeComparable,
  normalizeTicketPoItems,
  normalizeText,
  resolveTicketOwnerRow,
  resolveTicketOwnerRows,
} from "./ticket-fields.mjs";
import { isBrowserTargetClosedError } from "../../shared/browser-session-recovery.mjs";
import {
  createTicketOwnerLookupDeadlinePage,
  DEFAULT_TICKET_OWNER_LOOKUP_TIMEOUT_MS,
  isTicketOwnerLookupTimeout,
} from "./lookup-deadline.mjs";
import {
  isReviewSubTicketResolutionTask,
  lookupReviewSubTicketRequest,
  REVIEW_SUB_ITEM_ENTITY_SET,
  REVIEW_SUB_ITEM_SELECT,
} from "./review-sub-request-profile.mjs";

export { isReviewSubTicketResolutionTask } from "./review-sub-request-profile.mjs";

const MAIN_SERVICE_BASE = "/zscmnggtstkfs.comadidasproductsupplyzscmnggtstkfs/v2/main-service/";
const DECISIONS_SERVICE_BASE = "/zscpoadecfs.comadidasproductsupplyzscpoadecfs/v2/make-decisions/";
const WORKFLOW_RUNTIME_BASES = [
  "/comsapspaprocessautomation.comsapspainbox/~4f0f2ece-6dff-48d2-9fef-baea8f87263d~/bpmworkflowruntime/v1/tcm/",
  "/comsapspaprocessautomation.comsapspainbox/bpmworkflowruntime/v1/tcm/",
];

const REQUIRED_OUTPUT_FIELDS = [
  "Case Number",
  "Task Type",
  "Request",
  "PO Number",
  "Working Number",
];
const DEFAULT_REQUEST_LOOKUP_CONCURRENCY = 6;
const MAX_REQUEST_LOOKUP_CONCURRENCY = 6;
const DEFAULT_ODATA_PAGE_SIZE = 200;
const MAX_ODATA_COLLECTION_PAGES = 50;
const DEFAULT_ODATA_REQUEST_TIMEOUT_MS = 60000;
export const SUPPORTED_TICKET_OWNER_TASK_TYPES = Object.freeze([
  "Provide Feedback",
  "Review Main Ticket Resolution",
  "Review Sub-Ticket Resolution",
  "Handle Request",
  "Update System and Proceed with Request",
  "Proceed with Request",
  "Provide Information",
]);
export const SELECTED_TICKET_OWNER_TASK_TYPES = Object.freeze([
  ...SUPPORTED_TICKET_OWNER_TASK_TYPES,
]);

export function extractEarlyHoldShipmentFieldsFromRequestPayload(...sources) {
  const nodes = [];
  const seen = new Set();
  const visit = (value, depth = 0) => {
    if (value == null || depth > 6) return;
    if (typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    nodes.push(value);
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    Object.values(value).forEach((item) => visit(item, depth + 1));
  };
  sources.forEach((source) => visit(source));

  const normalizeKey = (value) => String(value || "")
    .replace(/[^a-z0-9]/gi, "")
    .toLocaleLowerCase("en-US");
  const primitiveText = (value) => {
    if (value == null || typeof value === "object") return "";
    const text = normalizeText(value);
    return /^(?:null|undefined)$/i.test(text) ? "" : text;
  };
  const firstByKeys = (keys) => {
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
  const firstNamedValue = (labelPattern) => {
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
  const comments = [];
  const addCommentValues = (value, depth = 0) => {
    if (value == null || depth > 4) return;
    if (typeof value !== "object") {
      const text = normalizeText(value);
      if (text && !comments.includes(text)) comments.push(text);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => addCommentValues(item, depth + 1));
      return;
    }
    const preferred = value.commentText ?? value.CommentText
      ?? value.comment ?? value.Comment ?? value.text ?? value.Text
      ?? value.value ?? value.Value;
    if (preferred != null && typeof preferred !== "object") {
      addCommentValues(preferred, depth + 1);
    }
  };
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
  for (const node of nodes) {
    if (!node || Array.isArray(node)) continue;
    for (const [key, value] of Object.entries(node)) {
      if (commentKeys.has(normalizeKey(key))) addCommentValues(value);
    }
  }

  return {
    originalMot: firstByKeys([
      "originalMot",
      "Original MOT",
      "modeOfTransportExternal_name",
      "modeOfTransportExternalName",
      "modeOfTransportLabel",
      "modeOfTransport",
    ]),
    podd: firstByKeys(["podd", "PODD", "purchaseOrderDeliveryDate"]),
    requestReason: firstByKeys(["requestReason", "Request Reason", "RequestReasonLabel"]),
    requestedPodd: firstByKeys([
      "requestedPodd",
      "requestedPODD",
      "Requested PODD",
      "requestedPurchaseOrderDeliveryDate",
    ]) || firstNamedValue(/^Requested\s+PODD$/i),
    customerComments: comments.join(" | ")
      || firstNamedValue(/^Customer\s+Comments?$/i),
  };
}

export async function buildTicketOwnerRowsFromTaskCenterTasks(page, tasks, options = {}) {
  const maxTicketCount = normalizeTicketLimit(options.maxTicketCount);
  const maxTaskLookupCount = normalizePositiveInteger(
    options.maxTaskLookupCount,
    scaleTicketLimit(maxTicketCount, 5, 10)
  );
  const requestLookupConcurrency = Math.min(
    MAX_REQUEST_LOOKUP_CONCURRENCY,
    normalizePositiveInteger(options.requestLookupConcurrency || options.lookupConcurrency, DEFAULT_REQUEST_LOOKUP_CONCURRENCY)
  );
  const requestLookupTaskTimeoutMs = normalizePositiveInteger(
    options.requestLookupTaskTimeoutMs,
    DEFAULT_TICKET_OWNER_LOOKUP_TIMEOUT_MS
  );
  const lookupCache = new Map();
  const rows = [];
  const ticketResults = [];
  const failedTickets = [];
  const lookupDiagnostics = [];
  const expectedTicketCount = normalizePositiveInteger(options.expectedTicketCount, maxTicketCount);
  const filteredTotalCount = normalizePositiveInteger(options.filteredTotalCount, 0);
  const sourceTasks = Array.isArray(tasks) ? tasks : [];
  const taskPlan = planTicketOwnerTaskLookups(sourceTasks, { maxTaskLookupCount });
  const supportedTasks = taskPlan.requestTasks.slice(0, maxTicketCount);
  const plannedCount = Math.max(1, supportedTasks.length || Math.min(maxTicketCount, expectedTicketCount));
  const notQueuedCount = taskPlan.unsupportedTasks.length;
  const activeTasks = new Map();
  const workerCount = Math.max(1, Math.min(requestLookupConcurrency, supportedTasks.length || 1));
  let attemptedCount = 0;
  let completedTaskCount = 0;
  let successfulTaskCount = 0;
  let nextIndex = 0;
  let stopRequested = false;

  await reportLookupState("正在准备请求工单数据", 18);

  async function worker(workerIndex) {
    while (!stopRequested) {
      if (lookupDiagnostics.length >= maxTaskLookupCount) {
        stopRequested = true;
        return;
      }

      const task = supportedTasks[nextIndex];
      nextIndex += 1;
      if (!task) {
        return;
      }

      attemptedCount += 1;
      const sequence = attemptedCount;
      const base = taskToBaseFields(task);
      const activeKey = `${workerIndex}-${sequence}`;
      let taskSucceeded = false;
      activeTasks.set(activeKey, base.caseNumber || base.subject || `worker-${workerIndex + 1}`);
      await reportLookupState(
        `正在请求第 ${sequence} 个工单数据`,
        estimateLookupProgress(completedTaskCount, plannedCount)
      );

      try {
        const directRequestAreaRow = isHandleRequestTask(task)
          ? buildHandleRequestOwnerRowFromTask(task)
          : (isProvideInformationTask(task) ? buildProvideInformationOwnerRowFromTask(task) : null);
        const directRequestAreaSource = directRequestAreaRow?.branchId === "H"
          ? "task-center-request:provide-information"
          : "task-center-request:handle-request";
        const deadlinePage = createTicketOwnerLookupDeadlinePage(page, {
          timeoutMs: requestLookupTaskTimeoutMs,
          taskLabel: base.caseNumber || base.subject || `第 ${sequence} 个工单`,
        });
        const canQueryOData = Boolean(deadlinePage && typeof deadlinePage.evaluate === "function");
        const lookup = directRequestAreaRow && !canQueryOData
          ? {
              poNumber: directRequestAreaRow["PO Number"],
              workingNumber: directRequestAreaRow["Working Number"],
              factoryCode: directRequestAreaRow.Factory,
              poItems: normalizeTicketPoItems(directRequestAreaRow, base.poItems),
              requestId: base.requestId,
              userTaskId: base.userTaskId,
              source: directRequestAreaSource,
              attempts: [],
            }
          : await resolveTicketLookup(deadlinePage, base, task, lookupCache, options);
        const lookupDiagnostic = {
          caseNumber: base.caseNumber,
          taskType: base.taskType,
          poNumber: base.poNumber,
          resolvedPoNumber: lookup.poNumber,
          workingNumber: lookup.workingNumber,
          factoryCode: lookup.factoryCode,
          resolvedPoNumbers: normalizeTicketPoItems(
            lookup.poItems,
            {
              poNumber: lookup.poNumber,
              workingNumber: lookup.workingNumber,
              factoryCode: lookup.factoryCode,
            }
          ).map((item) => item.poNumber),
          requestId: lookup.requestId,
          userTaskId: lookup.userTaskId,
          source: lookup.source,
          attempts: lookup.attempts,
        };
        lookupDiagnostics.push(lookupDiagnostic);

        const poItems = normalizeTicketPoItems(
          lookup.poItems,
          {
            poNumber: lookup.poNumber,
            workingNumber: lookup.workingNumber,
            factoryCode: lookup.factoryCode,
          },
          directRequestAreaRow,
          base.poItems,
          {
            poNumber: base.poNumber,
            workingNumber: base.workingNumber,
            factoryCode: base.factoryCode,
          }
        );
        const taskRows = resolveTicketOwnerRows({}, {
          caseNumber: directRequestAreaRow?.["Case Number"] || base.caseNumber,
          taskType: directRequestAreaRow?.["Task Type"] || base.taskType,
          request: directRequestAreaRow?.Request || base.request,
          poItems,
          poNumber: poItems[0]?.poNumber || lookup.poNumber || directRequestAreaRow?.["PO Number"] || base.poNumber,
          workingNumber: lookup.workingNumber || directRequestAreaRow?.["Working Number"] || base.workingNumber,
          factoryCode: lookup.factoryCode || directRequestAreaRow?.Factory || base.factoryCode,
          originalMot: lookup.originalMot || base.originalMot,
          podd: lookup.podd || base.podd,
          requestReason: lookup.requestReason || base.requestReason,
          requestedPodd: lookup.requestedPodd || base.requestedPodd,
          customerComments: lookup.customerComments || base.customerComments,
        });
        let exportedTaskRowCount = 0;

        for (const row of taskRows) {
          const missingFields = collectMissingRequiredFields(row);
          if (missingFields.length > 0) {
            failedTickets.push({
              ok: false,
              requestFirst: true,
              caseNumber: row["Case Number"] || base.caseNumber,
              taskType: row["Task Type"] || base.taskType,
              request: row.Request || base.request,
              poNumber: row["PO Number"],
              missingFields,
              message: `request-first OData lookup missing: ${missingFields.join(", ")}`,
            });
            continue;
          }

          rows.push(row);
          exportedTaskRowCount += 1;
          ticketResults.push({
            ok: true,
            requestFirst: true,
            odataLookup: true,
            taskKey: `${row["Case Number"]}|${row["Task Type"]}|${row["PO Number"]}`,
            branchId: row.branchId,
            caseNumber: row["Case Number"],
            taskType: row["Task Type"],
            request: row.Request,
            poNumber: row["PO Number"],
            workingNumber: row["Working Number"],
            source: lookup.source,
            warnings: [],
          });
        }
        if (poItems.length > 0 && exportedTaskRowCount !== poItems.length) {
          lookupDiagnostic.poExpansionIncomplete = true;
          lookupDiagnostic.expectedPoRowCount = poItems.length;
          lookupDiagnostic.exportedPoRowCount = exportedTaskRowCount;
        }
        taskSucceeded = exportedTaskRowCount > 0;
      } catch (error) {
        if (isTicketOwnerLookupInterruption(error, page)) {
          stopRequested = true;
          throw error;
        }
        failedTickets.push({
          ok: false,
          requestFirst: true,
          caseNumber: base.caseNumber,
          taskType: base.taskType,
          request: base.request,
          poNumber: base.poNumber,
          failureCode: isTicketOwnerLookupTimeout(error)
            ? "REQUEST_LOOKUP_TASK_TIMEOUT"
            : "REQUEST_LOOKUP_FAILED",
          missingFields: [],
          message: error?.message || "request-first OData lookup failed",
        });
      } finally {
        completedTaskCount += 1;
        if (taskSucceeded) {
          successfulTaskCount += 1;
        }
        activeTasks.delete(activeKey);
        await reportLookupState(
          "已获取当前工单数据，继续下一条",
          estimateLookupProgress(completedTaskCount, plannedCount)
        );
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, (_, index) => worker(index)));

  return {
    rows,
    ticketResults,
    failedTickets,
    lookupDiagnostics,
    filteredTotalCount,
    taskCenterTotalCount: normalizePositiveInteger(options.taskCenterTotalCount, 0),
    discoveredTaskCount: sourceTasks.length,
    candidateTaskCount: taskPlan.candidateTasks.length,
    plannedTasks: supportedTasks.map(summarizePlannedTaskForCoverage),
    detailTasks: taskPlan.detailTasks,
    deferredTaskCount: taskPlan.deferredTaskCount,
    unsupportedTaskCount: taskPlan.unsupportedTasks.length,
    unsupportedTasks: taskPlan.unsupportedTasks.map(summarizeUnsupportedTask),
    plannedCount,
    skippedCount: notQueuedCount,
    concurrencyCount: workerCount,
    attemptedTicketCount: attemptedCount,
    failedTicketCount: failedTickets.length,
  };

  async function reportLookupState(message, percent) {
    await reportLookupProgress(options, {
      phase: "request-lookup",
      message,
      percent,
      totalCount: plannedCount,
      filteredTotalCount,
      discoveredTaskCount: sourceTasks.length,
      plannedCount,
      skippedCount: notQueuedCount,
      completedCount: completedTaskCount,
      successCount: successfulTaskCount,
      failedCount: Math.max(0, completedTaskCount - successfulTaskCount),
      attemptedCount,
      activeCount: activeTasks.size,
      concurrencyCount: workerCount,
      pendingCount: Math.max(0, plannedCount - attemptedCount),
      currentTickets: Array.from(activeTasks.values()).filter(Boolean),
    });
  }
}

async function buildTicketOwnerRowsFromTaskCenterTasksLegacy(page, tasks, options = {}) {
  const maxTicketCount = normalizeTicketLimit(options.maxTicketCount);
  const maxTaskLookupCount = normalizePositiveInteger(
    options.maxTaskLookupCount,
    scaleTicketLimit(maxTicketCount, 5, 10)
  );
  const lookupCache = new Map();
  const rows = [];
  const ticketResults = [];
  const failedTickets = [];
  const lookupDiagnostics = [];
  const expectedTicketCount = normalizePositiveInteger(options.expectedTicketCount, maxTicketCount);
  let attemptedCount = 0;
  let completedTaskCount = 0;
  let successfulTaskCount = 0;

  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (lookupDiagnostics.length >= maxTaskLookupCount) {
      break;
    }
    if (!isSupportedTicketOwnerTaskType(task) || requiresTicketOwnerDetailPage(task)) {
      continue;
    }
    if (attemptedCount >= maxTicketCount) {
      break;
    }

    attemptedCount += 1;
    const base = taskToBaseFields(task);
    await reportLookupProgress(options, {
      phase: "request-lookup",
      message: `正在请求第 ${attemptedCount} 个工单数据`,
      percent: estimateLookupProgress(completedTaskCount, expectedTicketCount),
      totalCount: expectedTicketCount,
      completedCount: completedTaskCount,
      successCount: successfulTaskCount,
      failedCount: Math.max(0, completedTaskCount - successfulTaskCount),
      attemptedCount,
      activeCount: 1,
      pendingCount: Math.max(0, expectedTicketCount - attemptedCount),
      currentTickets: [base.caseNumber].filter(Boolean),
    });
    const lookup = await resolveTicketLookup(page, base, task, lookupCache, options);
    lookupDiagnostics.push({
      caseNumber: base.caseNumber,
      taskType: base.taskType,
      poNumber: base.poNumber,
      resolvedPoNumber: lookup.poNumber,
      workingNumber: lookup.workingNumber,
      factoryCode: lookup.factoryCode,
      resolvedPoNumbers: normalizeTicketPoItems(lookup.poItems, lookup)
        .map((item) => item.poNumber),
      requestId: lookup.requestId,
      userTaskId: lookup.userTaskId,
      source: lookup.source,
      attempts: lookup.attempts,
    });

    const taskRows = resolveTicketOwnerRows({
      caseNumber: base.caseNumber,
      taskType: base.taskType,
      request: base.request,
      poNumber: lookup.poNumber || base.poNumber,
      workingNumber: lookup.workingNumber || base.workingNumber,
      factoryCode: lookup.factoryCode || base.factoryCode,
      poItems: normalizeTicketPoItems(lookup.poItems, base.poItems, lookup),
    });
    let exportedTaskRowCount = 0;
    for (const row of taskRows) {
      const missingFields = collectMissingRequiredFields(row);
      if (missingFields.length > 0) {
        failedTickets.push({
          ok: false,
          requestFirst: true,
          caseNumber: row["Case Number"] || base.caseNumber,
          taskType: row["Task Type"] || base.taskType,
          request: row.Request || base.request,
          poNumber: row["PO Number"],
          missingFields,
          message: `request-first OData lookup missing: ${missingFields.join(", ")}`,
        });
        continue;
      }

      rows.push(row);
      exportedTaskRowCount += 1;
      ticketResults.push({
        ok: true,
        requestFirst: true,
        odataLookup: true,
        taskKey: `${row["Case Number"]}|${row["Task Type"]}|${row["PO Number"]}`,
        branchId: row.branchId,
        caseNumber: row["Case Number"],
        taskType: row["Task Type"],
        request: row.Request,
        poNumber: row["PO Number"],
        workingNumber: row["Working Number"],
        source: lookup.source,
        warnings: [],
      });
    }
    completedTaskCount += 1;
    if (exportedTaskRowCount > 0) {
      successfulTaskCount += 1;
    }
    await reportLookupProgress(options, {
      phase: "request-lookup",
      message: exportedTaskRowCount > 0
        ? "已获取当前工单数据"
        : "当前工单请求数据不完整，继续下一条",
      percent: estimateLookupProgress(completedTaskCount, expectedTicketCount),
      totalCount: expectedTicketCount,
      completedCount: completedTaskCount,
      successCount: successfulTaskCount,
      failedCount: Math.max(0, completedTaskCount - successfulTaskCount),
      attemptedCount,
      activeCount: 0,
      pendingCount: Math.max(0, expectedTicketCount - attemptedCount),
    });
  }

  return {
    rows,
    ticketResults,
    failedTickets,
    lookupDiagnostics,
  };
}

export async function lookupTicketOwnerFields(page, task, detail = {}, options = {}) {
  const cache = new Map();
  const taskBase = taskToBaseFields(task || {});
  const base = {
    ...taskBase,
    caseNumber: pickFirstValue(detail.caseNumber, task?.caseNumber),
    taskType: pickFirstValue(detail.taskType, task?.taskType),
    requestId: pickFirstValue(detail.requestId, task?.requestId),
    userTaskId: pickFirstValue(detail.userTaskId, extractTaskInstanceId(task)),
    request: pickFirstValue(detail.request, task?.request),
    poNumber: pickFirstValue(detail.poNumber, task?.poNumber),
    workingNumber: pickFirstValue(detail.workingNumber, task?.workingNumber),
    factoryCode: pickFirstValue(detail.factoryCode, detail.factory, task?.factoryCode, task?.factory),
    poItems: normalizeTicketPoItems(
      detail.poItems,
      detail.poNumbers,
      taskBase.poItems,
      {
        poNumber: pickFirstValue(detail.poNumber, task?.poNumber),
        workingNumber: pickFirstValue(detail.workingNumber, task?.workingNumber),
        factoryCode: pickFirstValue(detail.factoryCode, detail.factory, task?.factoryCode, task?.factory),
      }
    ),
  };
  const lookup = await resolveTicketLookup(page, base, task || {}, cache, options);
  return lookup;
}

async function resolveTicketLookup(page, base, task, cache, options = {}) {
  const cacheKey = [
    base.caseNumber,
    base.taskType,
    base.requestId,
    base.userTaskId,
    base.poNumber,
  ].map(normalizeText).join("|");
  if (cache.has(cacheKey)) {
    return cache.get(cacheKey);
  }

  const attempts = [];
  let poNumber = base.poNumber;
  let workingNumber = base.workingNumber;
  let factoryCode = base.factoryCode;
  let poItems = normalizeTicketPoItems(
    base.poItems,
    {
      poNumber,
      workingNumber,
      factoryCode,
    }
  );
  let source = "";
  let requestId = base.requestId;
  let userTaskId = base.userTaskId;
  let resolvedRequestPoItems = false;
  let originalMot = base.originalMot;
  let podd = base.podd;
  let requestReason = base.requestReason;
  let requestedPodd = base.requestedPodd;
  let customerComments = base.customerComments;
  const isReviewMainTask = isReviewMainTicketResolutionTask(task || base.taskType);
  const isReviewSubTask = isReviewSubTicketResolutionTask(task || base.taskType);
  const includeEarlyHoldFields = isEarlyHoldShipmentProvideFeedbackTask({
    ...(task || {}),
    taskType: base.taskType,
    request: base.request,
  });

  if (!page || typeof page.evaluate !== "function") {
    const selected = pickLookupItemByPo(poItems, poNumber) || poItems[0] || null;
    const result = {
      poNumber: selected?.poNumber || poNumber,
      workingNumber: selected?.workingNumber || workingNumber,
      factoryCode: selected?.factoryCode || factoryCode,
      poItems,
      requestId,
      userTaskId,
      source,
      attempts,
      originalMot,
      podd,
      requestReason,
      requestedPodd,
      customerComments,
    };
    cache.set(cacheKey, result);
    return result;
  }

  if (!requestId) {
    const workflowLookup = await lookupWorkflowContextByTask(page, task, attempts);
    requestId = workflowLookup.requestId || requestId;
    userTaskId = workflowLookup.userTaskId || userTaskId;
    source = workflowLookup.source || source;
  }

  if (options.workflowTaskOnly) {
    const result = {
      poNumber,
      workingNumber,
      factoryCode,
      poItems,
      requestId,
      userTaskId,
      source,
      attempts,
      originalMot,
      podd,
      requestReason,
      requestedPodd,
      customerComments,
    };
    cache.set(cacheKey, result);
    return result;
  }

  if (requestId) {
    const requestLookup = isReviewMainTask
      ? await lookupReviewMainRequestItems(page, requestId, poNumber, attempts)
      : (isReviewSubTask
        ? await lookupReviewSubRequestItems(page, requestId, base.caseNumber, poNumber, attempts)
        : await lookupDecisionRequestItems(page, requestId, userTaskId, poNumber, attempts));
    resolvedRequestPoItems = normalizeTicketPoItems(requestLookup.poItems).length > 0;
    poItems = normalizeTicketPoItems(poItems, requestLookup.poItems, requestLookup);
    if (includeEarlyHoldFields) {
      const sharedFields = requestLookup.earlyHoldFields || requestLookup;
      poItems = poItems.map((item) => ({
        ...item,
        originalMot: item.originalMot || sharedFields.originalMot || "",
        podd: item.podd || sharedFields.podd || "",
        requestReason: item.requestReason || sharedFields.requestReason || "",
        requestedPodd: item.requestedPodd || sharedFields.requestedPodd || "",
        customerComments: item.customerComments || sharedFields.customerComments || "",
      }));
    }
    const selected = pickLookupItemByPo(poItems, poNumber) || poItems[0] || null;
    poNumber = selected?.poNumber || requestLookup.poNumber || poNumber;
    workingNumber = selected?.workingNumber || requestLookup.workingNumber || workingNumber;
    factoryCode = selected?.factoryCode || requestLookup.factoryCode || factoryCode;
    originalMot = requestLookup.originalMot || originalMot;
    podd = requestLookup.podd || podd;
    requestReason = requestLookup.requestReason || requestReason;
    requestedPodd = requestLookup.requestedPodd || requestedPodd;
    customerComments = requestLookup.customerComments || customerComments;
    requestId = requestLookup.requestId || requestId;
    source = requestLookup.source || source;
  }

  if (
    !isReviewMainTask
    && base.caseNumber
    && !resolvedRequestPoItems
  ) {
    const ticketLookup = isReviewSubTask
      ? await lookupReviewSubRequestItems(page, "", base.caseNumber, poNumber, attempts)
      : await lookupTicketPoAndWorkingNumber(page, base.caseNumber, attempts);
    poItems = normalizeTicketPoItems(poItems, ticketLookup.poItems, ticketLookup);
    const selected = pickLookupItemByPo(poItems, poNumber) || poItems[0] || null;
    poNumber = selected?.poNumber || ticketLookup.poNumber || poNumber;
    workingNumber = selected?.workingNumber || ticketLookup.workingNumber || workingNumber;
    factoryCode = selected?.factoryCode || ticketLookup.factoryCode || factoryCode;
    source = ticketLookup.source || source;
  }

  const normalizedPoItems = normalizeTicketPoItems(
    poItems,
    {
      poNumber,
      workingNumber,
      factoryCode,
    }
  );
  const enrichedPoItems = [];
  if (isReviewMainTask) {
    const missingWorkingPoNumbers = normalizedPoItems
      .filter((item) => item.poNumber && !item.workingNumber)
      .map((item) => item.poNumber);
    const batchLookup = missingWorkingPoNumbers.length > 0
      ? await lookupReviewMainWorkingNumbersByPo(page, missingWorkingPoNumbers, attempts)
      : { poItems: [], source: "" };
    const batchItemsByPo = new Map(
      normalizeTicketPoItems(batchLookup.poItems)
        .map((item) => [normalizeODataValue(item.poNumber), item])
    );
    for (const item of normalizedPoItems) {
      const matched = batchItemsByPo.get(normalizeODataValue(item.poNumber));
      enrichedPoItems.push({
        ...item,
        workingNumber: item.workingNumber || matched?.workingNumber || "",
        factoryCode: item.factoryCode || matched?.factoryCode || "",
        factory: item.factory || matched?.factory || matched?.factoryCode || "",
      });
    }
    source = batchLookup.source || source;
  } else if (isReviewSubTask) {
    // C-class exports only the PO data returned by its request collections.
    // Factory / Working Number / Merch are optional workbook supplements.
    for (const item of normalizedPoItems) {
      enrichedPoItems.push({
        ...item,
        workingNumber: "",
        factoryCode: "",
        factory: "",
      });
    }
    workingNumber = "";
    factoryCode = "";
  } else {
    for (const item of normalizedPoItems) {
      // Factory is optional and can be filled by the shared Excel enrichment.
      // Only a missing required Working Number should enter the common PO fallback.
      if (item.poNumber && !item.workingNumber) {
        const poLookup = await lookupWorkingNumberByPo(page, item.poNumber, attempts);
        enrichedPoItems.push({
          ...item,
          workingNumber: item.workingNumber || poLookup.workingNumber,
          factoryCode: item.factoryCode || poLookup.factoryCode,
          factory: item.factory || poLookup.factoryCode,
        });
        source = poLookup.source || source;
      } else {
        enrichedPoItems.push(item);
      }
    }
  }
  poItems = normalizeTicketPoItems(enrichedPoItems);
  const selected = pickLookupItemByPo(poItems, poNumber) || poItems[0] || null;
  poNumber = selected?.poNumber || poNumber;
  workingNumber = selected?.workingNumber || workingNumber;
  factoryCode = selected?.factoryCode || factoryCode;

  const result = {
    poNumber,
    workingNumber,
    factoryCode,
    poItems,
    requestId,
    userTaskId,
    source,
    attempts,
    originalMot,
    podd,
    requestReason,
    requestedPodd,
    customerComments,
  };
  cache.set(cacheKey, result);
  return result;
}

async function lookupTicketPoAndWorkingNumber(page, caseNumber, attempts) {
  const ticketFilters = [
    `BTPTicketNumber eq '${escapeODataString(caseNumber)}'`,
    `substringof('${escapeODataString(caseNumber)}',BTPTicketNumber)`,
  ];
  const ticketEntitySets = [
    "ProcessRequest_SubTicket",
    "ProcessRequests",
    "ServiceProcessRequestSearchApp",
  ];

  for (const entitySet of ticketEntitySets) {
    for (const filter of ticketFilters) {
      const ticketResponse = await odataGet(page, MAIN_SERVICE_BASE, entitySet, {
        "$filter": filter,
        "$select": "RequestID,mainRequestID,BTPTicketNumber,requestArea,requestAreaName,RequestCategory_ID,subject",
        "$top": "5",
      });
      attempts.push(summarizeODataAttempt("ticket", entitySet, filter, ticketResponse));
      const ticket = firstODataResult(ticketResponse);
      const requestId = normalizeODataValue(ticket?.RequestID);
      const mainRequestId = normalizeODataValue(ticket?.mainRequestID);
      const detailLookup = await lookupRequestDetails(page, requestId, mainRequestId, attempts);
      if (detailLookup.poNumber || detailLookup.workingNumber) {
        return detailLookup;
      }
    }
  }

  return {
    poNumber: "",
    workingNumber: "",
    factoryCode: "",
    poItems: [],
    source: "",
  };
}

async function lookupWorkflowContextByTask(page, task, attempts) {
  const taskInstanceId = extractTaskInstanceId(task);
  if (!taskInstanceId) {
    return {
      requestId: "",
      userTaskId: "",
      source: "",
    };
  }

  for (const base of WORKFLOW_RUNTIME_BASES) {
    const encodedKey = `TaskCollection(SAP__Origin='NA',InstanceID='${escapeODataString(taskInstanceId)}')`;
    const response = await odataGetPath(page, `${base}${encodedKey}`, {
      "$format": "json",
      "$expand": "CustomAttributeData",
    });
    attempts.push(summarizeODataAttempt("workflow-task", "TaskCollection", taskInstanceId, response));
    const item = firstODataResult(response);
    const attributes = collectWorkflowTaskAttributes(item);
    const requestId = pickFirstValue(
      attributes.workflowId,
      attributes.WorkflowId,
      attributes.RequestID,
      attributes.requestId,
      attributes.workflowInstanceId,
      item?.workflowId,
      item?.WorkflowId,
      item?.RequestID,
      parseWorkflowIdFromText(JSON.stringify(item || {}))
    );
    const userTaskId = pickFirstValue(item?.InstanceID, item?.TaskInstanceID, taskInstanceId);
    if (requestId || (response.ok && item)) {
      return {
        requestId,
        userTaskId,
        source: `${base}TaskCollection`,
      };
    }
  }

  return {
    requestId: "",
    userTaskId: taskInstanceId,
    source: "",
  };
}

async function lookupDecisionRequestItems(page, requestId, userTaskId, preferredPoNumber, attempts) {
  const keyPath = `ProcessRequests_Head(guid'${escapeODataString(requestId)}')`;
  const response = await odataGetPath(page, `${DECISIONS_SERVICE_BASE}${keyPath}`, {
    "$format": "json",
    "$expand": "Items",
    userTaskId,
  });
  attempts.push(summarizeODataAttempt("decision-head", "ProcessRequests_Head", requestId, response));
  const head = firstODataResult(response);
  const items = await collectLinkedODataCollection(
    page,
    head?.Items || head?.to_Items || response?.json?.d?.Items,
    attempts,
    {
      phase: "decision-head-items",
      entitySet: "ProcessRequests_Head/Items",
      filter: requestId,
    }
  );
  const expandedPoItems = normalizeTicketPoItems(
    items,
    {
      poNumber: head?.POContractNumber,
      workingNumber: head?.workingNumber,
      factoryCode: head?.factoryCode || head?.FactoryCode,
    }
  );
  const item = pickLookupItemByPo(expandedPoItems, preferredPoNumber)
    || expandedPoItems[0]
    || null;
  const commentItems = normalizeComparable(head?.requestTypeCode) === "ehsh"
    ? await lookupDecisionRequestComments(page, keyPath, requestId, head?.Comments, attempts)
    : [];
  const earlyHoldFields = extractEarlyHoldShipmentFieldsFromRequestPayload(
    head,
    items,
    commentItems
  );
  return {
    poNumber: item?.poNumber || "",
    workingNumber: item?.workingNumber || "",
    factoryCode: item?.factoryCode || "",
    poItems: expandedPoItems,
    source: item ? (items.length > 0 ? "ProcessRequests_Head/Items" : "ProcessRequests_Head") : "",
    ...earlyHoldFields,
  };
}

async function lookupDecisionRequestComments(page, keyPath, requestId, embeddedComments, attempts) {
  const embedded = extractODataResults(embeddedComments);
  if (embedded.length > 0) return embedded;

  const response = await odataGetPath(
    page,
    `${DECISIONS_SERVICE_BASE}${keyPath}/Comments`
  );
  attempts.push(summarizeODataAttempt(
    "decision-comments",
    "ProcessRequests_Head/Comments",
    requestId,
    response
  ));
  return response?.ok ? extractODataResults(response.json) : [];
}

async function lookupReviewMainRequestItems(page, requestId, preferredPoNumber, attempts) {
  const escapedRequestId = escapeODataString(requestId);
  const filters = [
    `RequestID eq guid'${escapedRequestId}'`,
    `mainRequestID eq guid'${escapedRequestId}'`,
  ];

  for (const filter of filters) {
    let collection = await odataGetAllResults(page, MAIN_SERVICE_BASE, "MainAndSubProcessRequestItems", {
      "$filter": filter,
      "$expand": "POsWithItemAttributes",
      "$top": String(DEFAULT_ODATA_PAGE_SIZE),
    });
    collection.responses.forEach((response, index) => {
      attempts.push(summarizeODataAttempt(
        "review-main-items",
        "MainAndSubProcessRequestItems",
        `${filter};expand=POsWithItemAttributes;page=${index + 1}`,
        response
      ));
    });

    // Some service revisions expose the Working Number as a flat property and
    // reject the navigation expansion. Retry that same bounded collection once
    // without $expand; never fall through to the broad Case/entity scan.
    if (!collection.responses[0]?.ok && collection.responses[0]?.status === 400) {
      collection = await odataGetAllResults(page, MAIN_SERVICE_BASE, "MainAndSubProcessRequestItems", {
        "$filter": filter,
        "$top": String(DEFAULT_ODATA_PAGE_SIZE),
      });
      collection.responses.forEach((response, index) => {
        attempts.push(summarizeODataAttempt(
          "review-main-items",
          "MainAndSubProcessRequestItems",
          `${filter};page=${index + 1}`,
          response
        ));
      });
    }

    const poItems = normalizeTicketPoItems(collection.items);
    if (poItems.length > 0) {
      const item = pickLookupItemByPo(poItems, preferredPoNumber) || poItems[0] || null;
      return {
        poNumber: item?.poNumber || "",
        workingNumber: item?.workingNumber || "",
        factoryCode: item?.factoryCode || "",
        poItems,
        source: `MainAndSubProcessRequestItems:${filter.startsWith("mainRequestID") ? "mainRequestID" : "RequestID"}`,
      };
    }
  }

  return {
    poNumber: "",
    workingNumber: "",
    factoryCode: "",
    poItems: [],
    source: "",
  };
}

async function lookupReviewMainWorkingNumbersByPo(page, poNumbers, attempts) {
  const normalizedPoNumbers = [...new Set(
    (Array.isArray(poNumbers) ? poNumbers : [])
      .map(normalizeODataValue)
      .filter(Boolean)
  )];
  const resolvedItems = [];
  const chunkSize = 30;

  for (let index = 0; index < normalizedPoNumbers.length; index += chunkSize) {
    const chunk = normalizedPoNumbers.slice(index, index + chunkSize);
    const filter = chunk
      .map((poNumber) => `POContractNumber eq '${escapeODataString(poNumber)}'`)
      .join(" or ");
    const collection = await odataGetAllResults(page, MAIN_SERVICE_BASE, "PurchaseOrdersExt", {
      "$filter": filter,
      "$select": "POContractNumber,workingNumber,factoryCode",
      "$top": String(DEFAULT_ODATA_PAGE_SIZE),
    });
    collection.responses.forEach((response, pageIndex) => {
      attempts.push(summarizeODataAttempt(
        "review-main-po-working-batch",
        "PurchaseOrdersExt",
        `${filter};page=${pageIndex + 1}`,
        response
      ));
    });
    resolvedItems.push(...collection.items);
  }

  const poItems = normalizeTicketPoItems(resolvedItems);
  return {
    poItems,
    source: poItems.length > 0 ? "PurchaseOrdersExt:POContractNumber-batch" : "",
  };
}

async function lookupRequestDetails(page, requestId, mainRequestId, attempts) {
  const ids = [requestId, mainRequestId].map(normalizeText).filter(Boolean);
  const entities = [
    {
      entitySet: "ProcessRequests_Details_AggregationTree",
      select: "RequestID,POContractNumber,marketPurchaseOrderNumber,workingNumber,factoryCode",
    },
    {
      entitySet: "MainAndSubProcessRequestItems",
      select: "RequestID,mainRequestID,BTPTicketNumber,POContractNumber,s4marketPoNumber,contractNumber",
    },
    {
      entitySet: "DetailsWithSingleItem",
      select: "RequestID,POContractNumber,s4PONumber,s4marketPoNumber,contractNumber",
    },
    {
      entitySet: "ProcessRequest_Details",
      select: "RequestID,POContractNumber,marketPurchaseOrderNumber",
    },
  ];

  for (const id of ids) {
    for (const entity of entities) {
      for (const field of ["RequestID", "mainRequestID"]) {
        const filter = `${field} eq guid'${escapeODataString(id)}'`;
        const collection = await odataGetAllResults(page, MAIN_SERVICE_BASE, entity.entitySet, {
          "$filter": filter,
          "$select": entity.select,
          "$top": String(DEFAULT_ODATA_PAGE_SIZE),
        });
        collection.responses.forEach((response, index) => {
          attempts.push(summarizeODataAttempt(
            "request-detail",
            entity.entitySet,
            `${filter};page=${index + 1}`,
            response
          ));
        });
        const poItems = normalizeTicketPoItems(collection.items);
        if (poItems.length > 0) {
          const item = poItems[0];
          return {
            poNumber: item.poNumber,
            workingNumber: item.workingNumber,
            factoryCode: item.factoryCode,
            poItems,
            source: `${entity.entitySet}:${field}`,
          };
        }
      }
    }
  }

  return {
    poNumber: "",
    workingNumber: "",
    factoryCode: "",
    poItems: [],
    source: "",
  };
}

async function lookupWorkingNumberByPo(page, poNumber, attempts) {
  const escapedPo = escapeODataString(poNumber);
  const filters = [
    `POContractNumber eq '${escapedPo}'`,
    `purchaseOrderNumber eq '${escapedPo}'`,
    `marketPurchaseOrderNumber eq '${escapedPo}'`,
    `purchaseOrderOrMarketPurchaseOrderNumber eq '${escapedPo}'`,
    `legacyPONumber eq '${escapedPo}'`,
  ];
  const queryTargets = [
    {
      base: MAIN_SERVICE_BASE,
      entitySet: "PurchaseOrders",
      select: "POContractNumber,purchaseOrderNumber,marketPurchaseOrderNumber,purchaseOrderOrMarketPurchaseOrderNumber,workingNumber,factoryCode",
    },
    {
      base: MAIN_SERVICE_BASE,
      entitySet: "PurchaseOrdersExt",
      select: "POContractNumber,purchaseOrderNumber,marketPurchaseOrderNumber,purchaseOrderOrMarketPurchaseOrderNumber,workingNumber,factoryCode",
    },
    {
      base: MAIN_SERVICE_BASE,
      entitySet: "PurchaseOrderItems",
      select: "POContractNumber,POContractItem,workingNumber,factoryCode",
    },
    {
      base: MAIN_SERVICE_BASE,
      entitySet: "PurchaseOrderItemsExt",
      select: "POContractNumber,POContractItem,workingNumber,factoryCode",
    },
    {
      base: DECISIONS_SERVICE_BASE,
      entitySet: "PurchaseOrders",
      select: "POContractNumber,purchaseOrderNumber,marketPurchaseOrderNumber,purchaseOrderOrMarketPurchaseOrderNumber,workingNumber,factoryCode",
    },
    {
      base: DECISIONS_SERVICE_BASE,
      entitySet: "PurchaseOrderItems",
      select: "POContractNumber,POContractItem,workingNumber,factoryCode",
    },
  ];

  for (const target of queryTargets) {
    for (const filter of filters) {
      const response = await odataGet(page, target.base, target.entitySet, {
        "$filter": filter,
        "$select": target.select,
        "$top": "5",
      });
      attempts.push(summarizeODataAttempt("po-working", target.entitySet, filter, response));
      const item = firstODataResult(response);
      const workingNumber = normalizeODataValue(item?.workingNumber);
      const factoryCode = pickFirstValue(item?.factoryCode, item?.FactoryCode);
      if (workingNumber || factoryCode) {
        return {
          workingNumber,
          factoryCode,
          source: `${target.entitySet}:${filter}`,
        };
      }
    }
  }

  return {
    workingNumber: "",
    factoryCode: "",
    source: "",
  };
}

async function odataGetAllResults(page, basePath, entitySet, params = {}) {
  const pageSize = Math.max(
    1,
    Math.min(DEFAULT_ODATA_PAGE_SIZE, Number(params["$top"]) || DEFAULT_ODATA_PAGE_SIZE)
  );
  const baseSkip = Math.max(0, Number(params["$skip"]) || 0);
  const responses = [];
  const items = [];
  const seenNextLinks = new Set();
  const seenPageSignatures = new Set();
  let response = await odataGet(page, basePath, entitySet, {
    ...params,
    "$top": String(pageSize),
    "$skip": String(baseSkip),
  });
  let pageIndex = 0;
  let explicitSkip = baseSkip;

  while (pageIndex < MAX_ODATA_COLLECTION_PAGES) {
    responses.push(response);
    if (!response?.ok) {
      if (pageIndex === 0) {
        return { items: [], responses, complete: false };
      }
      throw new Error(
        `OData pagination failed for ${entitySet} after ${items.length} records: HTTP ${response?.status || 0}`
      );
    }

    const pageItems = extractODataResults(response.json);
    const signature = createODataPageSignature(pageItems);
    if (signature && seenPageSignatures.has(signature)) {
      throw new Error(
        `OData pagination did not advance for ${entitySet}; refusing to export a partial Case.`
      );
    }
    if (signature) {
      seenPageSignatures.add(signature);
    }
    items.push(...pageItems);
    pageIndex += 1;

    const nextLink = extractODataNextLink(response.json);
    if (nextLink) {
      if (seenNextLinks.has(nextLink)) {
        throw new Error(
          `OData pagination repeated the same next link for ${entitySet}; refusing partial data.`
        );
      }
      seenNextLinks.add(nextLink);
      response = await odataGetPath(page, nextLink);
      continue;
    }

    if (pageItems.length < pageSize) {
      return { items, responses, complete: true };
    }

    explicitSkip += pageItems.length;
    response = await odataGet(page, basePath, entitySet, {
      ...params,
      "$top": String(pageSize),
      "$skip": String(explicitSkip),
    });
  }

  throw new Error(
    `OData pagination exceeded ${MAX_ODATA_COLLECTION_PAGES} pages for ${entitySet}; refusing partial data.`
  );
}

async function collectLinkedODataCollection(page, initialCollection, attempts, context = {}) {
  const items = [...extractODataResults(initialCollection)];
  const seenNextLinks = new Set();
  let nextLink = extractODataNextLink(initialCollection);
  let pageIndex = 1;

  while (nextLink) {
    if (pageIndex >= MAX_ODATA_COLLECTION_PAGES) {
      throw new Error(
        `OData expanded collection exceeded ${MAX_ODATA_COLLECTION_PAGES} pages for ${context.entitySet || "Items"}.`
      );
    }
    if (seenNextLinks.has(nextLink)) {
      throw new Error(
        `OData expanded collection repeated a next link for ${context.entitySet || "Items"}; refusing partial data.`
      );
    }
    seenNextLinks.add(nextLink);
    const response = await odataGetPath(page, nextLink);
    attempts.push(summarizeODataAttempt(
      context.phase || "odata-linked-page",
      context.entitySet || "Items",
      `${context.filter || ""};page=${pageIndex + 1}`,
      response
    ));
    if (!response?.ok) {
      throw new Error(
        `OData expanded collection failed for ${context.entitySet || "Items"} after ${items.length} records.`
      );
    }
    items.push(...extractODataResults(response.json));
    nextLink = extractODataNextLink(response.json);
    pageIndex += 1;
  }

  return items;
}

async function odataGet(page, basePath, entitySet, params = {}) {
  const path = `${basePath}${entitySet}`;
  const query = {
    "$format": "json",
    ...params,
  };
  return page.evaluate(async ({ path, query, requestTimeoutMs }) => {
    const url = new URL(path, window.location.origin);
    for (const [key, value] of Object.entries(query)) {
      if (value != null && String(value) !== "") {
        url.searchParams.set(key, String(value));
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    const response = await fetch(url.toString(), {
      method: "GET",
      credentials: "include",
      signal: controller.signal,
      headers: {
        "accept": "application/json",
      },
    });
    const text = await response.text();
    clearTimeout(timer);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      ok: response.ok,
      status: response.status,
      url: url.toString(),
      json,
      textSnippet: text.slice(0, 800),
    };
  }, { path, query, requestTimeoutMs: DEFAULT_ODATA_REQUEST_TIMEOUT_MS }).catch((error) => {
    if (isTicketOwnerLookupTimeout(error)) {
      throw error;
    }
    if (isTicketOwnerLookupInterruption(error, page)) {
      throw error;
    }
    return {
      ok: false,
      status: 0,
      url: path,
      json: null,
      textSnippet: "",
      error: error?.message || "OData request failed",
    };
  });
}

async function odataGetPath(page, path, params = {}) {
  const query = {
    "$format": "json",
    ...params,
  };
  return page.evaluate(async ({ path, query, requestTimeoutMs }) => {
    const url = new URL(path, window.location.origin);
    for (const [key, value] of Object.entries(query)) {
      if (value != null && String(value) !== "") {
        url.searchParams.set(key, String(value));
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    const response = await fetch(url.toString(), {
      method: "GET",
      credentials: "include",
      signal: controller.signal,
      headers: {
        "accept": "application/json",
      },
    });
    const text = await response.text();
    clearTimeout(timer);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      ok: response.ok,
      status: response.status,
      url: url.toString(),
      json,
      textSnippet: text.slice(0, 1200),
    };
  }, { path, query, requestTimeoutMs: DEFAULT_ODATA_REQUEST_TIMEOUT_MS }).catch((error) => {
    if (isTicketOwnerLookupTimeout(error)) {
      throw error;
    }
    if (isTicketOwnerLookupInterruption(error, page)) {
      throw error;
    }
    return {
      ok: false,
      status: 0,
      url: path,
      json: null,
      textSnippet: "",
      error: error?.message || "OData request failed",
    };
  });
}

function firstODataResult(response) {
  const results = extractODataResults(response?.json);
  return results[0] || null;
}

export function extractODataResults(json) {
  if (!json) {
    return [];
  }
  if (Array.isArray(json.value)) {
    return json.value;
  }
  if (Array.isArray(json.d?.results)) {
    return json.d.results;
  }
  if (json.d && Object.prototype.hasOwnProperty.call(json.d, "results")) {
    return [];
  }
  if (Array.isArray(json.results)) {
    return json.results;
  }
  if (Object.prototype.hasOwnProperty.call(json, "results")) {
    return [];
  }
  if (json.d && typeof json.d === "object") {
    return [json.d];
  }
  if (typeof json === "object") {
    return [json];
  }
  return [];
}

function extractODataNextLink(json) {
  if (!json || typeof json !== "object") {
    return "";
  }
  return normalizeText(
    json["@odata.nextLink"]
      || json["odata.nextLink"]
      || json.__next
      || json.d?.["@odata.nextLink"]
      || json.d?.["odata.nextLink"]
      || json.d?.__next
  );
}

function createODataPageSignature(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return "";
  }
  const summarize = (item) => [
    item?.RequestID,
    item?.mainRequestID,
    item?.BTPTicketNumber,
    item?.POContractNumber,
    item?.purchaseOrderNumber,
    item?.marketPurchaseOrderNumber,
    item?.workingNumber,
  ].map(normalizeODataValue).join("|");
  return [
    items.length,
    summarize(items[0]),
    summarize(items[items.length - 1]),
  ].join("::");
}

function summarizeODataAttempt(kind, entitySet, filter, response) {
  const first = firstODataResult(response) || {};
  return {
    kind,
    entitySet,
    filter,
    ok: Boolean(response?.ok),
    status: response?.status || 0,
    resultCount: extractODataResults(response?.json).length,
    firstKeys: Object.keys(first).slice(0, 80),
    importantValues: collectImportantAttemptValues(first),
    error: response?.error || "",
    snippet: normalizeText(response?.textSnippet).slice(0, 1200),
  };
}

function taskToBaseFields(task) {
  const named = task.namedCustomAttributes || {};
  const poItems = normalizeTicketPoItems(
    task.poItems,
    task.poNumbers,
    Object.values(task.poCandidates || {}),
    task.poNumber,
    named["S4 PO No"],
    named["S4 Market PO No"],
    named.POContractNumber,
    named.purchaseOrderNumber,
    named.marketPurchaseOrderNumber
  );
  return {
    caseNumber: normalizeODataValue(task.caseNumber || named["BTP Ticket No"]),
    taskType: normalizeODataValue(task.taskType),
    requestId: pickFirstValue(named.workflowId, named.WorkflowId, named.RequestID, named.requestId),
    userTaskId: extractTaskInstanceId(task),
    request: resolveRequestValue(task),
    poNumber: poItems[0]?.poNumber || pickFirstValue(
      task.poNumber,
      named["S4 PO No"],
      named["S4 Market PO No"],
      named.POContractNumber,
      named.purchaseOrderNumber,
      named.marketPurchaseOrderNumber
    ),
    poItems,
    workingNumber: pickFirstValue(named.workingNumber, named["Working Number"]),
    factoryCode: pickFirstValue(named.factoryCode, named.FactoryCode, named.Factory, named["Factory Code"]),
    originalMot: pickFirstValue(
      task.originalMot,
      named.originalMot,
      named["Original MOT"],
      named.modeOfTransportExternal_name
    ),
    podd: pickFirstValue(task.podd, named.PODD, named.purchaseOrderDeliveryDate),
    requestReason: pickFirstValue(task.requestReason, named["Request Reason"], named.RequestReasonLabel),
    requestedPodd: pickFirstValue(task.requestedPodd, named["Requested PODD"], named.requestedPODD),
    customerComments: pickFirstValue(task.customerComments, named["Customer Comments"]),
  };
}

export function buildHandleRequestOwnerRowFromTask(task = {}) {
  return buildRequestAreaOwnerRowFromTask(task, "Handle Request");
}

export function buildProvideInformationOwnerRowFromTask(task = {}) {
  return buildRequestAreaOwnerRowFromTask(task, "Provide Information");
}

function buildRequestAreaOwnerRowFromTask(task, taskType) {
  const named = task.namedCustomAttributes || {};
  const caseNumber = pickFirstValue(task.caseNumber, named["BTP Ticket No"]);
  const requestArea = pickFirstValue(
    named["Request Area"],
    task.requestCandidates?.["Request Area"],
    task.requestArea
  );
  const poNumber = pickFirstValue(
    task.poNumber,
    named["S4 PO No"],
    named["S4 Market PO No"],
    named.POContractNumber,
    named.purchaseOrderNumber,
    named.marketPurchaseOrderNumber
  );
  const workingNumber = pickFirstValue(
    task.workingNumber,
    named.workingNumber,
    named["Working Number"]
  );
  const factoryCode = pickFirstValue(
    named.factoryCode,
    named.FactoryCode,
    named.Factory,
    named["Factory Code"]
  );

  return resolveTicketOwnerRow({}, {
    caseNumber,
    taskType,
    request: requestArea,
    poNumber,
    workingNumber,
    factoryCode,
  });
}

function extractTaskInstanceId(task) {
  const uiLink = normalizeText(task?.uiLink);
  const uiMatch = uiLink.match(/InstanceID='([^']+)'/i) || uiLink.match(/\/detail_deep\/[^/]+\/([^/]+)/i);
  if (uiMatch) {
    return uiMatch[1];
  }

  const urn = normalizeText(task?.urn);
  const urnMatch = urn.match(/:([0-9a-f]{8}-[0-9a-f-]{27,})$/i);
  return urnMatch ? urnMatch[1] : normalizeText(task?.localId);
}

function collectWorkflowTaskAttributes(task) {
  const attributes = {};
  const customAttributes = task?.CustomAttributeData?.results
    || task?.CustomAttributeData
    || task?.customAttributeData?.results
    || task?.customAttributeData
    || task?.CustomAttributes?.results
    || task?.CustomAttributes
    || [];

  for (const item of Array.isArray(customAttributes) ? customAttributes : []) {
    const name = normalizeODataValue(
      item.Name || item.name || item.Label || item.label || item.AttributeName || item.attributeName
    );
    const value = pickFirstValue(
      item.Value,
      item.value,
      item.Text,
      item.text,
      item.StringValue,
      item.stringValue
    );
    if (name && value) {
      attributes[name] = value;
    }
  }

  for (const [key, value] of Object.entries(task || {})) {
    if (/workflow|request|step/i.test(key)) {
      attributes[key] = pickFirstValue(value);
    }
    const workflowId = parseWorkflowIdFromText(value);
    if (workflowId && !attributes.workflowId) {
      attributes.workflowId = workflowId;
    }
  }

  return attributes;
}

function collectImportantAttemptValues(item) {
  const important = {};
  for (const [key, value] of Object.entries(item || {})) {
    if (/workflow|request|url|link|custom|step|context|application|task|comment|transport|mot|podd/i.test(key)) {
      const normalized = typeof value === "object"
        ? normalizeText(JSON.stringify(value)).slice(0, 500)
        : normalizeText(value);
      if (normalized) {
        important[key] = normalized;
      }
    }
  }
  const workflowId = parseWorkflowIdFromText(JSON.stringify(item || {}));
  if (workflowId) {
    important.parsedWorkflowId = workflowId;
  }
  return important;
}

function parseWorkflowIdFromText(value) {
  const rawText = normalizeText(value);
  const decodedText = safeDecodeURIComponent(rawText);
  const text = `${rawText} ${decodedText}`;
  const match = text.match(/workflowId[=:'"% ]+([0-9a-f]{8}-[0-9a-f-]{27,})/i)
    || text.match(/RequestID[=:'"% ]+([0-9a-f]{8}-[0-9a-f-]{27,})/i);
  return match ? match[1] : "";
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(String(value || ""));
  } catch {
    return String(value || "");
  }
}

function pickLookupItemByPo(items, preferredPoNumber) {
  const normalizedPo = normalizeODataValue(preferredPoNumber);
  if (!normalizedPo || !Array.isArray(items)) {
    return null;
  }
  return items.find((item) => {
    return [
      item?.poNumber,
      item?.POContractNumber,
      item?.s4PONumber,
      item?.s4marketPoNumber,
      item?.purchaseOrderNumber,
      item?.marketPurchaseOrderNumber,
    ].map(normalizeODataValue).includes(normalizedPo);
  }) || null;
}

function resolveRequestValue(task) {
  const named = task.namedCustomAttributes || {};
  const taskType = normalizeText(task.taskType).toLowerCase();
  if (taskType.includes("review main")) {
    return pickFirstValue(named["Request Category"], named["Request Area"], named["Type Of Process"]);
  }
  if (taskType.includes("review sub")) {
    return pickFirstValue(named["Request Area"], named["Request Category"], named["Type Of Process"]);
  }
  return pickFirstValue(named["Type Of Process"], named["Request Area"], named["Request Category"], named["Task Of Process"]);
}

function pickFirstValue(...values) {
  for (const value of values) {
    const normalized = normalizeODataValue(value);
    if (normalized) {
      return normalized;
    }
  }
  return "";
}

function normalizeODataValue(value) {
  const normalized = normalizeText(value);
  return normalized && normalized.toLowerCase() !== "null" ? normalized : "";
}

export function isSupportedTicketOwnerTaskType(taskOrType) {
  if (!taskOrType || typeof taskOrType !== "object") {
    return isSupportedTicketOwnerTaskTypeOption(taskOrType);
  }

  const explicitTaskType = normalizeText(taskOrType.taskType);
  if (isSupportedTicketOwnerTaskTypeOption(explicitTaskType)) {
    return true;
  }
  if (explicitTaskType && normalizeText(explicitTaskType).toLowerCase() !== "workflow task") {
    return false;
  }

  return [taskOrType.subject, taskOrType.text].some((value) => {
    const normalized = normalizeText(value).toLowerCase();
    return SUPPORTED_TICKET_OWNER_TASK_TYPES.some((taskType) => {
      const expected = taskType.toLowerCase();
      const expectedWithApp = `${expected} sap build process automation`;
      return normalized === expected
        || normalized === expectedWithApp
        || normalized.endsWith(` - ${expected}`)
        || normalized.endsWith(` - ${expectedWithApp}`);
    });
  });
}

export function isSupportedTicketOwnerTaskTypeOption(value) {
  const normalized = normalizeText(value).toLowerCase();
  return SUPPORTED_TICKET_OWNER_TASK_TYPES.some(
    (taskType) => normalized === taskType.toLowerCase()
  );
}

export function isSelectedTicketOwnerTaskTypeOption(value) {
  const normalized = normalizeText(value).toLowerCase();
  return SELECTED_TICKET_OWNER_TASK_TYPES.some(
    (taskType) => normalized === taskType.toLowerCase()
  );
}

export function requiresTicketOwnerDetailPage(taskOrType) {
  // A/B/C/D/F/G/H all use the established authenticated request/OData queue.
  // Do not divert A Early/Hold or B into a visible child page merely to enrich
  // optional fields: that regresses the six-way request path and can expose
  // business action controls. Explicit diagnostics may still open a page, but
  // the normal collection plan never requires one.
  void taskOrType;
  return false;
}

async function lookupReviewSubRequestItems(page, requestId, caseNumber, preferredPoNumber, attempts) {
  return lookupReviewSubTicketRequest({
    requestId,
    caseNumber,
    preferredPoNumber,
  }, {
    normalizePoItems: normalizeTicketPoItems,
    pickItemByPo: pickLookupItemByPo,
    queryItemsByFilter: async (filter) => {
      const collection = await odataGetAllResults(page, MAIN_SERVICE_BASE, REVIEW_SUB_ITEM_ENTITY_SET, {
        "$filter": filter,
        "$select": REVIEW_SUB_ITEM_SELECT,
        "$top": String(DEFAULT_ODATA_PAGE_SIZE),
      });
      collection.responses.forEach((response, index) => {
        attempts.push(summarizeODataAttempt(
          "review-sub-items",
          REVIEW_SUB_ITEM_ENTITY_SET,
          `${filter};page=${index + 1}`,
          response
        ));
      });
      return collection.items;
    },
    queryTicketByFilter: async (filter) => {
      const response = await odataGet(page, MAIN_SERVICE_BASE, "ProcessRequest_SubTicket", {
        "$filter": filter,
        "$select": "RequestID,mainRequestID,BTPTicketNumber,requestArea,requestAreaName,RequestCategory_ID,subject",
        "$top": "5",
      });
      attempts.push(summarizeODataAttempt(
        "review-sub-ticket",
        "ProcessRequest_SubTicket",
        filter,
        response
      ));
      return firstODataResult(response);
    },
  });
}

export function isReviewMainTicketResolutionTask(taskOrType) {
  return taskTypeSearchText(taskOrType).includes("review main ticket resolution");
}

export function isEarlyHoldShipmentProvideFeedbackTask(taskOrType) {
  const searchText = taskTypeSearchText(taskOrType);
  if (!searchText.includes("provide feedback")) {
    return false;
  }
  if (!taskOrType || typeof taskOrType !== "object") {
    return isEarlyHoldShipmentRequest(searchText);
  }
  return isEarlyHoldShipmentRequest(
    taskOrType.request
    || taskOrType.Request
    || resolveRequestValue(taskOrType)
  );
}

export function planTicketOwnerTaskLookups(tasks, options = {}) {
  const sourceTasks = Array.isArray(tasks) ? tasks : [];
  const maxTaskLookupCount = normalizePositiveInteger(
    options.maxTaskLookupCount,
    Math.max(sourceTasks.length, 1)
  );
  const allCandidateTasks = sourceTasks.filter((task) => isSupportedTicketOwnerTaskType(task));
  const candidateTasks = allCandidateTasks.slice(0, maxTaskLookupCount);
  const detailTasks = candidateTasks.filter((task) => requiresTicketOwnerDetailPage(task));
  const requestTasks = candidateTasks.filter((task) => !requiresTicketOwnerDetailPage(task));
  const unsupportedTasks = sourceTasks.filter((task) => !isSupportedTicketOwnerTaskType(task));

  return {
    candidateTasks,
    requestTasks,
    detailTasks,
    unsupportedTasks,
    deferredTaskCount: Math.max(0, allCandidateTasks.length - candidateTasks.length),
  };
}

function taskTypeSearchText(taskOrType) {
  if (taskOrType && typeof taskOrType === "object") {
    return [taskOrType.taskType, taskOrType.subject, taskOrType.text]
      .map((value) => normalizeText(value).toLowerCase())
      .filter(Boolean)
      .join(" ");
  }
  return normalizeText(taskOrType).toLowerCase();
}

function summarizeUnsupportedTask(task = {}) {
  return {
    caseNumber: normalizeODataValue(task.caseNumber),
    taskType: normalizeODataValue(task.taskType),
    subject: normalizeODataValue(task.subject || task.text).slice(0, 240),
  };
}

function isHandleRequestTask(taskOrType) {
  return taskTypeSearchText(taskOrType).includes("handle request");
}

function isProvideInformationTask(taskOrType) {
  if (!taskOrType || typeof taskOrType !== "object") {
    return normalizeText(taskOrType).toLowerCase() === "provide information";
  }
  const explicitTaskType = normalizeText(taskOrType.taskType).toLowerCase();
  if (explicitTaskType === "provide information") {
    return true;
  }
  if (explicitTaskType && explicitTaskType !== "workflow task") {
    return false;
  }
  return [taskOrType.subject, taskOrType.text].some((value) => {
    const normalized = normalizeText(value).toLowerCase();
    return normalized === "provide information"
      || normalized.endsWith(" - provide information")
      || normalized.endsWith(" - provide information sap build process automation");
  });
}

function collectMissingRequiredFields(row) {
  // PO row cardinality is authoritative: keep every discovered PO row even
  // when Working Number must remain blank because no lookup source was uploaded.
  const requiredFields = REQUIRED_OUTPUT_FIELDS.filter((field) => field !== "Working Number");
  return requiredFields.filter((field) => !normalizeText(row?.[field]));
}

export function isTicketOwnerLookupInterruption(error, page) {
  if (isBrowserTargetClosedError(error)) {
    return true;
  }
  try {
    if (page?.isClosed?.()) {
      return true;
    }
  } catch {
    return true;
  }
  try {
    const browser = page?.context?.()?.browser?.();
    return Boolean(browser && !browser.isConnected?.());
  } catch {
    return true;
  }
}

function escapeODataString(value) {
  return String(value || "").replace(/'/g, "''");
}

async function reportLookupProgress(options, progress) {
  if (typeof options?.reportProgress !== "function") {
    return;
  }
  await options.reportProgress(progress);
}

function estimateLookupProgress(completedCount, totalCount) {
  const total = Math.max(1, Number(totalCount) || 1);
  const completed = Math.max(0, Number(completedCount) || 0);
  return Math.min(94, 18 + Math.round((completed / total) * 72));
}

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function normalizeTicketLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.min(Math.floor(parsed), Number.MAX_SAFE_INTEGER);
}

function scaleTicketLimit(value, multiplier, minimum = 1) {
  if (value >= Number.MAX_SAFE_INTEGER) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.max(minimum, Math.min(Number.MAX_SAFE_INTEGER, value * multiplier));
}

function summarizePlannedTaskForCoverage(task = {}) {
  const base = taskToBaseFields(task);
  return {
    caseNumber: base.caseNumber,
    taskType: base.taskType,
    subject: normalizeText(task.subject),
    text: normalizeText(task.text),
  };
}
