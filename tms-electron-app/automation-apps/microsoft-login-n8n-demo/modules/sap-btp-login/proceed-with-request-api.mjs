export const PROCEED_WITH_REQUEST_CONCURRENCY = 4;
export const PROCEED_WITH_REQUEST_TASK_TYPE = "Proceed with Request";
export const PROCEED_WITH_REQUEST_TASK_DEFINITION_ID =
  "usertask1@ppe.poa.wf.proceedwithrequest";
export const PROCEED_WITH_REQUEST_EXECUTION_MODE = "sap-odata-request";
export const PROCEED_WITH_REQUEST_VERIFICATION_MODE =
  "proceed-with-request-odata-action";

const TASK_CENTER_TASKS_PATH =
  "/comsapbpminbox-service.comsapbpmtcinbox/task-center-service/v1/tasks";
const WORKFLOW_RUNTIME_ROOT =
  "/comsapspaprocessautomation.comsapspainbox/" +
  "~4f0f2ece-6dff-48d2-9fef-baea8f87263d~/bpmworkflowruntime";
const MAKE_DECISIONS_ROOT =
  "/zscpoadecfs.comadidasproductsupplyzscpoadecfs/v2/make-decisions";
const TASK_PAGE_SIZE = 100;
const MAX_TASK_PAGES = 50;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_VERIFICATION_ATTEMPTS = 12;
const ACTIVE_TASK_STATUSES = new Set(["READY", "RESERVED"]);
const GUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function executeProceedWithRequestCasesByApi(
  page,
  caseGroups,
  options = {}
) {
  const groups = normalizeCaseGroups(caseGroups);
  const request = typeof options.request === "function"
    ? options.request
    : (requestOptions) => executeAuthenticatedBrowserRequest(page, requestOptions);
  const onProgress = typeof options.onProgress === "function"
    ? options.onProgress
    : async () => {};
  const wait = typeof options.wait === "function"
    ? options.wait
    : (waitMs) => new Promise((resolve) => setTimeout(resolve, waitMs));
  const concurrency = normalizeConcurrency(options.concurrency);
  const maxAttempts = normalizePositiveInteger(
    options.maxAttempts,
    DEFAULT_MAX_ATTEMPTS
  );
  const verificationAttempts = normalizePositiveInteger(
    options.verificationAttempts,
    DEFAULT_VERIFICATION_ATTEMPTS
  );
  const requestedCaseNumbers = groups.map((group) => group.caseNumber);
  const progress = createProgressReporter(onProgress, {
    concurrency,
    totalCount: groups.length,
  });

  await progress.emit({
    phase: "proceed-request-api-discovery",
    message: "正在读取 Proceed with Request 后台任务",
    pendingCount: groups.length,
  });
  const candidates = await discoverProceedWithRequestTasks(
    request,
    requestedCaseNumbers,
    options
  );
  const matchedGroups = groups.filter((group) => candidates.has(group.caseNumber));
  const unmatchedCaseNumbers = groups
    .filter((group) => !candidates.has(group.caseNumber))
    .map((group) => group.caseNumber);

  await progress.emit({
    phase: "proceed-request-api-ready",
    message: matchedGroups.length > 0
      ? `已找到 ${matchedGroups.length} 个 Proceed with Request Case，开始四并发提交`
      : "没有找到 Proceed with Request Case，将按原任务类型继续处理",
    matchedCount: matchedGroups.length,
    pendingCount: matchedGroups.length,
    unmatchedCount: unmatchedCaseNumbers.length,
  });

  const results = await runWithConcurrency(
    matchedGroups,
    concurrency,
    async (group) => {
      progress.activate(group.caseNumber);
      await progress.emit({
        phase: "proceed-request-api-running",
        message: `正在直接提交 Case ${group.caseNumber}`,
        caseNumber: group.caseNumber,
        matchedCount: matchedGroups.length,
        unmatchedCount: unmatchedCaseNumbers.length,
      });
      let result;
      try {
        result = await executeProceedWithRequestCaseByApi(
          request,
          group,
          candidates.get(group.caseNumber),
          {
            maxAttempts,
            verificationAttempts,
            verificationWaitMs: normalizePositiveInteger(
              options.verificationWaitMs,
              500
            ),
            wait,
          }
        );
      } catch (error) {
        result = {
          ok: false,
          caseNumber: group.caseNumber,
          taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
          executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
          verificationMode: PROCEED_WITH_REQUEST_VERIFICATION_MODE,
          attemptCount: 0,
          error: error?.message || String(error),
        };
      }
      progress.complete(group.caseNumber, result.ok);
      await progress.emit({
        phase: result.ok
          ? "proceed-request-api-case-complete"
          : "proceed-request-api-case-failed",
        message: result.ok
          ? `Case ${group.caseNumber} 已通过模拟请求完成`
          : `Case ${group.caseNumber} 模拟请求失败`,
        caseNumber: group.caseNumber,
        matchedCount: matchedGroups.length,
        unmatchedCount: unmatchedCaseNumbers.length,
        error: result.error || "",
      });
      return result;
    }
  );
  await progress.flush();

  const resultByCaseNumber = Object.fromEntries(
    results.map((result) => [result.caseNumber, result])
  );
  return {
    executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
    concurrency,
    matchedCaseNumbers: matchedGroups.map((group) => group.caseNumber),
    unmatchedCaseNumbers,
    completedCount: results.filter((result) => result.ok).length,
    failedCount: results.filter((result) => !result.ok).length,
    results,
    resultByCaseNumber,
  };
}

export async function discoverProceedWithRequestTasks(
  request,
  caseNumbers,
  options = {}
) {
  const wanted = new Set(
    (Array.isArray(caseNumbers) ? caseNumbers : [])
      .map(normalizeCaseNumber)
      .filter(Boolean)
  );
  const found = new Map();
  const maxPages = normalizePositiveInteger(options.maxTaskPages, MAX_TASK_PAGES);

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const response = await request({
      operation: "list-task-center-tasks",
      method: "GET",
      path: buildTaskCenterTasksPath(pageIndex * TASK_PAGE_SIZE),
      accept: "application/json",
    });
    requireSuccessfulResponse(response, "读取 Task Center 任务列表");
    const tasks = normalizeCollection(parseResponsePayload(response));
    for (const task of tasks) {
      const caseNumber = extractProceedWithRequestCaseNumber(task?.subject);
      if (!caseNumber || !wanted.has(caseNumber) || found.has(caseNumber)) continue;
      const taskId = String(task?.localId || task?.id || "").trim();
      if (!GUID_PATTERN.test(taskId)) continue;
      found.set(caseNumber, {
        ...task,
        caseNumber,
        taskId,
      });
    }
    if (found.size >= wanted.size || tasks.length < TASK_PAGE_SIZE) break;
  }

  return found;
}

export async function executeProceedWithRequestCaseByApi(
  request,
  group,
  candidate,
  options = {}
) {
  const caseNumber = normalizeCaseNumber(group?.caseNumber);
  const taskId = String(candidate?.taskId || candidate?.localId || "").trim();
  if (!caseNumber) {
    throw new Error("Proceed with Request 缺少 Case Number。");
  }
  requireGuid(taskId, "userTaskId");
  const maxAttempts = normalizePositiveInteger(
    options.maxAttempts,
    DEFAULT_MAX_ATTEMPTS
  );
  const wait = typeof options.wait === "function"
    ? options.wait
    : (waitMs) => new Promise((resolve) => setTimeout(resolve, waitMs));
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const taskMetadataResponse = await request({
        operation: "read-workflow-task",
        method: "GET",
        path: buildTaskCollectionPath(taskId),
        accept: "application/json",
      });
      requireSuccessfulResponse(
        taskMetadataResponse,
        `读取 Case ${caseNumber} 的工作流任务`
      );
      const taskMetadata = normalizeEntity(parseResponsePayload(taskMetadataResponse));
      validateProceedWithRequestTaskMetadata(taskMetadata, taskId);
      const requestId = extractWorkflowRequestId(taskMetadata?.GUI_Link);
      requireGuid(requestId, "RequestID");

      const headResponse = await request({
        operation: "read-process-request-head",
        method: "GET",
        path: buildProcessRequestHeadPath(requestId, taskId),
        accept: "application/json",
      });
      requireSuccessfulResponse(
        headResponse,
        `读取 Case ${caseNumber} 的业务请求`
      );
      const requestHead = normalizeEntity(parseResponsePayload(headResponse));
      validateProcessRequestHead(requestHead, caseNumber, requestId, taskId);

      const csrfToken = await fetchMakeDecisionsCsrfToken(request);
      const actionResponse = await request({
        operation: "submit-proceed-with-request",
        method: "POST",
        path: buildProceedWithRequestActionPath(requestId, taskId),
        accept: "application/json",
        contentType: "application/json",
        csrfToken,
      });
      if (!isSuccessfulStatus(actionResponse?.status)) {
        throw createResponseError(
          actionResponse,
          `提交 Case ${caseNumber} 的 Proceed with Request`
        );
      }

      const verification = await verifyProceedWithRequestCompletion(
        request,
        taskId,
        {
          attempts: options.verificationAttempts,
          waitMs: options.verificationWaitMs,
          wait,
        }
      );
      if (!verification.verified) {
        return {
          ok: false,
          accepted: true,
          caseNumber,
          taskId,
          requestId,
          taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
          executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
          verificationMode: PROCEED_WITH_REQUEST_VERIFICATION_MODE,
          attemptCount: attempt,
          httpStatus: Number(actionResponse?.status || 0),
          finalTaskStatus: verification.status,
          error:
            `Case ${caseNumber} 的 OData 动作已返回成功，但任务状态尚未完成；` +
            "为避免重复提交，系统不会再次发送动作请求。",
        };
      }
      return {
        ok: true,
        accepted: true,
        verified: true,
        caseNumber,
        taskId,
        requestId,
        taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
        executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
        verificationMode: PROCEED_WITH_REQUEST_VERIFICATION_MODE,
        attemptCount: attempt,
        retryCount: attempt - 1,
        httpStatus: Number(actionResponse?.status || 0),
        finalTaskStatus: verification.status,
      };
    } catch (error) {
      lastError = error;
      if (error?.actionAccepted === true || attempt >= maxAttempts) break;
      await wait(Math.min(1500, 250 * attempt));
    }
  }

  return {
    ok: false,
    accepted: false,
    caseNumber,
    taskId,
    taskType: PROCEED_WITH_REQUEST_TASK_TYPE,
    executionMode: PROCEED_WITH_REQUEST_EXECUTION_MODE,
    verificationMode: PROCEED_WITH_REQUEST_VERIFICATION_MODE,
    attemptCount: maxAttempts,
    retryCount: Math.max(0, maxAttempts - 1),
    error:
      `${lastError?.message || "Proceed with Request 模拟请求失败。"} ` +
      `已达到 ${maxAttempts} 次自动重试上限。`,
  };
}

export function buildTaskCenterTasksPath(skip = 0) {
  const query = new URLSearchParams({
    "$top": String(TASK_PAGE_SIZE),
    "$skip": String(Math.max(0, Number(skip) || 0)),
    "$orderby": "createdAt desc,urn asc",
    "$filter": "(status eq 'READY' or status eq 'RESERVED')",
  });
  return `${TASK_CENTER_TASKS_PATH}?${query.toString()}`;
}

export function buildTaskCollectionPath(taskId) {
  requireGuid(taskId, "userTaskId");
  return (
    `${WORKFLOW_RUNTIME_ROOT}/v1/tcm/` +
    `TaskCollection(SAP__Origin='NA',InstanceID='${taskId}')?` +
    "$format=json&$expand=CustomAttributeData"
  );
}

export function buildProcessRequestHeadPath(requestId, taskId) {
  requireGuid(requestId, "RequestID");
  requireGuid(taskId, "userTaskId");
  return (
    `${MAKE_DECISIONS_ROOT}/ProcessRequests_Head(guid'${requestId}')?` +
    `$format=json&$expand=Items&userTaskId=${taskId}`
  );
}

export function buildProceedWithRequestActionPath(requestId, taskId) {
  requireGuid(requestId, "RequestID");
  requireGuid(taskId, "userTaskId");
  return (
    `${MAKE_DECISIONS_ROOT}/ProcessRequests_Head_ProceedWithRequestAction?` +
    `RequestID=guid'${requestId}'&userTaskId=guid'${taskId}'`
  );
}

export function extractProceedWithRequestCaseNumber(subject) {
  const match = String(subject || "")
    .replace(/\s+/g, " ")
    .trim()
    .match(/^(.+?)\s+-\s+Proceed with Request$/i);
  return normalizeCaseNumber(match?.[1]);
}

export function extractWorkflowRequestId(guiLink) {
  const match = String(guiLink || "").match(
    /[?&]workflowId=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:&|$)/i
  );
  return String(match?.[1] || "").toLowerCase();
}

export async function runWithConcurrency(items, concurrency, worker) {
  const source = Array.isArray(items) ? items : [];
  if (source.length === 0) return [];
  const limit = Math.min(normalizeConcurrency(concurrency), source.length);
  const results = new Array(source.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= source.length) return;
      results[index] = await worker(source[index], index);
    }
  }));
  return results;
}

async function fetchMakeDecisionsCsrfToken(request) {
  for (const path of [`${MAKE_DECISIONS_ROOT}/`, `${MAKE_DECISIONS_ROOT}/$metadata`]) {
    const response = await request({
      operation: "fetch-make-decisions-csrf",
      method: "GET",
      path,
      accept: path.endsWith("$metadata")
        ? "application/xml,text/xml"
        : "application/json",
      fetchCsrf: true,
    });
    const token = String(
      response?.csrfToken ||
      response?.headers?.["x-csrf-token"] ||
      ""
    ).trim();
    if (isSuccessfulStatus(response?.status) && token) return token;
  }
  throw new Error("无法从 SAP Make Decisions 服务获取 CSRF Token。");
}

async function verifyProceedWithRequestCompletion(request, taskId, options = {}) {
  const attempts = normalizePositiveInteger(
    options.attempts,
    DEFAULT_VERIFICATION_ATTEMPTS
  );
  const waitMs = normalizePositiveInteger(options.waitMs, 500);
  const wait = typeof options.wait === "function"
    ? options.wait
    : (duration) => new Promise((resolve) => setTimeout(resolve, duration));
  let status = "";

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const response = await request({
      operation: "verify-workflow-task-completion",
      method: "GET",
      path: buildTaskCollectionPath(taskId),
      accept: "application/json",
    });
    if (Number(response?.status) === 404) {
      return { verified: true, status: "NOT_FOUND", attempt };
    }
    if (isSuccessfulStatus(response?.status)) {
      const metadata = normalizeEntity(parseResponsePayload(response));
      status = String(metadata?.Status || metadata?.status || "").trim().toUpperCase();
      if (status && !ACTIVE_TASK_STATUSES.has(status)) {
        return { verified: true, status, attempt };
      }
    }
    if (attempt < attempts) await wait(waitMs);
  }
  return { verified: false, status: status || "UNKNOWN", attempt: attempts };
}

function validateProceedWithRequestTaskMetadata(metadata, taskId) {
  const definitionId = String(
    metadata?.TaskDefinitionID || metadata?.taskDefinitionId || ""
  ).trim().toLowerCase();
  const definitionName = String(
    metadata?.TaskDefinitionName || metadata?.taskDefinitionName || ""
  ).replace(/\s+/g, " ").trim().toLowerCase();
  const status = String(metadata?.Status || metadata?.status || "")
    .trim()
    .toUpperCase();
  const instanceId = String(metadata?.InstanceID || metadata?.instanceId || taskId)
    .trim()
    .toLowerCase();
  if (definitionId !== PROCEED_WITH_REQUEST_TASK_DEFINITION_ID) {
    throw new Error(
      `任务 ${taskId} 不是 Proceed with Request（TaskDefinitionID=${definitionId || "空"}）。`
    );
  }
  if (definitionName !== PROCEED_WITH_REQUEST_TASK_TYPE.toLowerCase()) {
    throw new Error(
      `任务 ${taskId} 类型名称不是 Proceed with Request（${definitionName || "空"}）。`
    );
  }
  if (!ACTIVE_TASK_STATUSES.has(status)) {
    throw new Error(`任务 ${taskId} 当前状态为 ${status || "未知"}，不可提交。`);
  }
  if (instanceId !== taskId.toLowerCase()) {
    throw new Error(`任务返回的 InstanceID 与 userTaskId 不一致。`);
  }
}

function validateProcessRequestHead(head, caseNumber, requestId, taskId) {
  const returnedCaseNumber = normalizeCaseNumber(
    head?.BTPTicketNumber || head?.btpTicketNumber
  );
  const returnedRequestId = String(head?.RequestID || head?.requestId || "")
    .trim()
    .toLowerCase();
  const returnedTaskId = String(head?.userTaskId || head?.UserTaskId || taskId)
    .trim()
    .toLowerCase();
  if (returnedCaseNumber !== caseNumber) {
    throw new Error(
      `业务请求的 Case Number ${returnedCaseNumber || "为空"} 与 Excel 的 ${caseNumber} 不一致。`
    );
  }
  if (returnedRequestId !== requestId.toLowerCase()) {
    throw new Error("业务请求返回的 RequestID 与任务链接不一致。");
  }
  if (returnedTaskId && returnedTaskId !== taskId.toLowerCase()) {
    throw new Error("业务请求返回的 userTaskId 与 Task Center 任务不一致。");
  }
}

function createProgressReporter(onProgress, base) {
  const activeCases = new Set();
  let completedCount = 0;
  let successCount = 0;
  let failedCount = 0;
  let chain = Promise.resolve();
  const emit = (details = {}) => {
    const snapshot = {
      ...base,
      completedCount,
      successCount,
      failedCount,
      pendingCount: Math.max(
        0,
        Number(details.matchedCount ?? base.totalCount) - completedCount
      ),
      currentTickets: Array.from(activeCases).slice(0, base.concurrency),
      ...details,
    };
    chain = chain
      .then(() => onProgress(snapshot))
      .catch(() => {});
    return chain;
  };
  return {
    activate(caseNumber) {
      activeCases.add(caseNumber);
    },
    complete(caseNumber, ok) {
      activeCases.delete(caseNumber);
      completedCount += 1;
      if (ok) successCount += 1;
      else failedCount += 1;
    },
    emit,
    flush: () => chain,
  };
}

async function executeAuthenticatedBrowserRequest(page, requestOptions) {
  if (!page || typeof page.evaluate !== "function") {
    throw new Error("Proceed with Request 模拟请求缺少已登录的浏览器页面。");
  }
  return page.evaluate(async (request) => {
    const url = new URL(request.path, location.origin);
    const headers = {
      accept: request.accept || "application/json",
    };
    if (request.contentType) headers["content-type"] = request.contentType;
    if (request.fetchCsrf) headers["x-csrf-token"] = "Fetch";
    if (request.csrfToken) headers["x-csrf-token"] = request.csrfToken;
    const response = await fetch(url.toString(), {
      method: request.method || "GET",
      credentials: "include",
      headers,
      body: request.body === undefined ? undefined : request.body,
    });
    return {
      status: response.status,
      ok: response.ok,
      text: await response.text(),
      csrfToken: response.headers.get("x-csrf-token") || "",
      contentType: response.headers.get("content-type") || "",
    };
  }, requestOptions);
}

function normalizeCaseGroups(caseGroups) {
  const seen = new Set();
  return (Array.isArray(caseGroups) ? caseGroups : [])
    .map((group) => ({
      ...group,
      caseNumber: normalizeCaseNumber(group?.caseNumber),
      entries: Array.isArray(group?.entries) ? group.entries : [],
    }))
    .filter((group) => {
      if (!group.caseNumber || seen.has(group.caseNumber)) return false;
      seen.add(group.caseNumber);
      return true;
    });
}

function normalizeCollection(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.value)) return payload.value;
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.d?.results)) return payload.d.results;
  return [];
}

function normalizeEntity(payload) {
  if (payload?.d && !Array.isArray(payload.d)) return payload.d;
  return payload && typeof payload === "object" ? payload : {};
}

function parseResponsePayload(response) {
  if (response?.json && typeof response.json === "object") return response.json;
  const text = String(response?.text || "").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      `SAP 接口返回了无法解析的数据（HTTP ${Number(response?.status || 0)}）。`
    );
  }
}

function requireSuccessfulResponse(response, actionLabel) {
  if (!isSuccessfulStatus(response?.status)) {
    throw createResponseError(response, actionLabel);
  }
}

function createResponseError(response, actionLabel) {
  const status = Number(response?.status || 0);
  const body = String(response?.text || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const error = new Error(
    `${actionLabel}失败：HTTP ${status || "无响应"}${body ? `，${body}` : ""}`
  );
  error.httpStatus = status;
  return error;
}

function isSuccessfulStatus(status) {
  const numeric = Number(status);
  return numeric >= 200 && numeric < 300;
}

function requireGuid(value, label) {
  if (!GUID_PATTERN.test(String(value || "").trim())) {
    throw new Error(`${label} 不是有效的 GUID。`);
  }
}

function normalizeConcurrency(value) {
  return Math.min(
    PROCEED_WITH_REQUEST_CONCURRENCY,
    normalizePositiveInteger(value, PROCEED_WITH_REQUEST_CONCURRENCY)
  );
}

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function normalizeCaseNumber(value) {
  return String(value ?? "")
    .replace(/\u00ad/g, "")
    .replace(/\s+/g, "")
    .trim()
    .toUpperCase();
}
