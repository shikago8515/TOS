import { access, mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";

import {
  resultWorkbookFileName,
  writeInspectionReportResultWorkbook,
} from "./artifacts.mjs";

import { attachActiveRunBrowserSession } from "../../shared/active-run-browser-session.mjs";
import {
  persistInspectionReportAutoDownloadCheckpoint,
  prepareInspectionReportAutoDownloadRun,
} from "./workflow.mjs";
import {
  buildInspectionReportChromeLaunchOptions,
  INSPECTION_REPORT_BROWSER_ENGINE,
} from "./browser-launch.mjs";
import {
  attachTradeBeyondAuthorizationRefreshToken,
  readTradeBeyondAuthorizationRefreshToken,
} from "./tradebeyond-session.mjs";

const TRADEBEYOND_ORIGIN = "https://adidas.tradebeyond.com";
const CURRENT_USER_API_PATH = "/api/users/current";
const WORKING_FOR_USERS_API_PATH = "/api/users/getWorkingForUserList/id=";
const CHECK_SWITCH_VENDOR_API_PATH = "/api/users/checkSwitchVendor/domainId=";
const SWITCH_USER_API_PATH = "/api/users/switchUser?domainId=";
const SWITCH_USERS_API_PATH = "/api/users/getSwitchUserList/id=";
const AUTH_LOGIN_API_PATH = "/api/auth/login";
const AUTH_REFRESH_API_PATH = "/api/auth/refresh";
const OAUTH_TOKEN_API_PATH = "/oauth2/token";
const OAUTH_CLIENT_AUTHORIZATION = `Basic ${Buffer.from("cbx:cbx@123").toString("base64")}`;
const INSPECTION_REPORT_VIEW_API_PATH = "/api/views/v2/inspectReportView";
const INSPECTION_REPORT_LIST_API_PATH = "/api/inspectReport/view/inspectReportView";
const INSPECTION_REPORT_DETAIL_API_PATH = "/api/inspect_reports";
const INSPECTION_REPORT_PREVIEW_PATH = "/document-review/quality/inspectReport";
const VPO_FILTER_FIELD = "CF_InspectReport_custAggregate8";
const DEFAULT_DOWNLOAD_CONCURRENCY = 6;
const MIN_DOWNLOAD_CONCURRENCY = 1;
const MAX_DOWNLOAD_CONCURRENCY = 6;
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_PREVIEW_TIMEOUT_MS = 60000;
const DEFAULT_FALLBACK_PREVIEW_TIMEOUT_MS = 30000;
const DEFAULT_PREVIEW_RENDER_ATTEMPTS = 2;
const DEFAULT_FAILED_QUEUE_RETRY_DELAY_MS = 750;
const DEFAULT_FAILED_QUEUE_MAX_ATTEMPTS = 3;
const DEFAULT_BROWSER_RESTART_ATTEMPTS = 3;
const DEFAULT_BROWSER_RESTART_DELAY_MS = 1000;
const DEFAULT_BROWSER_DISCONNECT_DRAIN_DELAY_MS = 3500;
const DEFAULT_BROWSER_SESSION_REPORT_LIMIT = 24;
const DEFAULT_WORKER_RECYCLE_REPORT_LIMIT = 8;
const DEFAULT_AUTHORIZATION_REFRESH_SKEW_MS = 5 * 60 * 1000;
const KNOWN_PREVIEW_VERSION_FALLBACKS = [0, 1, 2];
const MIN_PDF_BYTES = 1024;
const MAX_LIST_PAGES = 500;
const DEFAULT_BROWSER_AUTH_TTL_MS = 24 * 60 * 60 * 1000;
const INSPECTION_REPORT_FACTORY_AUTHORIZATION = Symbol("inspection-report-factory-authorization");

export function resolveInspectionReportDownloadConcurrency(options = {}) {
  const raw = options.downloadConcurrency
    ?? options.concurrency
    ?? options.config?.inspectionReportDownloadConcurrency
    ?? options.config?.inspectionReportConcurrency
    ?? DEFAULT_DOWNLOAD_CONCURRENCY;
  const value = Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_DOWNLOAD_CONCURRENCY;
  return Math.max(
    MIN_DOWNLOAD_CONCURRENCY,
    Math.min(MAX_DOWNLOAD_CONCURRENCY, Math.floor(value)),
  );
}

export function resolveInspectionReportPdfWorkerCount(options = {}) {
  const groupCount = Math.max(0, Math.floor(Number(options.groupCount) || 0));
  if (!groupCount) return 0;
  return Math.min(
    resolveInspectionReportDownloadConcurrency({
      downloadConcurrency: options.workerCount ?? options.downloadConcurrency,
    }),
    groupCount,
  );
}

export function createTradeBeyondBrowserAuthorizationWriteQueue() {
  let operationChain = Promise.resolve();
  return {
    run(task) {
      if (typeof task !== "function") {
        throw new TypeError("TradeBeyond 浏览器授权写入任务必须是函数。");
      }
      const operation = operationChain.then(task, task);
      operationChain = operation.catch(() => undefined);
      return operation;
    },
  };
}

export function normalizeInspectionReportVersion(version, fallbackVersion = 2) {
  if (version !== undefined && version !== null && String(version).trim() !== "") {
    const value = Number(version);
    if (Number.isFinite(value) && value >= 0) return Math.floor(value);
  }
  const fallback = Number(fallbackVersion);
  return Number.isFinite(fallback) && fallback >= 0 ? Math.floor(fallback) : 2;
}

export function buildInspectionReportVersionCandidates(version, allowFallback = false) {
  const primaryVersion = normalizeInspectionReportVersion(version);
  if (!allowFallback) return [primaryVersion];
  return Array.from(new Set([
    primaryVersion,
    ...KNOWN_PREVIEW_VERSION_FALLBACKS,
  ]));
}

export function buildInspectionReportPdfOptions(filePath) {
  return {
    path: filePath,
    format: "A4",
    printBackground: true,
    preferCSSPageSize: false,
    tagged: true,
    scale: 0.94,
    margin: {
      top: "8mm",
      right: "8mm",
      bottom: "8mm",
      left: "8mm",
    },
  };
}

export async function runInspectionReportPdfWorkerPool(options = {}) {
  const items = Array.isArray(options.items) ? options.items : [];
  const workers = Array.isArray(options.workers) ? options.workers : [];
  if (typeof options.processItem !== "function") {
    throw new TypeError("processItem must be a function.");
  }
  let nextIndex = 0;
  let fatalError = null;
  await Promise.all(workers.map(async (worker) => {
    while (worker?.available !== false && !fatalError) {
      throwIfInspectionReportRunCancelled(options.activeRun, "headless-preview-worker-pool");
      const itemIndex = nextIndex;
      nextIndex += 1;
      if (itemIndex >= items.length) return;
      try {
        await options.processItem(worker, items[itemIndex], itemIndex);
      } catch (error) {
        fatalError ||= error;
      }
    }
  }));
  if (fatalError) throw fatalError;
}

export async function runInspectionReportRetryQueue(options = {}) {
  const items = Array.isArray(options.items) ? options.items : [];
  const workers = Array.isArray(options.workers) ? options.workers : [];
  if (typeof options.processItem !== "function") {
    throw new TypeError("processItem must be a function.");
  }
  const retryDelayMs = Math.max(
    0,
    Number(options.retryDelayMs ?? DEFAULT_FAILED_QUEUE_RETRY_DELAY_MS) || 0,
  );
  const configuredMaxAttempts = Number(options.maxAttempts);
  const maxAttempts = Number.isFinite(configuredMaxAttempts)
    ? Math.max(1, Math.floor(configuredMaxAttempts))
    : Number.POSITIVE_INFINITY;
  let round = 0;
  let queue = items.map((item) => ({
    item,
    retryAttempt: 0,
  }));

  while (queue.length > 0) {
    throwIfInspectionReportRunCancelled(options.activeRun, "headless-preview-retry-queue");
    const availableWorkers = workers.filter((worker) => worker?.available !== false);
    if (!availableWorkers.length) {
      throw new Error("所有 Preview Report PDF worker 均不可用，待重试队列无法继续。");
    }

    round += 1;
    const currentRound = queue;
    const retryEntries = new Array(currentRound.length);
    const processedIndexes = new Set();
    await runInspectionReportPdfWorkerPool({
      activeRun: options.activeRun,
      items: currentRound,
      workers: availableWorkers,
      processItem: async (worker, entry, itemIndex) => {
        processedIndexes.add(itemIndex);
        const outcome = await options.processItem(worker, entry.item, {
          itemIndex,
          retryAttempt: entry.retryAttempt,
          round,
        });
        if (outcome?.retry && entry.retryAttempt + 1 < maxAttempts) {
          retryEntries[itemIndex] = {
            item: entry.item,
            retryAttempt: entry.retryAttempt + 1,
          };
        } else if (outcome?.retry) {
          await options.onItemExhausted?.(entry.item, {
            itemIndex,
            retryAttempt: entry.retryAttempt,
            round,
            totalAttempts: entry.retryAttempt + 1,
          });
        }
      },
    });

    for (let itemIndex = 0; itemIndex < currentRound.length; itemIndex += 1) {
      if (processedIndexes.has(itemIndex)) continue;
      retryEntries[itemIndex] = currentRound[itemIndex];
    }
    queue = retryEntries.filter(Boolean);
    await options.onRoundFinished?.({
      completedCount: currentRound.length - queue.length,
      retryCount: queue.length,
      round,
    });
    if (queue.length > 0 && retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      throwIfInspectionReportRunCancelled(options.activeRun, "headless-preview-retry-delay");
    }
  }
}

export function shouldRefreshInspectionReportAuthorization(authorization, options = {}) {
  const expiresAtMs = Date.parse(String(authorization?.expiresAt || ""));
  if (!Number.isFinite(expiresAtMs)) return false;
  const nowMs = Number.isFinite(Number(options.nowMs))
    ? Number(options.nowMs)
    : Date.now();
  const configuredSkewMs = Number(options.refreshSkewMs);
  const refreshSkewMs = Number.isFinite(configuredSkewMs)
    ? Math.max(0, Math.min(30 * 60 * 1000, configuredSkewMs))
    : DEFAULT_AUTHORIZATION_REFRESH_SKEW_MS;
  return expiresAtMs <= nowMs + refreshSkewMs;
}

export function throwIfInspectionReportRunCancelled(activeRun, stage = "inspection-report") {
  if (!activeRun?.cancelRequested) return;
  const cancelError = new Error(
    `验货报告任务已请求停止：${activeRun.cancelReason || "user-requested"}`,
  );
  cancelError.currentPoNumber = activeRun.progress?.currentPoNumber || "";
  cancelError.currentReportNumber = activeRun.progress?.currentReportNumber || "";
  throw markTradeBeyondWorkflowInterrupted(cancelError, stage);
}

export function takeInspectionReportRenderSessionBatch(groups, maxReportCount) {
  const candidates = Array.isArray(groups) ? groups : [];
  const configuredLimit = Number(maxReportCount);
  const reportLimit = Number.isFinite(configuredLimit)
    ? Math.max(1, Math.floor(configuredLimit))
    : DEFAULT_BROWSER_SESSION_REPORT_LIMIT;
  const selected = [];
  let selectedReportCount = 0;

  for (const groupResult of candidates) {
    const reportCount = Math.max(1, groupResult?.pendingReports?.length || 0);
    if (selected.length > 0 && selectedReportCount + reportCount > reportLimit) break;
    selected.push(groupResult);
    selectedReportCount += reportCount;
    if (selectedReportCount >= reportLimit) break;
  }
  return selected;
}

export function isRecoverableInspectionReportBrowserInterruption(error, options = {}) {
  if (options.activeRun?.cancelRequested) return false;
  const message = error instanceof Error ? error.message : String(error || "");
  if (isTradeBeyondSessionExpiredError(error)) {
    return false;
  }
  return Boolean(
    error?.code === "TRADEBEYOND_PREVIEW_EMPTY_SHELL"
    || isRecoverableTradeBeyondBrowserNetworkError(error)
    ||
    error?.recoverableBrowserDisconnect
    || options.browser?.isConnected?.() === false
    || /page.*closed|browser.*closed|context.*closed|Target page.*closed|frame.*detached|net::ERR_ABORTED|ECONNRESET|socket hang up|connection.*(?:closed|reset)/i.test(message)
  );
}

export function buildTradeBeyondInspectionReportQueryUrl(poNumber, options = {}) {
  const url = new URL(buildTradeBeyondInspectionReportListUrl(options));
  url.searchParams.set("cbxql", `${VPO_FILTER_FIELD}~${String(poNumber || "").trim()}`);
  return url.toString();
}

export function buildTradeBeyondInspectionReportFilterQuery(options = {}) {
  const fields = options.fields && typeof options.fields === "object" ? options.fields : {};
  const reportDateField = normalizeFilterFieldId(fields.reportDate?.fieldId || fields.reportDate || "reportDate");
  const inspectorField = normalizeFilterFieldId(fields.inspectors?.fieldId || fields.inspectors || "inspectors");
  const factoryField = normalizeFilterFieldId(fields.factory?.fieldId || fields.factory || "factory");
  const dateFilterMode = String(options.dateFilterMode || "after").trim().toLowerCase() === "range"
    ? "range"
    : "after";
  const reportDateFrom = normalizeFilterDate(options.reportDateFrom);
  const reportDateTo = normalizeFilterDate(options.reportDateTo);
  const inspectors = normalizeFilterTextList(options.inspectors);
  const factories = normalizeFilterTextList(options.factories);
  const dimensions = [];

  if (reportDateFrom) {
    const dateConditions = [`${reportDateField}>${reportDateFrom.replaceAll("-", "/")}`];
    if (dateFilterMode === "range" && reportDateTo) {
      dateConditions.push(`${reportDateField}<${reportDateTo.replaceAll("-", "/")}`);
    }
    dimensions.push(dateConditions.join(";,;"));
  }
  if (inspectors.length) {
    dimensions.push(inspectors.map((value) => `${inspectorField}~${value}`).join(";||;"));
  }
  if (factories.length) {
    dimensions.push(factories.map((value) => `${factoryField}~${value}`).join(";||;"));
  }
  return dimensions.join(";,;");
}

export function buildTradeBeyondInspectionReportFilterUrl(options = {}) {
  const url = new URL(buildTradeBeyondInspectionReportListUrl(options));
  const cbxql = buildTradeBeyondInspectionReportFilterQuery(options);
  if (cbxql) url.searchParams.set("cbxql", cbxql);
  return url.toString();
}

export function resolveTradeBeyondInspectionReportFilterFields(viewPayload) {
  const columns = findTradeBeyondViewColumns(viewPayload);
  return {
    reportDate: resolveTradeBeyondFilterField(columns, {
      fallbackFieldId: "reportDate",
      labels: ["Report Date"],
      semanticTokens: ["reportdate"],
    }),
    inspectors: resolveTradeBeyondFilterField(columns, {
      fallbackFieldId: "inspectors",
      labels: ["Inspector(s)", "Inspectors"],
      semanticTokens: ["inspectors", "inspectorsvalue"],
    }),
    factory: resolveTradeBeyondFilterField(columns, {
      fallbackFieldId: "factory",
      labels: ["Factory Name", "Factory"],
      semanticTokens: ["factoryname", "factoryref"],
    }),
  };
}

export async function fetchTradeBeyondInspectionReportFilterOptions(options = {}) {
  const baseUrl = normalizeTradeBeyondOrigin(options.baseUrl);
  const requestOptions = {
    config: options.config,
    fetchImpl: options.fetchImpl || globalThis.fetch,
    headers: options.authorization?.headers || options.headers,
    log: options.log,
  };
  // The inspector control is editable, so it only needs a useful live candidate
  // list. Read one recent page per Working For factory instead of scanning every
  // historical page. A single current-context page is incomplete because each
  // factory can expose a different inspector roster.
  const [currentUser, viewPayload] = await Promise.all([
    fetchTradeBeyondJson(new URL(CURRENT_USER_API_PATH, baseUrl).toString(), requestOptions),
    fetchTradeBeyondJson(new URL(INSPECTION_REPORT_VIEW_API_PATH, baseUrl).toString(), requestOptions),
  ]);
  const fields = resolveTradeBeyondInspectionReportFilterFields(viewPayload);
  const factories = await fetchTradeBeyondWorkingForFactories(currentUser, {
    baseUrl,
    ...requestOptions,
  });
  let authorization = options.authorization || {
    headers: requestOptions.headers,
  };
  const records = [];
  const factoryCandidates = factories.length ? factories : [null];
  for (const factory of factoryCandidates) {
    if (factory) {
      authorization = await switchTradeBeyondWorkingFactoryAuthorization({
        authorization,
        baseUrl,
        config: options.config,
        factory,
        fetchImpl: requestOptions.fetchImpl,
        log: options.log,
      });
    }
    const reportPayload = await fetchTradeBeyondJson(buildTradeBeyondInspectionReportListUrl({
      baseUrl,
      page: 1,
      pageSize: 100,
    }), {
      ...requestOptions,
      headers: authorization?.headers || requestOptions.headers,
    });
    records.push(...extractTradeBeyondInspectionReportRecords(reportPayload));
  }
  if (factories.length) {
    await options.onAuthorizationRotated?.(authorization);
  }
  const inspectors = Array.from(new Set(records.flatMap((record) => record.inspectors || [])))
    .sort((left, right) => left.localeCompare(right, "en", { sensitivity: "base" }));
  options.log?.("Resolved TradeBeyond filter options across Working For factories.", {
    factoryCount: factories.length,
    inspectorCount: inspectors.length,
  });
  return {
    fields,
    factories,
    inspectors,
    fetchedAt: new Date().toISOString(),
  };
}

export async function switchTradeBeyondWorkingFactoryAuthorization(options = {}) {
  const baseUrl = normalizeTradeBeyondOrigin(options.baseUrl);
  const factory = options.factory && typeof options.factory === "object"
    ? options.factory
    : { domainId: options.factory };
  const workingForUserId = resolveTradeBeyondWorkingForUserId(factory);
  const domainId = resolveTradeBeyondFactoryDomainId(factory);
  // A TradeBeyond login can expose several Working For factories that all
  // share the same user id. The vendor domain is the actual factory context.
  const factoryContextId = domainId || workingForUserId;
  const factoryName = String(factory.name || factory.code || factoryContextId || "").trim();

  const sourceHeaders = {
    ...(options.authorization?.headers || options.headers || {}),
  };
  const sourceAuthorization = readAuthorizationHeader(sourceHeaders);
  if (!/^Bearer\s+\S+/i.test(sourceAuthorization)) {
    const error = new Error("TradeBeyond 请求令牌缺失，无法切换 Working For 工厂。");
    error.code = "TRADEBEYOND_REQUEST_AUTH_EXPIRED";
    throw error;
  }
  const sourceClaims = readTradeBeyondBearerClaims(sourceAuthorization);
  const sourceWorkingForUserId = resolveTradeBeyondWorkingForUserId(sourceClaims);
  const sourceDomainId = String(
    options.authorization?.factoryDomainId
      || resolveTradeBeyondAuthorizationDomainId(sourceClaims),
  ).trim();
  const sameWorkingForUser = Boolean(
    workingForUserId
    && sourceWorkingForUserId
    && sourceWorkingForUserId.toUpperCase() === workingForUserId.toUpperCase(),
  );
  const sameFactoryDomain = Boolean(
    domainId
    && sourceDomainId
    && sourceDomainId.toUpperCase() === domainId.toUpperCase(),
  );
  if (sameFactoryDomain || (!domainId && sameWorkingForUser)) {
    return {
      ...(options.authorization || {}),
      factoryDomainId: factoryContextId,
      factoryName,
      headers: sourceHeaders,
    };
  }

  if (workingForUserId) {
    const refreshToken = readTradeBeyondAuthorizationRefreshToken(options.authorization);
    if (!refreshToken) {
      const error = new Error(
        `TradeBeyond 工厂 ${factoryName || workingForUserId} 需要刷新授权，请重新执行一次浏览器登录后重试。`,
      );
      error.code = "TRADEBEYOND_REFRESH_TOKEN_MISSING";
      error.statusCode = 401;
      throw error;
    }
    const requestOptions = {
      fetchImpl: options.fetchImpl || globalThis.fetch,
      requestTimeoutMs: requestTimeout(options.config),
    };
    if (domainId) {
      const vendorDisabled = await fetchTradeBeyondJson(new URL(
        `${CHECK_SWITCH_VENDOR_API_PATH}${encodeURIComponent(domainId)}`,
        baseUrl,
      ).toString(), {
        allowPrimitive: true,
        config: options.config,
        fetchImpl: requestOptions.fetchImpl,
        headers: sourceHeaders,
        log: options.log,
      });
      if (vendorDisabled === true) {
        const error = new Error(`TradeBeyond 工厂 ${factoryName || domainId} 已停用，无法切换。`);
        error.code = "TRADEBEYOND_FACTORY_DISABLED";
        error.statusCode = 409;
        throw error;
      }
      options.log?.("TradeBeyond factory switch validation completed.", {
        domainId,
        factoryName,
      });
      const switchUserResponse = await fetchWithTimeout(new URL(
        `${SWITCH_USER_API_PATH}${encodeURIComponent(domainId)}`,
        baseUrl,
      ).toString(), {
        ...requestOptions,
        body: "{}",
        headers: {
          Accept: "application/json, text/plain, */*",
          ...sourceHeaders,
          "Content-Type": "application/json",
        },
        method: "POST",
      });
      assertTradeBeyondResponseOk(switchUserResponse, `切换工厂域 ${factoryName || domainId}`);
      await switchUserResponse.text().catch(() => "");
      options.log?.("TradeBeyond factory domain switch completed.", {
        domainId,
        factoryName,
      });
    }
    const tokenForm = new URLSearchParams();
    tokenForm.set("refresh_token", refreshToken);
    tokenForm.set("grant_type", "refresh_token");
    tokenForm.set("workingForUserId", workingForUserId);
    const tokenResponse = await fetchWithTimeout(new URL(OAUTH_TOKEN_API_PATH, baseUrl).toString(), {
      ...requestOptions,
      body: tokenForm.toString(),
      headers: {
        Accept: "application/json, text/plain, */*",
        Authorization: OAUTH_CLIENT_AUTHORIZATION,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      method: "POST",
    });
    assertTradeBeyondResponseOk(tokenResponse, `切换 Working For 工厂 ${factoryName || workingForUserId}`);
    const tokenResponseText = await readTradeBeyondResponseText(
      tokenResponse,
      `读取工厂 ${factoryName || workingForUserId} OAuth 授权`,
    );
    const targetToken = parseTradeBeyondBearerToken(
      readTradeBeyondResponseHeader(tokenResponse, "authorization"),
      readTradeBeyondResponseHeader(tokenResponse, "x-access-token"),
      tokenResponseText,
    );
    if (!targetToken) {
      const diagnostics = describeTradeBeyondSwitchResponse(tokenResponse, tokenResponseText);
      options.log?.("TradeBeyond Working For OAuth response did not expose an access token.", {
        factoryName,
        workingForUserId,
        ...diagnostics,
      });
      const error = new Error(`TradeBeyond 切换工厂 ${factoryName || workingForUserId} 后未返回有效 Bearer 令牌。`);
      error.code = "TRADEBEYOND_FACTORY_SWITCH_TOKEN_MISSING";
      error.diagnostics = diagnostics;
      throw error;
    }
    options.log?.("TradeBeyond Working For OAuth refresh completed.", {
      domainId,
      factoryName,
      workingForUserIdPresent: Boolean(workingForUserId),
    });
    const targetClaims = readTradeBeyondBearerClaims(`Bearer ${targetToken}`);
    const targetWorkingForUserId = resolveTradeBeyondWorkingForUserId(targetClaims);
    if (
      targetWorkingForUserId
      && targetWorkingForUserId.toUpperCase() !== workingForUserId.toUpperCase()
    ) {
      const error = new Error(`TradeBeyond 切换工厂 ${factoryName || workingForUserId} 后返回了不匹配的 Working For 授权。`);
      error.code = "TRADEBEYOND_FACTORY_SWITCH_CONTEXT_MISMATCH";
      throw error;
    }
    // The refreshed JWT keeps the login account's owning domain. The selected
    // vendor domain is maintained by the preceding switchUser(domainId)
    // server-side context, so comparing the JWT domain with the selected
    // factory would reject valid switches.

    const targetAuthorization = `Bearer ${targetToken}`;
    const targetHeaders = {
      ...sourceHeaders,
      Authorization: targetAuthorization,
    };
    delete targetHeaders.authorization;
    const createResponse = await fetchWithTimeout(
      new URL(`${AUTH_LOGIN_API_PATH}?action=CREATE`, baseUrl).toString(),
      {
        ...requestOptions,
        body: targetToken,
        headers: {
          Accept: "application/json, text/plain, */*",
          ...targetHeaders,
          "Content-Type": "text/plain",
        },
        method: "POST",
      },
    );
    assertTradeBeyondResponseOk(createResponse, `建立工厂 ${factoryName || workingForUserId} 请求会话`);
    await createResponse.text().catch(() => "");
    options.log?.("TradeBeyond factory request session completed.", {
      domainId,
      factoryName,
    });

    const switchedAuthorization = {
      ...(options.authorization || {}),
      authMethod: `${options.authorization?.authMethod || "request"}+working-for-request`,
      expiresAt: new Date(resolveTradeBeyondJwtExpiryMilliseconds(targetToken)).toISOString(),
      factoryDomainId: factoryContextId,
      factoryName,
      headers: targetHeaders,
    };
    return attachTradeBeyondAuthorizationRefreshToken(
      switchedAuthorization,
      parseTradeBeyondRefreshToken(tokenResponseText),
    );
  }

  if (!domainId) {
    const error = new Error(`TradeBeyond 未返回工厂 ${factoryName || "未知"} 的 Working For 用户 ID，请刷新工厂列表后重试。`);
    error.code = "TRADEBEYOND_FACTORY_CONTEXT_ID_MISSING";
    error.statusCode = 409;
    throw error;
  }

  if (String(sourceDomainId || "").trim().toUpperCase() === domainId.toUpperCase()) {
    return {
      ...(options.authorization || {}),
      factoryDomainId: domainId,
      factoryName,
      headers: sourceHeaders,
    };
  }

  const requestOptions = {
    fetchImpl: options.fetchImpl || globalThis.fetch,
    requestTimeoutMs: requestTimeout(options.config),
  };
  const switchUrl = new URL(
    `${CHECK_SWITCH_VENDOR_API_PATH}${encodeURIComponent(domainId)}`,
    baseUrl,
  ).toString();
  const switchResponse = await fetchWithTimeout(switchUrl, {
    ...requestOptions,
    headers: {
      Accept: "application/json, text/plain, */*",
      ...sourceHeaders,
    },
  });
  assertTradeBeyondResponseOk(switchResponse, `切换 Working For 工厂 ${factoryName || domainId}`);
  const switchResponseText = await switchResponse.text();
  const targetToken = parseTradeBeyondBearerToken(
    readTradeBeyondResponseHeader(switchResponse, "authorization"),
    readTradeBeyondResponseHeader(switchResponse, "x-access-token"),
    readTradeBeyondResponseHeader(switchResponse, "x-auth-token"),
    readTradeBeyondResponseHeader(switchResponse, "access-token"),
    switchResponseText,
  );
  if (!targetToken) {
    const diagnostics = describeTradeBeyondSwitchResponse(switchResponse, switchResponseText);
    options.log?.("TradeBeyond Working For switch response did not expose a supported Bearer token.", {
      factoryDomainId: domainId,
      factoryName,
      ...diagnostics,
    });
    const error = new Error(`TradeBeyond 切换工厂 ${factoryName || domainId} 后未返回有效 Bearer 令牌。`);
    error.code = "TRADEBEYOND_FACTORY_SWITCH_TOKEN_MISSING";
    error.diagnostics = diagnostics;
    throw error;
  }

  const targetAuthorization = `Bearer ${targetToken}`;
  const targetHeaders = {
    ...sourceHeaders,
    Authorization: targetAuthorization,
  };
  delete targetHeaders.authorization;
  const createUrl = new URL(`${AUTH_LOGIN_API_PATH}?action=CREATE`, baseUrl).toString();
  const createResponse = await fetchWithTimeout(createUrl, {
    ...requestOptions,
    body: targetToken,
    headers: {
      Accept: "application/json, text/plain, */*",
      ...targetHeaders,
      "Content-Type": "text/plain",
    },
    method: "POST",
  });
  assertTradeBeyondResponseOk(createResponse, `建立工厂 ${factoryName || domainId} 请求会话`);
  await createResponse.text().catch(() => "");

  return {
    ...(options.authorization || {}),
    authMethod: `${options.authorization?.authMethod || "request"}+working-for-request`,
    expiresAt: new Date(resolveTradeBeyondJwtExpiryMilliseconds(targetToken)).toISOString(),
    factoryDomainId: domainId,
    factoryName,
    headers: targetHeaders,
  };
}

export function buildTradeBeyondInspectionReportListUrl(options = {}) {
  const origin = normalizeTradeBeyondOrigin(options.baseUrl);
  const url = new URL(INSPECTION_REPORT_LIST_API_PATH, origin);
  url.searchParams.set("isResponsibleByMe", "false");
  url.searchParams.set("showFavoriteState", "true");
  url.searchParams.set("page", String(options.page || 1));
  url.searchParams.set("pageSize", String(options.pageSize || 50));
  return url.toString();
}

export function buildTradeBeyondInspectionReportDetailUrl(reportNo, version, options = {}) {
  const origin = normalizeTradeBeyondOrigin(options.baseUrl);
  const safeVersion = normalizeInspectionReportVersion(version);
  return new URL(
    `${INSPECTION_REPORT_DETAIL_API_PATH}/${encodeURIComponent(String(reportNo || "").trim())}/${safeVersion}`,
    origin,
  ).toString();
}

export function buildTradeBeyondInspectionReportPreviewUrl(reportNo, version, options = {}) {
  // Keep the renderer testable against a machine-local mock origin. Production
  // entry points validate the TradeBeyond origin before reaching this helper.
  const origin = new URL(String(options.baseUrl || TRADEBEYOND_ORIGIN)).origin;
  const safeReportNo = encodeURIComponent(String(reportNo || "").trim());
  const safeVersion = normalizeInspectionReportVersion(version);
  const previewPath = safeVersion === 0
    ? `${INSPECTION_REPORT_PREVIEW_PATH}/${safeReportNo}`
    : `${INSPECTION_REPORT_PREVIEW_PATH}/${safeReportNo}/${safeVersion}`;
  return new URL(previewPath, origin).toString();
}

export function extractTradeBeyondInspectionReportRecords(payload) {
  const candidates = [];
  const visited = new Set();

  if (Array.isArray(payload?.columns) && Array.isArray(payload?.records)) {
    const columnIds = payload.columns.map((column) => String(
      column?.id || column?.field || column?.name || "",
    ));
    for (const row of payload.records) {
      if (!Array.isArray(row)) continue;
      const record = Object.fromEntries(columnIds.map((id, index) => [id, row[index]]));
      const reportNo = readReportNumber(record);
      if (reportNo) {
        candidates.push(buildInspectionReportRecordCandidate(record, reportNo));
      }
    }
  }

  function visit(value, depth = 0) {
    if (depth > 10 || value == null) return;
    if (typeof value === "string") {
      const hrefMatch = value.match(/\/document\/quality\/inspectReport\/([^/?#]+)\/(\d+)/i);
      if (hrefMatch) {
        candidates.push({
          reportNo: decodeURIComponent(hrefMatch[1]),
          version: Number(hrefMatch[2]) || 0,
        });
      }
      return;
    }
    if (typeof value !== "object" || visited.has(value)) return;
    visited.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const reportNo = readReportNumber(value);
    if (reportNo) {
      candidates.push(buildInspectionReportRecordCandidate(value, reportNo));
    }
    for (const nested of Object.values(value)) visit(nested, depth + 1);
  }

  visit(payload);
  if (!candidates.length) {
    for (const match of safeJsonStringify(payload).matchAll(/\bQCR[A-Z0-9-]+\b/gi)) {
      candidates.push({ reportNo: match[0], version: 0 });
    }
  }

  const recordsByNumber = new Map();
  for (const candidate of candidates) {
    const reportNo = String(candidate.reportNo || "").trim();
    if (!reportNo) continue;
    const key = reportNo.toUpperCase();
    const previous = recordsByNumber.get(key) || {};
    const poNumbers = Array.from(new Set([
      ...(previous.poNumbers || []),
      ...(candidate.poNumbers || []),
    ]));
    const normalized = {
      reportNo,
      version: Math.max(
        0,
        Number(candidate.version) || 0,
        Number(previous.version) || 0,
      ),
    };
    if (poNumbers.length) normalized.poNumbers = poNumbers;
    const reportDate = String(candidate.reportDate || previous.reportDate || "").trim();
    if (reportDate) normalized.reportDate = reportDate;
    const inspectors = Array.from(new Set([
      ...(previous.inspectors || []),
      ...(candidate.inspectors || []),
    ]));
    if (inspectors.length) normalized.inspectors = inspectors;
    const factory = String(candidate.factory || previous.factory || "").trim();
    if (factory) normalized.factory = factory;
    recordsByNumber.set(key, normalized);
  }
  return Array.from(recordsByNumber.values());
}

export async function runInspectionReportAutoDownloadWorkflow(options) {
  const downloadConcurrency = resolveInspectionReportDownloadConcurrency(options);
  const baseUrl = normalizeTradeBeyondOrigin(options.config?.inspectionReportBaseUrl);
  const sessionManager = options.tradeBeyondSessionManager;
  const activeRun = options.activeRun;
  const log = typeof options.log === "function" ? options.log : () => {};
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const inputSourceMode = String(options.workbook?.inputSourceMode || "").trim();
  const reportDateMode = inputSourceMode === "report-date";

  if (typeof sessionManager?.getRequestAuthorization !== "function") {
    throw new Error("TradeBeyond 静默浏览器会话管理器未注入。");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("当前执行器缺少 fetch，无法查询 TradeBeyond 验货报告。");
  }

  await mkdir(options.downloadDirectory, { recursive: true });
  setRunProgress(activeRun, {
    phase: "静默浏览器登录",
    message: "正在通过本机隐藏 Chromium 获取 TradeBeyond 官方登录会话。",
    downloadConcurrency,
    totalCount: 0,
    totalGroupCount: 0,
    totalPoCount: 0,
    pendingGroupCount: 0,
    skippedGroupCount: 0,
  });

  let authorization;
  let authMethod = "headless-chrome-login";

  try {
    authorization = await sessionManager.getRequestAuthorization({
      credentials: options.credentials,
      // Reuse the Bearer token captured by the explicit login. Forcing a new
      // hidden navigation here can reach the app shell without emitting an
      // authenticated request, making a just-created session fail immediately.
      forceBrowserRefresh: false,
      onInteractiveLogin: () => {
        setRunProgress(activeRun, {
          phase: "浏览器登录",
          message: "TradeBeyond 需要验证码或 MFA，请在已打开的浏览器中完成登录；成功后窗口会自动关闭。",
          downloadConcurrency,
          totalCount: 0,
          totalGroupCount: 0,
          totalPoCount: 0,
          pendingGroupCount: 0,
          skippedGroupCount: 0,
        });
      },
    });
    authMethod = authorization.authMethod || "headless-chrome-login";

    let dateDiscovery = null;
    if (reportDateMode) {
      setRunProgress(activeRun, {
        phase: "纯请求日期查询",
        message: `正在通过 HTTP 请求读取 Report Date > ${options.workbook.reportDateFrom} 的验货报告。`,
        authMethod,
        browserFallbackUsed: false,
        browserVisible: false,
        downloadConcurrency,
      });
      const discoverByDate = () => discoverInspectionReportsAfterReportDate({
        authorization,
        baseUrl,
        config: options.config,
        downloadConcurrency,
        fetchImpl,
        reportDateFrom: options.workbook.reportDateFrom,
        reportDateTo: options.workbook.reportDateTo,
        dateFilterMode: options.workbook.dateFilterMode,
        inspectors: options.workbook.inspectors,
        factories: options.workbook.factories,
        filterFields: options.workbook.filterFields,
        log,
        onAuthorizationRotated: async (rotatedAuthorization) => {
          authorization = rotatedAuthorization;
          await sessionManager.updateRequestAuthorization?.(rotatedAuthorization);
        },
      });
      try {
        dateDiscovery = await discoverByDate();
      } catch (error) {
        const canRepairRotatedAuthorization = error?.code === "TRADEBEYOND_REQUEST_AUTH_EXPIRED"
          && options.credentials?.username
          && options.credentials?.password;
        if (!canRepairRotatedAuthorization) throw error;
        log("TradeBeyond factory refresh token was rotated; rebuilding the shared session once.", {
          runId: activeRun?.runId || "",
        });
        authorization = await sessionManager.getRequestAuthorization({
          credentials: options.credentials,
          forceBrowserRefresh: true,
          forceCredentialLogin: true,
        });
        authMethod = authorization.authMethod || authMethod;
        dateDiscovery = await discoverByDate();
      }
      options.workbook = {
        ...options.workbook,
        groups: dateDiscovery.groups,
        poNumbers: dateDiscovery.poNumbers,
      };
    }

    const prepared = await prepareInspectionReportAutoDownloadRun(options);
    const allGroups = prepared.allGroups;
    const runnableGroups = prepared.groups;

    setRunProgress(activeRun, {
      phase: "纯请求查询",
      message: reportDateMode
        ? `Report Date 请求查询完成，共发现 ${allGroups.length} 个 PO/报告分组；正在以 ${downloadConcurrency} 路 HTTP 请求读取详情。`
        : `认证完成，正在以 ${downloadConcurrency} 路 HTTP 请求查询验货报告。`,
      authMethod,
      browserFallbackUsed: false,
      downloadConcurrency,
      totalCount: allGroups.length,
      totalGroupCount: allGroups.length,
      totalPoCount: prepared.totalPoNumbers.length,
      pendingGroupCount: runnableGroups.length,
      skippedGroupCount: prepared.skippedGroupResults.length,
    });

    const startedAt = new Date().toISOString();
    const liveResults = [];
    const workerCount = Math.max(1, Math.min(downloadConcurrency, runnableGroups.length || 1));
    let nextIndex = 0;
    let completedCount = prepared.skippedGroupResults.length;
    let preparedCount = prepared.skippedGroupResults.filter((item) => item.ok).length;
    let failedCount = prepared.skippedGroupResults.filter((item) => !item.ok).length;
    const currentPoNumbers = new Set();
    const checkpointFailures = [];
    const finalizedGroupNumbers = new Set();
    const checkpointedGroupNumbers = new Set();

    const persistGroupCheckpoint = async (groupResult) => {
      const groupNumber = String(groupResult?.no || "").trim();
      const retryPending = Boolean(groupResult?.retryPending);
      if (!groupNumber || (!retryPending && finalizedGroupNumbers.has(groupNumber))) return;
      checkpointedGroupNumbers.add(groupNumber);
      if (!retryPending) finalizedGroupNumbers.add(groupNumber);
      const checkpointedGroupResults = liveResults.filter((item) => (
        checkpointedGroupNumbers.has(String(item?.no || "").trim())
      ));
      const checkpointResult = await persistInspectionReportAutoDownloadCheckpoint(options, {
        allGroups,
        groupResult,
        groupResults: [
          ...prepared.skippedGroupResults,
          ...checkpointedGroupResults,
        ],
        status: "running",
        message: groupResult.ok
          ? `PO ${groupResult.poNumber} 验货报告 PDF 已保存。`
          : retryPending
            ? `PO ${groupResult.poNumber} 失败报告已进入待重试队列。`
            : `PO ${groupResult.poNumber} 验货报告未下载成功。`,
      });
      if (!checkpointResult.ok && !checkpointResult.skipped) {
        checkpointFailures.push(checkpointResult.error || "checkpoint persistence failed");
      }
    };

    const runWorker = async () => {
      while (true) {
        const groupIndex = nextIndex;
        nextIndex += 1;
        if (groupIndex >= runnableGroups.length) return;
        const group = runnableGroups[groupIndex];
        const poNumber = String(group?.poNumber || group?.poNumbers?.[0] || group?.no || "").trim();
        currentPoNumbers.add(poNumber);
        setRunProgress(activeRun, {
          phase: "纯请求查询",
          message: `正在通过 HTTP 请求查询 PO ${poNumber} 的报告列表和详情。`,
          currentInspectionReportNumbers: [],
          currentPoNumbers: Array.from(currentPoNumbers),
          activeCount: currentPoNumbers.size,
          attemptedCount: completedCount + currentPoNumbers.size,
          completedCount,
          downloadedCount: prepared.skippedGroupResults.filter((item) => item.ok).length,
          preparedCount,
          failedCount,
        });

        let groupResult;
        try {
          groupResult = await prepareTradeBeyondInspectionReportsForPo({
            authorization,
            baseUrl,
            config: options.config,
            downloadDirectory: options.downloadDirectory,
            fetchImpl,
            group,
            log,
            poNumber,
          });
        } catch (error) {
          groupResult = buildFailedPoResult(group, poNumber, error);
        }

        liveResults.push(groupResult);
        if (!groupResult.ok) {
          await persistGroupCheckpoint(groupResult);
        }
        completedCount += 1;
        if (groupResult.ok) preparedCount += 1;
        else failedCount += 1;
        currentPoNumbers.delete(poNumber);

        setRunProgress(activeRun, {
          phase: "纯请求查询",
          message: groupResult.ok
            ? `PO ${poNumber} 请求查询完成，等待后台生成 ${groupResult.pendingReports?.length || 0} 份 PDF。`
            : `PO ${poNumber} 请求查询失败：${groupResult.error}`,
          browserFallbackUsed: false,
          currentInspectionReportNumbers: groupResult.reportNumbers || [],
          currentPoNumbers: Array.from(currentPoNumbers),
          activeCount: currentPoNumbers.size,
          attemptedCount: completedCount,
          completedCount,
          downloadedCount: prepared.skippedGroupResults.filter((item) => item.ok).length,
          preparedCount,
          failedCount,
        });
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    // Working For switches rotate the refresh token. Re-read the helper's
    // serialized authorization cache immediately before Chromium rendering so
    // every worker starts from the latest valid refresh token rather than the
    // token that entered the request/query phase.
    authorization = await sessionManager.getRequestAuthorization({
      allowInteractiveFallback: false,
      credentials: options.credentials,
      forceBrowserRefresh: false,
    });
    log("Resolved the current TradeBeyond authorization before PDF rendering.", {
      factoryDomainId: String(authorization?.factoryDomainId || ""),
      refreshTokenPresent: Boolean(readTradeBeyondAuthorizationRefreshToken(authorization)),
      runId: activeRun?.runId || "",
    });

    try {
      await renderPreparedInspectionReportGroups({
        ...options,
        activeRun,
        authorization,
        baseUrl,
        groupResults: liveResults,
        log,
        onGroupFinished: persistGroupCheckpoint,
        sessionManager,
        workerCount,
      });
    } catch (error) {
      if (isTradeBeyondWorkflowInterruption(error)) {
        const interruptedError = markTradeBeyondWorkflowInterrupted(
          error,
          "headless-preview-render",
        );
        interruptedError.inspectionReportCheckpoint = {
          allGroups,
          groupResults: [
            ...prepared.skippedGroupResults,
            ...liveResults.filter((item) => (
              checkpointedGroupNumbers.has(String(item?.no || "").trim())
            )),
          ],
        };
        throw interruptedError;
      }
      for (const groupResult of liveResults) {
        if (!groupResult.ok || !groupResult.pendingReports?.length) continue;
        groupResult.ok = false;
        groupResult.error = `后台生成 PDF 失败：${safeErrorMessage(error)}`;
        groupResult.fileResults = [];
        delete groupResult.pendingReports;
      }
    }

    for (const groupResult of liveResults) {
      await persistGroupCheckpoint(groupResult);
    }

    const groupResults = [...prepared.skippedGroupResults, ...liveResults];
    const downloadedFilePaths = collectDownloadedFilePaths(groupResults);
    const downloadedInspectionReportCount = groupResults.filter((item) => item.ok).length;
    const failedInspectionReports = groupResults
      .filter((item) => !item.ok)
      .map(normalizeFailedPoResult);
    const requestRecoveryReasons = Array.from(new Set(
      groupResults.flatMap((item) => (
        Array.isArray(item?.requestRecoveryReasons) ? item.requestRecoveryReasons : []
      )),
    ));
    const failedInspectionReportCount = failedInspectionReports.length;
    const terminalStatus = failedInspectionReportCount === 0
      ? "success"
      : downloadedInspectionReportCount > 0
        ? "partial"
        : "failed";
    const result = {
      ok: terminalStatus === "success",
      status: terminalStatus,
      statusCode: failedInspectionReportCount === 0 ? 200 : 207,
      runId: activeRun?.runId,
      generatedAt: new Date().toISOString(),
      stage: "TradeBeyond 静默登录、HTTP 查询与后台原页 PDF",
      message: terminalStatus === "success"
        ? `验货报告下载完成：${downloadedInspectionReportCount}/${allGroups.length} 个 PO 成功，共生成 ${downloadedFilePaths.length} 份 PDF。`
        : terminalStatus === "partial"
          ? `验货报告部分完成：${downloadedInspectionReportCount}/${allGroups.length} 个 PO 成功，${failedInspectionReportCount} 个 PO 未找到或生成失败。`
          : `验货报告下载失败：${failedInspectionReportCount}/${allGroups.length} 个 PO 未找到或生成失败。`,
      detail: "登录、筛选、VPO 查询和报告详情全部通过 HTTP 请求完成；最后才启动隐藏 Chromium，使用同一 Bearer 授权打开 TradeBeyond 原始 Preview Report 页面并生成 PDF。",
      inputFileName: options.inputFileName,
      inputMode: "inspection-report-auto-download",
      inputSourceMode,
      reportDateFrom: reportDateMode ? options.workbook.reportDateFrom : "",
      reportDateTo: reportDateMode ? options.workbook.reportDateTo : "",
      dateFilterMode: reportDateMode ? options.workbook.dateFilterMode : "after",
      inspectors: reportDateMode ? options.workbook.inspectors : [],
      factories: reportDateMode ? options.workbook.factories : [],
      automationImplemented: true,
      authMethod,
      browserFallbackUsed: false,
      browserUsedFor: "headless-login-and-preview-render",
      browserVisible: false,
      headlessBrowserUsed: true,
      downloadConcurrency: workerCount,
      downloadDirectory: options.downloadDirectory,
      selectedDownloadDirectory: options.selectedDownloadDirectory || options.downloadDirectory,
      downloadFolderName: options.downloadFolderName || path.basename(options.downloadDirectory),
      downloadImplemented: true,
      headlessBrowserLogin: true,
      requestFirst: true,
      requestOnly: false,
      requestMethod: "GET",
      requestPath: INSPECTION_REPORT_LIST_API_PATH,
      requestDetailPath: INSPECTION_REPORT_DETAIL_API_PATH,
      requestFilterField: VPO_FILTER_FIELD,
      reportDateRequestUrl: dateDiscovery?.redactedQueryUrl || "",
      reportDateDiscoveryCount: dateDiscovery?.records.length || 0,
      requestRecoveryReasons,
      totalGroupCount: allGroups.length,
      totalPoCount: allGroups.length,
      totalInspectionReportCount: allGroups.length,
      downloadedInspectionReportCount,
      downloadedPoCount: downloadedInspectionReportCount,
      completedPoCount: downloadedInspectionReportCount,
      failedInspectionReportCount,
      failedPoCount: failedInspectionReportCount,
      failedInspectionReports,
      failedNoBatches: failedInspectionReports,
      downloadedFileCount: downloadedFilePaths.length,
      downloadedFilePaths,
      firstDownloadedFilePath: downloadedFilePaths[0] || "",
      groupResults,
      poNumbers: prepared.totalPoNumbers,
      checkpoint: options.checkpoint || null,
      resumeMode: prepared.resumePlan.mode || options.resumeMode || "new",
      skippedInspectionReportCount: prepared.skippedGroupResults.length,
      checkpointWarnings: Array.from(new Set(checkpointFailures)),
      startedAt,
      progress: activeRun?.progress || null,
    };

    const resultWorkbookSequence = resolveInspectionReportResultWorkbookSequence(
      options.downloadFolderName || path.basename(options.downloadDirectory),
    );
    const requestedResultExcelFileName = resultWorkbookFileName(
      result.generatedAt,
      resultWorkbookSequence,
    );
    const resultExcelPath = await resolveUnusedFilePath(
      options.downloadDirectory,
      requestedResultExcelFileName,
    );
    const resultExcelFileName = path.basename(resultExcelPath);
    result.resultExcelFileName = resultExcelFileName;
    result.resultExcelPath = resultExcelPath;
    result.message = `${result.message} 结果 Excel 已保存。`;
    await writeInspectionReportResultWorkbook(resultExcelPath, result, options.exceljs);

    setRunProgress(activeRun, {
      phase: terminalStatus,
      message: result.message,
      activeCount: 0,
      attemptedCount: allGroups.length,
      completedCount: allGroups.length,
      downloadedCount: downloadedInspectionReportCount,
      failedCount: failedInspectionReportCount,
      browserFallbackUsed: false,
      currentInspectionReportNumbers: [],
      currentPoNumbers: [],
      downloadedFilePaths,
      resultExcelPath,
      percent: 100,
    });

    const finalCheckpoint = await persistInspectionReportAutoDownloadCheckpoint(options, {
      allGroups,
      groupResults,
      result,
      status: terminalStatus,
      message: result.message,
    });
    result.checkpointPersistence = finalCheckpoint;
    result.checkpointPersisted = finalCheckpoint.ok;
    if (!finalCheckpoint.ok && !finalCheckpoint.skipped) {
      result.ok = false;
      result.statusCode = 207;
      result.checkpointPersistenceError = finalCheckpoint.error || "checkpoint persistence failed";
      result.message = `${result.message} 本机 PDF 已保留，但 MinIO/断点归档未全部写入，请从批次记录重试。`;
    }
    result.progress = activeRun?.progress || result.progress;
    return result;
  } finally {
    log("TradeBeyond request phase finished; hidden Chromium is limited to PDF rendering.", {
      runId: activeRun?.runId,
    });
  }
}

export async function prepareTradeBeyondInspectionReportsForPo(options) {
  const authorization = options.authorization;
  const resumeGroupResult = (
    options.group?.resumeGroupResult
    && typeof options.group.resumeGroupResult === "object"
  ) ? options.group.resumeGroupResult : null;
  const resumedFileResults = Array.isArray(resumeGroupResult?.fileResults)
    ? resumeGroupResult.fileResults.filter((item) => item?.reportNo && item?.filePath)
    : [];
  const resumedReportNumbers = new Set(
    resumedFileResults.map((item) => String(item.reportNo || "").trim()).filter(Boolean),
  );
  let records;
  let discoverySource = "tradebeyond-list-api";
  const preloadedRecords = Array.isArray(options.group?.preloadedRecords)
    ? options.group.preloadedRecords
    : [];
  if (preloadedRecords.length) {
    records = preloadedRecords;
    discoverySource = "report-date-filter-list-api";
  } else {
    records = await queryAllTradeBeyondInspectionReports({
      ...options,
      headers: authorization.headers,
    });
  }

  if (!records.length) {
    const error = new Error(`PO ${options.poNumber} 在 Inspection Reports 的 VPOs 列未找到报告。`);
    error.code = "TRADEBEYOND_REPORT_NOT_FOUND";
    error.noResults = true;
    throw error;
  }

  const pendingReports = [];
  const requestRecoveryReasons = Array.isArray(resumeGroupResult?.requestRecoveryReasons)
    ? [...resumeGroupResult.requestRecoveryReasons]
    : [];
  for (const record of records) {
    if (resumedReportNumbers.has(String(record.reportNo || "").trim())) continue;
    const recordAuthorization = record[INSPECTION_REPORT_FACTORY_AUTHORIZATION] || authorization;
    let detailPreflightRecovered = false;
    try {
      await fetchInspectionReportDetail({
        ...options,
        headers: recordAuthorization.headers,
        record,
      });
    } catch (error) {
      if (!isRecoverableInspectionReportDetailError(error)) throw error;
      detailPreflightRecovered = true;
      const recoveryReason = `Inspection Report ${record.reportNo} 详情接口返回 HTTP 404，已继续使用 Preview Report 原始页面生成 PDF。`;
      requestRecoveryReasons.push(recoveryReason);
      options.log?.("Inspection report detail preflight returned 404; continuing with Preview Report.", {
        poNumber: options.poNumber,
        reportNo: record.reportNo,
      });
    }
    const reportVersion = normalizeInspectionReportVersion(record.version);
    const pendingReport = {
      detailUrl: buildTradeBeyondInspectionReportDetailUrl(
        record.reportNo,
        reportVersion,
        { baseUrl: options.baseUrl },
      ),
      detailPreflightRecovered,
      factoryDomainId: String(record.factoryDomainId || "").trim(),
      factoryWorkingForUserId: String(record.factoryWorkingForUserId || "").trim(),
      factoryName: String(record.factoryName || record.factory || "").trim(),
      inspectors: Array.isArray(record.inspectors) ? record.inspectors : [],
      reportDate: String(record.reportDate || "").trim(),
      reportNo: record.reportNo,
      version: reportVersion,
    };
    Object.defineProperty(pendingReport, INSPECTION_REPORT_FACTORY_AUTHORIZATION, {
      configurable: true,
      enumerable: false,
      value: recordAuthorization,
      writable: true,
    });
    pendingReports.push(pendingReport);
  }

  return {
    no: options.group?.no || options.poNumber,
    poNumber: options.poNumber,
    poNumbers: Array.isArray(options.group?.poNumbers) && options.group.poNumbers.length
      ? options.group.poNumbers
      : [options.poNumber],
    successfulPoNumber: options.poNumber,
    ok: true,
    discoverySource,
    queryMethod: "GET",
    queryUrl: preloadedRecords.length
      ? ""
      : redactTradeBeyondQueryUrl(
        buildTradeBeyondInspectionReportQueryUrl(options.poNumber, { baseUrl: options.baseUrl }),
      ),
    reportNumbers: records.map((record) => record.reportNo),
    pendingReports,
    requestRecoveryReasons,
    fileResults: resumedFileResults,
    fileName: resumedFileResults[0]?.fileName || "",
    filePath: resumedFileResults[0]?.filePath || "",
    downloadSource: resumedFileResults[0]?.downloadSource || "",
    attempts: [
      ...(Array.isArray(resumeGroupResult?.attempts) ? resumeGroupResult.attempts : []),
      {
        ok: true,
        poNumber: options.poNumber,
        reportCount: records.length,
        reportNumbers: records.map((record) => record.reportNo),
        resumedReportCount: resumedFileResults.length,
        detailRecoveryCount: requestRecoveryReasons.length,
        step: "request-list-and-detail",
      },
    ],
  };
}

export function isRecoverableInspectionReportDetailError(error) {
  const statusCode = Number(error?.statusCode ?? error?.status);
  if (statusCode === 404) return true;
  if (error?.code !== "TRADEBEYOND_REQUEST_HTTP_ERROR") return false;
  return /\bHTTP\s*404\b/i.test(String(error?.message || ""));
}

export async function renderPreparedInspectionReportGroups(options) {
  if (typeof options.createBrowserSession !== "function") {
    throw new Error("缺少隐藏 Chromium 会话工厂，无法按原始 Preview Report 页面生成 PDF。");
  }
  const sessionReportLimit = resolvePositiveIntegerConfig(
    options.config?.inspectionReportBrowserSessionReportLimit,
    DEFAULT_BROWSER_SESSION_REPORT_LIMIT,
  );
  const maxBrowserRestarts = resolvePositiveIntegerConfig(
    options.config?.inspectionReportBrowserRestartAttempts,
    DEFAULT_BROWSER_RESTART_ATTEMPTS,
  );
  const browserRestartDelayMs = Math.max(
    0,
    Number(
      options.config?.inspectionReportBrowserRestartDelayMs
        ?? DEFAULT_BROWSER_RESTART_DELAY_MS,
    ) || 0,
  );
  let browserRestartCount = 0;
  let consecutiveBrowserRestartCount = 0;
  let browserSessionCount = 0;
  let sessionRefreshCount = 0;
  const reservedFilePaths = new Set(
    collectDownloadedFilePaths(options.groupResults).map(normalizeReservedFilePath),
  );

  while (true) {
    throwIfInspectionReportRunCancelled(options.activeRun, "headless-preview-render");
    const reconciliation = await reconcileInspectionReportPdfFiles(options.groupResults);
    if (reconciliation.missingCount > 0) {
      setRunProgress(options.activeRun, {
        phase: "校验已保存 PDF",
        message: `检测到 ${reconciliation.missingCount} 份已记录 PDF 未完整落盘，已自动重新加入下载队列。`,
        downloadedFilePaths: collectDownloadedFilePaths(options.groupResults),
        missingPdfCount: reconciliation.missingCount,
      });
      options.log?.("Requeued inspection reports whose saved PDF disappeared or was invalid.", {
        affectedGroupCount: reconciliation.affectedGroups.length,
        missingCount: reconciliation.missingCount,
      });
      for (const groupResult of reconciliation.affectedGroups) {
        await options.onGroupFinished?.(groupResult);
      }
    }
    const pendingGroups = options.groupResults.filter(
      (groupResult) => groupResult.pendingReports?.length && !groupResult.renderExhausted,
    );
    if (!pendingGroups.length) return;
    const sessionGroups = takeInspectionReportRenderSessionBatch(
      pendingGroups,
      sessionReportLimit,
    );
    if (
      shouldRefreshInspectionReportAuthorization(options.authorization, {
        refreshSkewMs: options.config?.inspectionReportAuthorizationRefreshSkewMs,
      })
      && typeof options.sessionManager?.getRequestAuthorization === "function"
    ) {
      sessionRefreshCount += 1;
      setRunProgress(options.activeRun, {
        phase: "刷新 TradeBeyond 会话",
        message: "官网短期授权即将到期，正在下一批 PDF 开始前静默刷新。",
        sessionRefreshCount,
      });
      try {
        options.authorization = await options.sessionManager.getRequestAuthorization({
          allowInteractiveFallback: true,
          credentials: options.credentials,
          forceBrowserRefresh: true,
          interactive: false,
        });
        const rotatedAuthorization = await refreshInspectionReportFactoryAuthorizations({
          authorization: options.authorization,
          baseUrl: options.baseUrl,
          config: options.config,
          fetchImpl: options.fetchImpl,
          groupResults: options.groupResults,
          log: options.log,
        });
        if (rotatedAuthorization) {
          options.authorization = rotatedAuthorization;
          await options.sessionManager.updateRequestAuthorization?.(rotatedAuthorization);
        }
        options.log?.("Proactively refreshed TradeBeyond authorization before a PDF session.", {
          pendingGroupCount: pendingGroups.length,
          sessionRefreshCount,
        });
      } catch (refreshError) {
        options.log?.("Proactive TradeBeyond authorization refresh did not complete; reactive recovery remains enabled.", {
          error: safeErrorMessage(refreshError),
          sessionRefreshCount,
        });
      }
    }
    throwIfInspectionReportRunCancelled(options.activeRun, "headless-preview-session-start");
    browserSessionCount += 1;
    const completedFileCountBeforeSession = collectDownloadedFilePaths(options.groupResults).length;

    try {
      await renderPreparedInspectionReportGroupsInOneBrowserSession({
        ...options,
        allGroupResults: options.groupResults,
        browserRestartCount,
        browserSessionCount,
        groupResults: sessionGroups,
        reservedFilePaths,
      });
      consecutiveBrowserRestartCount = 0;
    } catch (error) {
      const sessionExpired = isTradeBeyondSessionExpiredError(error);
      let recoverable = isRecoverableInspectionReportBrowserInterruption(error, {
        activeRun: options.activeRun,
      });
      let sessionRefreshError = null;
      if (sessionExpired && typeof options.sessionManager?.getRequestAuthorization === "function") {
        sessionRefreshCount += 1;
        setRunProgress(options.activeRun, {
          phase: "刷新 TradeBeyond 会话",
          message: `官网短期授权已过期，正在第 ${sessionRefreshCount} 次静默刷新并继续未完成 PDF。`,
          sessionRefreshCount,
        });
        try {
          options.authorization = await options.sessionManager.getRequestAuthorization({
            allowInteractiveFallback: true,
            credentials: options.credentials,
            forceBrowserRefresh: true,
            interactive: false,
            onInteractiveLogin: () => {
              setRunProgress(options.activeRun, {
                phase: "刷新 TradeBeyond 会话",
                message: "静默刷新需要官网验证，登录窗口会自动完成或等待 MFA，成功后继续当前批次。",
                sessionRefreshCount,
              });
            },
          });
          const rotatedAuthorization = await refreshInspectionReportFactoryAuthorizations({
            authorization: options.authorization,
            baseUrl: options.baseUrl,
            config: options.config,
            fetchImpl: options.fetchImpl,
            groupResults: options.groupResults,
            log: options.log,
          });
          if (rotatedAuthorization) {
            options.authorization = rotatedAuthorization;
            await options.sessionManager.updateRequestAuthorization?.(rotatedAuthorization);
          }
          recoverable = true;
          options.log?.("Refreshed the TradeBeyond authorization during a long PDF batch.", {
            browserSessionCount,
            sessionRefreshCount,
          });
        } catch (refreshError) {
          sessionRefreshError = refreshError;
          // Do not terminate a long batch because a token refresh hit a
          // temporary network/authentication error. Back off and retry the
          // same pending queue on the next browser session.
          recoverable = true;
          options.log?.("TradeBeyond authorization refresh did not complete; the batch will retry.", {
            browserSessionCount,
            error: safeErrorMessage(refreshError),
            sessionRefreshCount,
          });
        }
      }
      const completedFileCountAfterSession = collectDownloadedFilePaths(options.groupResults).length;
      const madeFileProgress = completedFileCountAfterSession > completedFileCountBeforeSession;
      error.browserRestartCount = browserRestartCount;
      error.browserSessionCount = browserSessionCount;
      error.recoverableBrowserDisconnect = recoverable;
      if (!recoverable) throw error;

      // A long batch can hit several short network disconnects while still
      // saving PDFs between them. Recoverable disconnects never terminate the
      // whole batch; repeated no-progress restarts only increase the backoff.
      consecutiveBrowserRestartCount = madeFileProgress
        ? 0
        : consecutiveBrowserRestartCount + 1;

      browserRestartCount += 1;
      const restartBackoffLevel = Math.max(
        1,
        consecutiveBrowserRestartCount - maxBrowserRestarts + 1,
      );
      const effectiveBrowserRestartDelayMs = Math.min(
        30_000,
        browserRestartDelayMs * restartBackoffLevel,
      );
      const browserDisconnectDrainDelayMs = error.browserWasDisconnected
        ? Math.max(
          0,
          Number(
            options.config?.inspectionReportBrowserDisconnectDrainDelayMs
              ?? DEFAULT_BROWSER_DISCONNECT_DRAIN_DELAY_MS,
          ) || 0,
        )
        : 0;
      const browserRecoveryDelayMs = Math.max(
        effectiveBrowserRestartDelayMs,
        browserDisconnectDrainDelayMs,
      );
      setRunProgress(options.activeRun, {
        phase: "恢复隐藏浏览器",
        message: `隐藏 Chromium 意外断开，正在第 ${browserRestartCount} 次自动重建会话；任务会保留已完成 PDF 并持续运行。`,
        browserRestartCount,
        browserRestartBackoffMs: browserRecoveryDelayMs,
        browserRestartThresholdExceeded: consecutiveBrowserRestartCount > maxBrowserRestarts,
        consecutiveBrowserRestartCount,
        browserSessionCount,
        madeFileProgress,
        sessionRefreshCount,
        sessionRefreshError: sessionRefreshError ? safeErrorMessage(sessionRefreshError) : "",
        browserVisible: false,
        headlessBrowserUsed: true,
      });
      options.log?.("Restarting the hidden TradeBeyond browser after a recoverable disconnect.", {
        browserRestartCount,
        browserSessionCount,
        error: safeErrorMessage(error),
        maxBrowserRestarts,
        madeFileProgress,
        pendingGroupCount: pendingGroups.length,
      });
      if (browserRecoveryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, browserRecoveryDelayMs));
      }
    }
  }
}

async function renderPreparedInspectionReportGroupsInOneBrowserSession(options) {
  const renderableGroups = options.groupResults.filter(
    (groupResult) => groupResult.pendingReports?.length && !groupResult.renderExhausted,
  );
  if (!renderableGroups.length) return;
  const authorizationByReportNo = collectInspectionReportAuthorizationByReportNo(
    renderableGroups,
    options.authorization,
  );

  const browserSession = await options.createBrowserSession({
    browserEngines: options.browserEngines,
    buildVisibleBrowserLaunchOptions: options.buildVisibleBrowserLaunchOptions,
    config: {
      ...options.config,
      browser: INSPECTION_REPORT_BROWSER_ENGINE,
    },
    contextOptions: {
      acceptDownloads: true,
      serviceWorkers: "block",
      viewport: { width: 1440, height: 1100 },
    },
    launchOptions: buildInspectionReportChromeLaunchOptions({}, { headless: true }),
    log: options.log,
    persistentProfileDir: options.authorization?.persistentProfileDir,
    purpose: "inspection-report-hidden-preview-pdf",
    runContext: {
      automationId: "inspection-report-auto-download",
      browserMode: "local",
      headless: true,
      moduleId: "inspection-report-auto-download",
      runId: options.activeRun?.runId,
    },
  });
  attachActiveRunBrowserSession(options.activeRun, {
    browser: browserSession.browser,
    browserSession,
    context: browserSession.context,
    page: browserSession.page,
  });

  const workerCount = resolveInspectionReportPdfWorkerCount({
    groupCount: renderableGroups.length,
    workerCount: options.workerCount,
  });
  const renderContextOptions = {
    acceptDownloads: true,
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1100 },
  };
  const renderWorkers = [];
  const authorizationWriteQueue = createTradeBeyondBrowserAuthorizationWriteQueue();
  try {
    await installTradeBeyondBearerRoute(browserSession.context, {
      authorization: options.authorization,
      authorizationByReportNo,
      baseUrl: options.baseUrl,
    });
    const currentRefreshToken = readTradeBeyondAuthorizationRefreshToken(options.authorization);
    if (currentRefreshToken) {
      // Write the newest rotated authorization once on the parent context,
      // then clone that storage state into every worker. This avoids six
      // workers racing to write the same refresh token during startup.
      await synchronizeTradeBeyondBrowserAuthorization(
        browserSession.context,
        options.authorization,
        {
          baseUrl: options.baseUrl,
          log: options.log,
        },
      );
    }
    if (!browserSession.browser || typeof browserSession.browser.newContext !== "function") {
      throw new Error("当前隐藏 Chromium 不支持隔离上下文，无法启动并发 PDF worker。");
    }
    const storageState = await browserSession.context
      .storageState({ indexedDB: true })
      .catch(() => browserSession.context.storageState());
    for (let workerIndex = 0; workerIndex < workerCount; workerIndex += 1) {
      renderWorkers.push(await createInspectionReportRenderWorker({
        authorization: options.authorization,
        authorizationByReportNo,
        baseUrl: options.baseUrl,
        browser: browserSession.browser,
        contextOptions: renderContextOptions,
        storageState,
        workerIndex,
      }));
    }

    setRunProgress(options.activeRun, {
      phase: "后台生成原页 PDF",
      message: `纯请求查询已完成，正在通过 ${workerCount} 路隔离的隐藏 Chromium 并发打印 Preview Report。`,
      activeCount: 0,
      browserVisible: false,
      downloadConcurrency: workerCount,
      headlessBrowserUsed: true,
      preparedCount: renderableGroups.length,
      browserRestartCount: options.browserRestartCount || 0,
      browserSessionCount: options.browserSessionCount || 1,
    });

    const allGroupResults = options.allGroupResults || options.groupResults;
    let renderedCount = allGroupResults.filter(
      (item) => item.ok && !item.pendingReports?.length,
    ).length;
    let failedCount = allGroupResults.filter((item) => !item.ok).length;
    const currentPoNumbers = new Set();
    const currentReportNumbersByWorker = new Map();
    const collectCurrentReportNumbers = () => Array.from(currentReportNumbersByWorker.values())
      .flat()
      .filter(Boolean);

    const runGroup = async (worker, groupResult, queueState = {}) => {
        throwIfInspectionReportRunCancelled(options.activeRun, "headless-preview-group");
        const poNumber = groupResult.poNumber;
        currentPoNumbers.add(poNumber);
        currentReportNumbersByWorker.set(
          worker.workerIndex,
          groupResult.pendingReports?.map((item) => item.reportNo) || [],
        );
        setRunProgress(options.activeRun, {
          phase: "后台生成原页 PDF",
          message: `正在以 ${workerCount} 路并发生成 PDF；当前处理 ${currentPoNumbers.size} 个 PO。`,
          activeCount: currentPoNumbers.size,
          browserVisible: false,
          currentInspectionReportNumbers: collectCurrentReportNumbers(),
          currentPoNumbers: Array.from(currentPoNumbers),
          downloadConcurrency: workerCount,
          headlessBrowserUsed: true,
          renderedCount,
        });

        const startingFileResultCount = Array.isArray(groupResult.fileResults)
          ? groupResult.fileResults.length
          : 0;
        const fileResults = Array.isArray(groupResult.fileResults)
          ? [...groupResult.fileResults]
          : [];
        const pendingReports = [...groupResult.pendingReports];
        const permanentFailedReportResults = Array.isArray(groupResult.permanentFailedReportResults)
          ? [...groupResult.permanentFailedReportResults]
          : [];
        const failedReportResults = [];
        const retryReports = [];
        try {
          for (let reportIndex = 0; reportIndex < pendingReports.length; reportIndex += 1) {
            throwIfInspectionReportRunCancelled(options.activeRun, "headless-preview-report");
            const report = pendingReports[reportIndex];
            const fileName = buildInspectionReportPdfFileName(poNumber, reportIndex);
            const filePath = await resolveUnusedFilePath(
              options.downloadDirectory,
              fileName,
              options.reservedFilePaths,
            );
            try {
              const reportAuthorization = report[INSPECTION_REPORT_FACTORY_AUTHORIZATION]
                || options.authorization;
              await synchronizeTradeBeyondBrowserAuthorization(
                worker.context,
                reportAuthorization,
                {
                  baseUrl: options.baseUrl,
                  log: options.log,
                  refreshAuthorization: options.authorization,
                  refreshWriteQueue: authorizationWriteQueue,
                  worker,
                },
              );
              const renderedVersion = await renderTradeBeyondInspectionReportPdfWithRetry({
                activeRun: options.activeRun,
                authorization: reportAuthorization,
                authorizationByReportNo,
                baseUrl: options.baseUrl,
                browser: browserSession.browser,
                config: options.config,
                contextOptions: renderContextOptions,
                detailPreflightRecovered: report.detailPreflightRecovered,
                filePath,
                log: options.log,
                poNumber,
                prewarmDetailPage: Boolean(report.prewarmDetailPage),
                reportNo: report.reportNo,
                storageState,
                version: normalizeInspectionReportVersion(report.version),
                worker,
              });
              const fileStat = await stat(filePath);
              fileResults.push({
                downloadSource: "tradebeyond-original-preview-headless-pdf",
                fileName: path.basename(filePath),
                filePath,
                factoryName: String(report.factoryName || "").trim(),
                inspectors: Array.isArray(report.inspectors) ? report.inspectors : [],
                reportDate: String(report.reportDate || "").trim(),
                reportNo: report.reportNo,
                size: fileStat.size,
                version: renderedVersion,
              });
              worker.processedReportCount = Number(worker.processedReportCount || 0) + 1;
              const workerRecycleLimit = resolvePositiveIntegerConfig(
                options.config?.inspectionReportWorkerRecycleReportLimit,
                DEFAULT_WORKER_RECYCLE_REPORT_LIMIT,
              );
              if (worker.processedReportCount >= workerRecycleLimit) {
                try {
                  await replaceInspectionReportRenderWorker({
                    activeRun: options.activeRun,
                    authorization: reportAuthorization,
                    authorizationByReportNo,
                    baseUrl: options.baseUrl,
                    browser: browserSession.browser,
                    contextOptions: renderContextOptions,
                    storageState,
                    worker,
                  });
                } catch (recycleError) {
                  recycleError.recoverableBrowserDisconnect = true;
                  throw recycleError;
                }
              }
            } catch (error) {
              if (isTradeBeyondRunTerminated(error, browserSession.browser)) {
                report.prewarmDetailPage = true;
                const completedReportNumbers = new Set(
                  fileResults.map((item) => String(item.reportNo || "").trim()),
                );
                groupResult.fileResults = fileResults;
                groupResult.fileName = fileResults[0]?.fileName || "";
                groupResult.filePath = fileResults[0]?.filePath || "";
                groupResult.downloadSource = fileResults[0]?.downloadSource || "";
                groupResult.ok = false;
                groupResult.error = `隐藏 Chromium 中断，已保存 ${fileResults.length} 份 PDF，剩余报告将在浏览器恢复后继续。`;
                groupResult.pendingReports = pendingReports
                  .slice(reportIndex)
                  .filter((item) => !completedReportNumbers.has(String(item.reportNo || "").trim()));
                groupResult.retryPending = groupResult.pendingReports.length > 0;
                groupResult.retryQueueAttempts = Number(queueState.retryAttempt || 0);
                const interruptedError = markTradeBeyondWorkflowInterrupted(
                  error,
                  "headless-preview-render",
                );
                interruptedError.currentPoNumber = poNumber;
                interruptedError.currentReportNumber = report.reportNo;
                interruptedError.workerIndex = worker.workerIndex;
                interruptedError.recoverableBrowserDisconnect = (
                  !options.activeRun?.cancelRequested
                  && isRecoverableInspectionReportBrowserInterruption(error, {
                    activeRun: options.activeRun,
                    browser: browserSession.browser,
                  })
                );
                // This branch is entered only after the current browser run is
                // considered terminated. Playwright can briefly continue to
                // report isConnected() while close propagation is in flight,
                // so mark it explicitly for the cross-session request drain.
                interruptedError.browserWasDisconnected = true;
                setRunProgress(options.activeRun, {
                  currentPoNumber: poNumber,
                  currentReportNumber: report.reportNo,
                  interruptionReason: safeErrorMessage(error),
                  recoverableBrowserDisconnect: interruptedError.recoverableBrowserDisconnect,
                  workerIndex: worker.workerIndex,
                });
                await options.onGroupFinished?.(groupResult);
                throw interruptedError;
              }
              const permanentPreviewFailure = isInspectionReportPreviewVersionError(error);
              const failedReportResult = {
                error: safeErrorMessage(error),
                permanent: permanentPreviewFailure,
                reportNo: report.reportNo,
                version: normalizeInspectionReportVersion(report.version),
              };
              failedReportResults.push(failedReportResult);
              if (permanentPreviewFailure) {
                permanentFailedReportResults.push(failedReportResult);
              } else {
                retryReports.push(report);
              }
            }
          }

          groupResult.fileResults = fileResults;
          groupResult.fileName = fileResults[0]?.fileName || "";
          groupResult.filePath = fileResults[0]?.filePath || "";
          groupResult.downloadSource = fileResults[0]?.downloadSource || "";
          groupResult.permanentFailedReportResults = permanentFailedReportResults;
          groupResult.failedReportResults = [
            ...permanentFailedReportResults,
            ...failedReportResults.filter((item) => !item.permanent),
          ];
          groupResult.ok = groupResult.failedReportResults.length === 0;
          if (groupResult.ok) {
            groupResult.error = "";
            groupResult.retryPending = false;
            groupResult.renderExhausted = false;
            groupResult.retryQueueAttempts = Number(queueState.retryAttempt || 0);
            delete groupResult.pendingReports;
            delete groupResult.permanentFailedReportResults;
            groupResult.attempts = [
              ...(groupResult.attempts || []),
              {
                ok: true,
                poNumber,
                reportCount: fileResults.length,
                reportNumbers: fileResults.map((item) => item.reportNo),
                step: "headless-original-preview-print",
              },
            ];
            renderedCount += 1;
          } else {
            const failedReportNumbers = groupResult.failedReportResults
              .map((item) => item.reportNo)
              .join("、");
            groupResult.pendingReports = retryReports;
            groupResult.retryPending = retryReports.length > 0;
            groupResult.renderExhausted = retryReports.length === 0;
            groupResult.retryQueueAttempts = Number(queueState.retryAttempt || 0) + 1;
            groupResult.error = groupResult.retryPending
              ? `后台打印部分 Preview Report 失败，已加入待重试队列：${failedReportNumbers}`
              : `以下 Preview Report 已完成页面重试和版本回退，但 TradeBeyond 仍返回加载错误，已跳过并继续其他 PO：${failedReportNumbers}`;
            if (groupResult.renderExhausted) failedCount += 1;
            groupResult.attempts = [
              ...(groupResult.attempts || []),
              {
                error: groupResult.error,
                failedReportResults,
                ok: false,
                poNumber,
                reportCount: fileResults.length,
                reportNumbers: fileResults.map((item) => item.reportNo),
                step: "headless-original-preview-print",
              },
            ];
          }
        } finally {
          currentPoNumbers.delete(poNumber);
          currentReportNumbersByWorker.delete(worker.workerIndex);
        }

        setRunProgress(options.activeRun, {
          phase: "后台生成原页 PDF",
          message: groupResult.ok
            ? `PO ${poNumber} 已在后台生成 ${fileResults.length} 份 PDF。`
            : groupResult.retryPending
              ? `PO ${poNumber} 本轮生成失败，已排到首轮任务之后继续重试：${groupResult.error}`
              : `PO ${poNumber} 的不可打印报告已隔离，正在继续处理其他 PO：${groupResult.error}`,
          activeCount: currentPoNumbers.size,
          browserVisible: false,
          currentInspectionReportNumbers: collectCurrentReportNumbers(),
          currentPoNumbers: Array.from(currentPoNumbers),
          downloadedCount: renderedCount,
          downloadedFilePaths: collectDownloadedFilePaths(allGroupResults),
          downloadConcurrency: workerCount,
          failedCount,
          headlessBrowserUsed: true,
          renderedCount,
          retryQueueCount: groupResult.retryPending ? 1 : 0,
        });
      if (
        groupResult.ok
        || Number(queueState.retryAttempt || 0) === 0
        || fileResults.length > startingFileResultCount
      ) {
        await options.onGroupFinished?.(groupResult);
      }
      return { retry: Boolean(groupResult.retryPending) };
    };

    await runInspectionReportRetryQueue({
      activeRun: options.activeRun,
      items: renderableGroups,
      maxAttempts: resolvePositiveIntegerConfig(
        options.config?.inspectionReportFailedQueueMaxAttempts,
        DEFAULT_FAILED_QUEUE_MAX_ATTEMPTS,
      ),
      processItem: runGroup,
      retryDelayMs: options.config?.inspectionReportFailedQueueRetryDelayMs,
      workers: renderWorkers,
      onItemExhausted: async (groupResult, queueState) => {
        const wasAlreadyExhausted = Boolean(groupResult.renderExhausted);
        groupResult.ok = false;
        groupResult.renderExhausted = true;
        groupResult.retryPending = false;
        groupResult.retryQueueAttempts = queueState.totalAttempts;
        groupResult.error = `隐藏浏览器已重试 ${queueState.totalAttempts} 轮，仍有 ${groupResult.pendingReports?.length || 0} 份报告未生成；可使用“只重试失败”继续。`;
        if (!wasAlreadyExhausted) failedCount += 1;
        await options.onGroupFinished?.(groupResult);
      },
      onRoundFinished: ({ retryCount, round }) => {
        setRunProgress(options.activeRun, {
          phase: "后台生成原页 PDF",
          message: retryCount > 0
            ? `首轮/第 ${round} 轮已完成，${retryCount} 个失败 PO 已进入下一轮待重试队列。`
            : `第 ${round} 轮 PDF 队列已完成，待重试队列为空。`,
          downloadConcurrency: workerCount,
          failedCount,
          retryQueueCount: retryCount,
        });
      },
    });
  } finally {
    await Promise.all(
      renderWorkers.map((worker) => worker.context?.close().catch(() => undefined)),
    );
    await browserSession.close().catch(() => undefined);
  }
}

async function createInspectionReportRenderWorker(options) {
  const context = await options.browser.newContext({
    ...options.contextOptions,
    storageState: options.storageState,
  });
  try {
    const routeAuthorization = await installTradeBeyondBearerRoute(context, {
      authorization: options.authorization,
      authorizationByReportNo: options.authorizationByReportNo,
      baseUrl: options.baseUrl,
    });
    const page = await context.newPage();
    attachSafePreviewRuntimeDiagnostics(page);
    return {
      available: true,
      context,
      page,
      processedReportCount: 0,
      routeAuthorization,
      synchronizedAuthorization: options.authorization,
      synchronizedRefreshToken: readTradeBeyondAuthorizationRefreshToken(options.authorization),
      workerIndex: options.workerIndex,
    };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

async function renderTradeBeyondInspectionReportPdfWithRetry(options) {
  let lastError = null;
  let primaryVersionRejected = false;
  const versionCandidates = buildInspectionReportVersionCandidates(
    options.version,
    options.detailPreflightRecovered,
  );
  for (let versionIndex = 0; versionIndex < versionCandidates.length; versionIndex += 1) {
    const version = versionCandidates[versionIndex];
    const fallbackVersion = versionIndex > 0;
    const versionAttemptLimit = fallbackVersion ? 1 : DEFAULT_PREVIEW_RENDER_ATTEMPTS;
    const renderConfig = fallbackVersion
      ? {
        ...options.config,
        inspectionReportPreviewTimeoutMs: Math.min(
          previewTimeout(options.config),
          DEFAULT_FALLBACK_PREVIEW_TIMEOUT_MS,
        ),
      }
      : options.config;
    for (let attempt = 1; attempt <= versionAttemptLimit; attempt += 1) {
      try {
        throwIfInspectionReportRunCancelled(options.activeRun, "headless-preview-report-attempt");
        // TradeBeyond does not expose the final PDF as a request endpoint.
        // Always reproduce the official last step in hidden Chromium: open
        // the detail page, click Preview Report, then print that rendered page.
        const useVisiblePageClickFallback = true;
        if (useVisiblePageClickFallback) {
          setRunProgress(options.activeRun, {
            message: `报告 ${options.reportNo} 正在后台按原页面点击 Preview Report。`,
          });
        }
        await renderTradeBeyondInspectionReportPdf({
          baseUrl: options.baseUrl,
          config: renderConfig,
          detailPreflightRecovered: options.detailPreflightRecovered,
          filePath: options.filePath,
          page: options.worker.page,
          poNumber: options.poNumber,
          reportNo: options.reportNo,
          useVisiblePageClickFallback,
          version,
          worker: options.worker,
        });
        if (version !== normalizeInspectionReportVersion(options.version)) {
          options.log?.("Recovered TradeBeyond Preview Report with an alternate version.", {
            originalVersion: options.version,
            poNumber: options.poNumber,
            reportNo: options.reportNo,
            resolvedVersion: version,
          });
        }
        return version;
      } catch (error) {
        lastError = error;
        await unlink(options.filePath).catch(() => undefined);
        if (isTradeBeyondRunTerminated(error, options.browser)) throw error;

        const previewVersionRejected = isInspectionReportPreviewVersionError(error);
        if (versionIndex === 0 && previewVersionRejected) primaryVersionRejected = true;
        const hasNextVersion = versionIndex + 1 < versionCandidates.length;
        const hasNextAttempt = attempt < versionAttemptLimit;
        if (previewVersionRejected && hasNextVersion) break;
        if (!hasNextAttempt) {
          if (primaryVersionRejected && versionCandidates.length > 1) {
            error.code = "TRADEBEYOND_PREVIEW_FALLBACK_EXHAUSTED";
          }
          throw error;
        }

        setRunProgress(options.activeRun, {
          lastPreviewError: safeErrorMessage(error).slice(0, 2000),
          message: `PDF worker ${options.worker.workerIndex + 1} 正在重试报告 ${options.reportNo}。`,
        });
        options.log?.("Retrying one isolated TradeBeyond Preview Report worker.", {
          attempt,
          error: safeErrorMessage(error),
          reportNo: options.reportNo,
          version,
          worker: options.worker.workerIndex + 1,
        });
      }
      await replaceInspectionReportRenderWorker(options);
    }
    if (versionIndex + 1 < versionCandidates.length) {
      setRunProgress(options.activeRun, {
        message: `报告 ${options.reportNo} 当前版本不可用，正在自动匹配可打印版本。`,
      });
      await replaceInspectionReportRenderWorker(options);
    }
  }
  throw lastError;
}

async function replaceInspectionReportRenderWorker(options) {
  await options.worker.context.close().catch(() => undefined);
  try {
    const replacement = await createInspectionReportRenderWorker({
      authorization: options.authorization,
      authorizationByReportNo: options.authorizationByReportNo,
      baseUrl: options.baseUrl,
      browser: options.browser,
      contextOptions: options.contextOptions,
      storageState: options.storageState,
      workerIndex: options.worker.workerIndex,
    });
    options.worker.context = replacement.context;
    options.worker.page = replacement.page;
    options.worker.processedReportCount = 0;
    options.worker.routeAuthorization = replacement.routeAuthorization;
    options.worker.synchronizedAuthorization = replacement.synchronizedAuthorization;
    options.worker.synchronizedRefreshToken = replacement.synchronizedRefreshToken;
    options.worker.available = true;
  } catch (replacementError) {
    options.worker.available = false;
    throw replacementError;
  }
}

export function isInspectionReportPreviewVersionError(error) {
  return error?.code === "TRADEBEYOND_PREVIEW_LOAD_ERROR"
    || error?.code === "TRADEBEYOND_PREVIEW_FALLBACK_EXHAUSTED"
    || /Error loading inspection report/i.test(String(error?.message || ""));
}

export function isTradeBeyondRunTerminated(error, browser) {
  // A Preview Report can return its own load-error page even while Chromium,
  // the authenticated session and every other PDF worker remain healthy. That
  // is an item-level failure: let the report retry queue handle it and keep the
  // rest of the batch running. A real browser disconnect still takes priority
  // and is recovered by the outer browser-session loop.
  if (browser?.isConnected?.() === false) return true;
  if (isInspectionReportPreviewVersionError(error)) return false;
  // TradeBeyond occasionally returns an empty Angular shell for one detail or
  // Preview route while Chromium and the other isolated workers remain alive.
  // Treat that as an item/worker retry, otherwise one bad child page tears down
  // all six workers and makes a long batch look like it was interrupted.
  if (error?.code === "TRADEBEYOND_PREVIEW_EMPTY_SHELL") return false;
  if (isRecoverableTradeBeyondBrowserNetworkError(error)) return true;
  if (error?.recoverableBrowserDisconnect) return true;
  if (error?.checkpointStatus === "interrupted") return true;
  const message = error instanceof Error ? error.message : String(error || "");
  return isTradeBeyondSessionExpiredError(error)
    || /browser.*closed|executor.*(?:disconnect|stop)|aborted/i.test(message);
}

function resolvePositiveIntegerConfig(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(1, Math.floor(numeric));
}

export function isTradeBeyondWorkflowInterruption(error, page = null) {
  if (error?.checkpointStatus === "interrupted") return true;
  if (page?.isClosed?.()) return true;
  // An empty SPA shell is isolated to the current page. The caller can open
  // the official preview route directly or recycle only that worker.
  if (error?.code === "TRADEBEYOND_PREVIEW_EMPTY_SHELL") return false;
  if (isRecoverableTradeBeyondBrowserNetworkError(error)) return true;
  const message = error instanceof Error ? error.message : String(error || "");
  return isTradeBeyondSessionExpiredError(error)
    || /page.*closed|browser.*closed|context.*closed|Target page.*closed|Target page, context or browser has been closed|frame.*detached|net::ERR_ABORTED|ECONNRESET|socket hang up|connection.*(?:closed|reset)|executor.*(?:disconnect|stop)|aborted/i
      .test(message);
}

export function isTradeBeyondSessionExpiredError(error) {
  if (error?.code === "TRADEBEYOND_SESSION_EXPIRED") return true;
  const message = error instanceof Error ? error.message : String(error || "");
  // Diagnostics contain `sessionExpiredVisible:false`. Requiring whitespace
  // prevents that JSON key from being mistaken for a real expired session.
  return /\bSession Expired\b/i.test(message)
    || /\bsession(?:\s+has)?\s+expired\b/i.test(message)
    || /["']?sessionExpiredVisible["']?\s*:\s*true/i.test(message)
    || /会话.*(?:过期|失效)/i.test(message);
}

export function isRecoverableTradeBeyondBrowserNetworkError(error) {
  const message = error instanceof Error ? error.message : String(error || "");
  return /ERR_NETWORK_(?:IO_SUSPENDED|CHANGED)|ERR_CONNECTION_(?:CLOSED|RESET)|ERR_INTERNET_DISCONNECTED|ERR_TIMED_OUT|net::ERR_FAILED/i
    .test(message);
}

function markTradeBeyondWorkflowInterrupted(error, stage) {
  const terminalError = error instanceof Error
    ? error
    : new Error(String(error || "TradeBeyond automation was interrupted."));
  terminalError.checkpointStatus = "interrupted";
  terminalError.stage = terminalError.stage || stage;
  return terminalError;
}

export async function installTradeBeyondBearerRoute(context, options) {
  const routeState = {
    authorization: options.authorization,
  };
  if (!/^Bearer\s+\S+/i.test(readAuthorizationHeader(routeState.authorization?.headers))) {
    throw new Error("隐藏 Chromium 缺少官方登录会话生成的 Bearer 授权。");
  }
  const authorizationByReportNo = options.authorizationByReportNo instanceof Map
    ? options.authorizationByReportNo
    : new Map();
  const siteOrigin = new URL(options.baseUrl).origin;
  await context.route(`${siteOrigin}/**`, async (route) => {
    const request = route.request();
    const headers = await request.allHeaders();
    const requestUrl = typeof request.url === "function" ? request.url() : request.url;
    const reportNo = readInspectionReportNumberFromUrl(requestUrl);
    const reportAuthorization = readAuthorizationHeader(
      authorizationByReportNo.get(reportNo)?.headers,
    );
    const fallbackAuthorization = readAuthorizationHeader(routeState.authorization?.headers);
    const requestAuthorization = readAuthorizationHeader(headers);
    const preserveOfficialOauthClientAuthorization = /\/oauth2\/token(?:[?#]|$)/i.test(
      String(requestUrl || ""),
    ) && /^Basic\s+\S+/i.test(requestAuthorization);
    await route.continue({
      headers: {
        ...headers,
        Authorization: preserveOfficialOauthClientAuthorization
          ? requestAuthorization
          : /^Bearer\s+\S+/i.test(reportAuthorization)
            ? reportAuthorization
            : fallbackAuthorization,
      },
    });
  });
  return {
    setDefaultAuthorization(authorization) {
      const header = readAuthorizationHeader(authorization?.headers);
      if (!/^Bearer\s+\S+/i.test(header)) {
        throw new Error("隐藏 Chromium 无法切换到缺少 Bearer 令牌的报告会话。");
      }
      routeState.authorization = authorization;
    },
  };
}

export async function synchronizeTradeBeyondBrowserAuthorization(context, authorization, options = {}) {
  const bearerHeader = readAuthorizationHeader(authorization?.headers);
  const accessToken = bearerHeader.replace(/^Bearer\s+/i, "").trim();
  const refreshAuthorization = options.refreshAuthorization || authorization;
  const refreshToken = readTradeBeyondAuthorizationRefreshToken(refreshAuthorization);
  const synchronizedBearerHeader = readAuthorizationHeader(
    options.worker?.synchronizedAuthorization?.headers,
  );
  const accessAlreadySynchronized = Boolean(
    synchronizedBearerHeader
    && synchronizedBearerHeader === bearerHeader,
  );
  const refreshAlreadySynchronized = refreshToken
    ? Boolean(
      options.worker?.synchronizedRefreshToken
      && options.worker.synchronizedRefreshToken === refreshToken,
    )
    : accessAlreadySynchronized;
  if (!accessToken || (!refreshToken && !accessAlreadySynchronized)) {
    const error = new Error("隐藏 Chromium 缺少当前工厂的完整 access/refresh 会话。");
    error.code = "TRADEBEYOND_BROWSER_AUTH_INCOMPLETE";
    error.statusCode = 401;
    throw error;
  }
  if (accessAlreadySynchronized && refreshAlreadySynchronized) {
    options.worker?.routeAuthorization?.setDefaultAuthorization(authorization);
    return false;
  }
  const requestContext = context?.request;
  if (!requestContext || typeof requestContext.post !== "function") {
    throw new Error("当前隐藏 Chromium 不支持同步 TradeBeyond 浏览器会话。");
  }
  const baseUrl = normalizeTradeBeyondOrigin(options.baseUrl);

  const synchronize = async () => {
    let refreshCreateStatus = 0;
    let refreshVerified = refreshAlreadySynchronized;
    if (!refreshAlreadySynchronized) {
      const refreshExpiresAtMs = resolveTradeBeyondJwtExpiryMilliseconds(refreshToken);
      const refreshCreateResponse = await requestContext.post(
        new URL(
          `${AUTH_REFRESH_API_PATH}?action=CREATE&expireSeconds=${encodeURIComponent(String(refreshExpiresAtMs))}`,
          baseUrl,
        ).toString(),
        {
          data: refreshToken,
          headers: {
            Accept: "application/json, text/plain, */*",
            "Content-Type": "text/plain",
          },
        },
      );
      refreshCreateStatus = refreshCreateResponse.status();
      await refreshCreateResponse.text().catch(() => "");
      if (!refreshCreateResponse.ok()) {
        const error = new Error(`TradeBeyond 浏览器 refresh 会话同步失败（HTTP ${refreshCreateStatus}）。`);
        error.code = "TRADEBEYOND_BROWSER_REFRESH_SYNC_FAILED";
        error.statusCode = refreshCreateStatus;
        throw error;
      }
    }

    let accessCreateStatus = 0;
    if (!accessAlreadySynchronized) {
      const accessCreateResponse = await requestContext.post(
        new URL(`${AUTH_LOGIN_API_PATH}?action=CREATE`, baseUrl).toString(),
        {
          data: accessToken,
          headers: {
            Accept: "application/json, text/plain, */*",
            "Content-Type": "text/plain",
          },
        },
      );
      accessCreateStatus = accessCreateResponse.status();
      await accessCreateResponse.text().catch(() => "");
      if (!accessCreateResponse.ok()) {
        const error = new Error(`TradeBeyond 浏览器 access 会话同步失败（HTTP ${accessCreateStatus}）。`);
        error.code = "TRADEBEYOND_BROWSER_ACCESS_SYNC_FAILED";
        error.statusCode = accessCreateStatus;
        throw error;
      }
    }

    if (!refreshAlreadySynchronized) {
      const verifyResponse = await requestContext.post(
        new URL(`${AUTH_REFRESH_API_PATH}?action=GET&expireSeconds=0`, baseUrl).toString(),
        {
          data: "DUMMY-REFRESH-TOKEN",
          headers: {
            Accept: "application/json, text/plain, */*",
            "Content-Type": "text/plain",
          },
        },
      );
      const verifyText = String(await verifyResponse.text().catch(() => "")).trim();
      if (!verifyResponse.ok() || !verifyText) {
        const status = verifyResponse.status();
        const error = new Error(`TradeBeyond 浏览器 refresh 会话验证失败（HTTP ${status}）。`);
        error.code = "TRADEBEYOND_BROWSER_REFRESH_VERIFY_FAILED";
        error.statusCode = status;
        throw error;
      }
      refreshVerified = true;
    }

    options.worker?.routeAuthorization?.setDefaultAuthorization(authorization);
    if (options.worker) {
      options.worker.synchronizedAuthorization = authorization;
      options.worker.synchronizedRefreshToken = refreshToken;
    }
    options.log?.("Synchronized the selected TradeBeyond factory session into one PDF worker.", {
      accessCreateStatus,
      refreshCreateStatus,
      refreshVerified,
      worker: Number(options.worker?.workerIndex ?? -1) + 1,
    });
    return true;
  };

  if (!refreshAlreadySynchronized && typeof options.refreshWriteQueue?.run === "function") {
    return options.refreshWriteQueue.run(synchronize);
  }
  return synchronize();
}

function resolveTradeBeyondJwtExpiryMilliseconds(token) {
  try {
    const payload = String(token || "").split(".")[1] || "";
    const normalized = payload.replaceAll("-", "+").replaceAll("_", "/");
    const claims = JSON.parse(Buffer.from(normalized, "base64").toString("utf8"));
    const expiresAtMs = Number(claims?.exp) * 1000;
    if (Number.isFinite(expiresAtMs) && expiresAtMs > Date.now()) return expiresAtMs;
  } catch {
    // Synthetic tests and legacy sessions can lack a JWT refresh token.
  }
  return Date.now() + DEFAULT_BROWSER_AUTH_TTL_MS;
}

function collectInspectionReportAuthorizationByReportNo(groupResults, fallbackAuthorization) {
  const authorizations = new Map();
  for (const groupResult of Array.isArray(groupResults) ? groupResults : []) {
    for (const report of Array.isArray(groupResult?.pendingReports) ? groupResult.pendingReports : []) {
      const reportNo = String(report?.reportNo || "").trim().toUpperCase();
      if (!reportNo) continue;
      authorizations.set(
        reportNo,
        report[INSPECTION_REPORT_FACTORY_AUTHORIZATION] || fallbackAuthorization,
      );
    }
  }
  return authorizations;
}

export async function refreshInspectionReportFactoryAuthorizations(options) {
  const reports = (Array.isArray(options.groupResults) ? options.groupResults : [])
    .flatMap((groupResult) => (
      Array.isArray(groupResult?.pendingReports) ? groupResult.pendingReports : []
    ));
  const factoriesByContextId = new Map();
  for (const report of reports) {
    const workingForUserId = String(report?.factoryWorkingForUserId || "").trim();
    const domainId = String(report?.factoryDomainId || "").trim();
    // Several factories can share one Working For user id. The vendor domain
    // is the real permission boundary and must stay distinct during a refresh.
    const contextId = domainId || workingForUserId;
    if (!contextId || factoriesByContextId.has(contextId.toUpperCase())) continue;
    factoriesByContextId.set(contextId.toUpperCase(), {
      domainId,
      name: String(report?.factoryName || contextId).trim(),
      workingForUserId,
    });
  }
  const authorizationByContextId = new Map();
  // TradeBeyond rotates the refresh token after every factory switch. Carry
  // the newest token into the next switch, otherwise only the first factory
  // receives a usable authorization and a long PDF run loops on HTTP 403.
  let authorizationSource = options.authorization;
  for (const [contextKey, factory] of factoriesByContextId.entries()) {
    const factoryAuthorization = await switchTradeBeyondWorkingFactoryAuthorization({
      authorization: authorizationSource,
      baseUrl: options.baseUrl,
      config: options.config,
      factory,
      fetchImpl: options.fetchImpl,
      log: options.log,
    });
    authorizationByContextId.set(contextKey, factoryAuthorization);
    authorizationSource = factoryAuthorization;
  }
  for (const report of reports) {
    const contextId = String(
      report?.factoryDomainId || report?.factoryWorkingForUserId || "",
    ).trim().toUpperCase();
    const authorization = authorizationByContextId.get(contextId) || options.authorization;
    Object.defineProperty(report, INSPECTION_REPORT_FACTORY_AUTHORIZATION, {
      configurable: true,
      enumerable: false,
      value: authorization,
      writable: true,
    });
  }
  return authorizationSource;
}

function readInspectionReportNumberFromUrl(value) {
  const url = String(value || "");
  const match = url.match(/\/(?:inspectReport|inspect_reports)\/([^/?#]+)/i);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).trim().toUpperCase();
  } catch {
    return String(match[1] || "").trim().toUpperCase();
  }
}

async function renderTradeBeyondInspectionReportPdf(options) {
  const previewUrl = buildTradeBeyondInspectionReportPreviewUrl(
    options.reportNo,
    options.version,
    { baseUrl: options.baseUrl },
  );
  // page.pdf() leaves the reused page in print media. TradeBeyond hides its
  // footer (including the official Print action) in that mode, so restore the
  // normal screen media before loading the next report.
  await options.page.emulateMedia({ media: "screen" });
  resetSafePreviewRuntimeDiagnostics(options.page);
  let navigationResponse = null;
  if (options.useVisiblePageClickFallback) {
    try {
      const clickResult = await openTradeBeyondPreviewThroughDetailClick(options);
      options.page = clickResult.page;
      options.worker.page = clickResult.page;
      navigationResponse = clickResult.navigationResponse;
    } catch (clickError) {
      if (
        isTradeBeyondSessionExpiredError(clickError)
        || isTradeBeyondWorkflowInterruption(clickError, options.page)
      ) {
        throw clickError;
      }
      // Some legacy reports are returned by the list request while their
      // detail route responds with 404 or omits the Preview Report control.
      // The button ultimately navigates to this official preview URL, so use
      // that same URL in the hidden worker instead of failing the whole PO.
      options.log?.("Preview Report control was unavailable; opening the official preview route directly.", {
        error: safeErrorMessage(clickError),
        reportNo: options.reportNo,
        version: options.version,
      });
      navigationResponse = await options.page.goto(previewUrl, {
        waitUntil: "domcontentloaded",
        timeout: navigationTimeout(options.config),
      });
    }
  } else {
    navigationResponse = await options.page.goto(previewUrl, {
      waitUntil: "domcontentloaded",
      timeout: navigationTimeout(options.config),
    });
  }
  if (/\/cas\/login(?:[/?#]|$)/i.test(options.page.url())) {
    const error = new Error("隐藏 Chromium 的 TradeBeyond 会话已失效。");
    error.code = "TRADEBEYOND_SESSION_EXPIRED";
    throw error;
  }
  try {
    await options.page.waitForFunction(
      () => {
        const bodyText = document.body?.innerText || "";
        return Boolean(
          document.querySelector("app-review-report main.section-container app-dynamic-report")
          || bodyText.includes("Session Expired")
          || bodyText.includes("Error loading inspection report"),
        );
      },
      undefined,
      { timeout: previewTimeout(options.config) },
    );
    const previewState = await options.page.evaluate(() => {
      const bodyText = document.body?.innerText || "";
      if (bodyText.includes("Session Expired")) return "session-expired";
      if (bodyText.includes("Error loading inspection report")) return "load-error";
      return document.querySelector("app-review-report main.section-container app-dynamic-report")
        ? "ready"
        : "unknown";
    });
    if (previewState === "session-expired") {
      const error = new Error("TradeBeyond Preview Report 会话已过期。");
      error.code = "TRADEBEYOND_SESSION_EXPIRED";
      throw error;
    }
    if (previewState === "load-error") {
      const error = new Error("TradeBeyond Preview Report 返回 Error loading inspection report。");
      error.code = "TRADEBEYOND_PREVIEW_LOAD_ERROR";
      throw error;
    }
    if (previewState !== "ready") {
      throw new Error("TradeBeyond Preview Report 未进入可打印状态。");
    }
    if (/^\d{6,}$/.test(String(options.poNumber || ""))) {
      await options.page.waitForFunction(
        (poNumber) => (document.body?.innerText || "").includes(poNumber),
        options.poNumber,
        { timeout: Math.min(previewTimeout(options.config), 20_000) },
      );
    }
  } catch (error) {
    const diagnostics = await collectSafePreviewDiagnostics(
      options.page,
      navigationResponse?.status?.(),
      options.reportNo,
    );
    const wrappedError = new Error(
      `Preview Report 页面未呈现报告内容；安全诊断：${JSON.stringify(diagnostics)}；`
      + `原始错误：${safeErrorMessage(error)}`,
    );
    const emptyAppShell = diagnostics.bodyTextLength === 0
      && diagnostics.appRootCount > 0
      && diagnostics.dynamicReportCount === 0
      && !diagnostics.sessionExpiredVisible
      && !diagnostics.loadErrorVisible;
    wrappedError.code = error?.code || (emptyAppShell ? "TRADEBEYOND_PREVIEW_EMPTY_SHELL" : undefined);
    throw wrappedError;
  }
  await options.page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined);
  await loadLazyInspectionReportImages(options.page);
  await prepareTradeBeyondInspectionReportForPrint(options.page, options.config);
  await options.page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
  });
  await options.page.emulateMedia({ media: "print" });
  await options.page.pdf(buildInspectionReportPdfOptions(options.filePath));
  const fileStat = await stat(options.filePath);
  const pdfHeader = await readFile(options.filePath).then((buffer) => buffer.subarray(0, 5).toString("ascii"));
  if (fileStat.size < MIN_PDF_BYTES || pdfHeader !== "%PDF-") {
    throw new Error(`PO ${options.poNumber} 生成的 PDF 内容为空或不完整。`);
  }
}

async function openTradeBeyondPreviewThroughDetailClick(options) {
  const originalPage = options.page;
  const reportVersion = normalizeInspectionReportVersion(options.version);
  const detailUrl = new URL(
    `/document/quality/inspectReport/${encodeURIComponent(options.reportNo)}/${encodeURIComponent(reportVersion)}`,
    options.baseUrl,
  ).toString();
  const detailNavigationResponse = await originalPage.goto(detailUrl, {
    waitUntil: "domcontentloaded",
    timeout: navigationTimeout(options.config),
  });
  if (/\/cas\/login(?:[/?#]|$)/i.test(originalPage.url())) {
    const error = new Error("隐藏 Chromium 的 TradeBeyond 会话已失效。");
    error.code = "TRADEBEYOND_SESSION_EXPIRED";
    throw error;
  }
  try {
    await originalPage.waitForFunction(
      () => Boolean(document.querySelector("app-root")) && (document.body?.innerText || "").trim().length > 0,
      undefined,
      { timeout: previewTimeout(options.config) },
    );
  } catch (error) {
    const diagnostics = await collectSafePreviewDiagnostics(
      originalPage,
      detailNavigationResponse?.status?.(),
      options.reportNo,
    );
    const wrappedError = new Error(
      `验货报告详情页未呈现内容；安全诊断：${JSON.stringify(diagnostics)}；原始错误：${safeErrorMessage(error)}`,
    );
    wrappedError.code = diagnostics.bodyTextLength === 0 && diagnostics.appRootCount > 0
      ? "TRADEBEYOND_PREVIEW_EMPTY_SHELL"
      : error?.code;
    throw wrappedError;
  }
  await originalPage.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => undefined);

  const previewButton = originalPage
    .locator("button:visible")
    .filter({ hasText: /^\s*Preview Report\s*$/i })
    .first();
  if (!await previewButton.isVisible().catch(() => false)) {
    const menuTriggers = originalPage.locator(
      'button[aria-haspopup="menu"], button[cdkmenutriggerfor], button[cdkMenuTriggerFor]',
    );
    const triggerCount = Math.min(await menuTriggers.count(), 12);
    for (let index = 0; index < triggerCount; index += 1) {
      await menuTriggers.nth(index).click({ timeout: 3000 }).catch(() => undefined);
      if (await previewButton.isVisible().catch(() => false)) break;
    }
  }
  await previewButton.waitFor({
    state: "visible",
    timeout: options.detailPreflightRecovered
      ? Math.min(previewTimeout(options.config), 8000)
      : Math.min(previewTimeout(options.config), 30000),
  });

  const previewUrlPattern = /\/document-review\/quality\/inspectReport\//i;
  const popupPromise = originalPage.waitForEvent("popup", {
    timeout: navigationTimeout(options.config),
  }).then((page) => ({ page, type: "popup" })).catch(() => null);
  const samePagePromise = originalPage.waitForURL(previewUrlPattern, {
    timeout: navigationTimeout(options.config),
  }).then(() => ({ page: originalPage, type: "same-page" })).catch(() => null);
  await previewButton.click();
  let navigationResult = await Promise.race([popupPromise, samePagePromise]);
  if (!navigationResult) {
    const popup = originalPage.context().pages().find((candidate) => (
      candidate !== originalPage && previewUrlPattern.test(candidate.url())
    ));
    if (popup) navigationResult = { page: popup, type: "popup" };
  }
  if (!navigationResult?.page) {
    throw new Error("点击 Preview Report 后未进入报告预览页。");
  }
  const targetPage = navigationResult.page;
  if (!targetPage.__tosSafePreviewRuntimeDiagnostics) {
    attachSafePreviewRuntimeDiagnostics(targetPage);
  }
  await targetPage.waitForLoadState("domcontentloaded", {
    timeout: navigationTimeout(options.config),
  }).catch(() => undefined);
  if (navigationResult.type === "popup") {
    await originalPage.close().catch(() => undefined);
  }
  return {
    navigationResponse: null,
    page: targetPage,
  };
}

async function prepareTradeBeyondInspectionReportForPrint(page, config) {
  await page.evaluate(() => {
    window.__tosInspectionReportPrintReady = false;
    window.print = () => {
      window.__tosInspectionReportPrintReady = true;
    };
  });
  const printButton = page.getByRole("button", { name: "Print", exact: true }).first();
  await printButton.waitFor({
    state: "visible",
    timeout: Math.min(previewTimeout(config), 30_000),
  });
  const printLabel = String(await printButton.innerText()).trim();
  if (printLabel !== "Print") {
    throw new Error("TradeBeyond Preview Report 的打印入口发生变化。");
  }
  await printButton.click();
  await page.waitForFunction(
    () => window.__tosInspectionReportPrintReady === true,
    undefined,
    { timeout: Math.min(previewTimeout(config), 30_000) },
  );
}

async function collectSafePreviewDiagnostics(page, navigationStatus, reportNo) {
  const domDiagnostics = await page.evaluate(({ status, expectedReportNo }) => {
    const bodyText = document.body?.innerText || "";
    return {
      navigationStatus: Number(status || 0),
      readyState: document.readyState,
      bodyTextLength: bodyText.length,
      reportNumberVisible: bodyText.includes(expectedReportNo),
      mainCount: document.querySelectorAll("main").length,
      appRootCount: document.querySelectorAll("app-root").length,
      routerOutletCount: document.querySelectorAll("router-outlet").length,
      iframeCount: document.querySelectorAll("iframe").length,
      dynamicReportCount: document.querySelectorAll("app-dynamic-report").length,
      printButtonCount: Array.from(document.querySelectorAll("button"))
        .filter((button) => String(button.textContent || "").trim() === "Print")
        .length,
      sessionExpiredVisible: bodyText.includes("Session Expired"),
      loadErrorVisible: bodyText.includes("Error loading inspection report"),
      scriptCount: document.scripts.length,
      resourceCount: performance.getEntriesByType("resource").length,
    };
  }, {
    expectedReportNo: reportNo,
    status: navigationStatus,
  }).catch(() => ({
    navigationStatus: Number(navigationStatus || 0),
    diagnosticCaptureFailed: true,
  }));
  const runtime = page.__tosSafePreviewRuntimeDiagnostics || {};
  return {
    ...domDiagnostics,
    consoleErrors: [...(runtime.consoleErrors || [])],
    pageErrors: [...(runtime.pageErrors || [])],
    requestFailures: [...(runtime.requestFailures || [])],
    errorResponses: [...(runtime.errorResponses || [])],
  };
}

function attachSafePreviewRuntimeDiagnostics(page) {
  const diagnostics = {
    consoleErrors: [],
    pageErrors: [],
    requestFailures: [],
    errorResponses: [],
  };
  page.__tosSafePreviewRuntimeDiagnostics = diagnostics;
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    appendBoundedDiagnostic(diagnostics.consoleErrors, safePreviewDiagnosticText(message.text()));
  });
  page.on("pageerror", (error) => {
    appendBoundedDiagnostic(diagnostics.pageErrors, safePreviewDiagnosticText(error?.message || error));
  });
  page.on("requestfailed", (request) => {
    appendBoundedDiagnostic(diagnostics.requestFailures, {
      error: safePreviewDiagnosticText(request.failure()?.errorText || "request failed"),
      url: safePreviewDiagnosticUrl(request.url()),
    });
  });
  page.on("response", (response) => {
    if (response.status() < 400) return;
    appendBoundedDiagnostic(diagnostics.errorResponses, {
      status: response.status(),
      url: safePreviewDiagnosticUrl(response.url()),
    });
  });
}

function resetSafePreviewRuntimeDiagnostics(page) {
  const diagnostics = page.__tosSafePreviewRuntimeDiagnostics;
  if (!diagnostics) return;
  diagnostics.consoleErrors.length = 0;
  diagnostics.pageErrors.length = 0;
  diagnostics.requestFailures.length = 0;
  diagnostics.errorResponses.length = 0;
}

function appendBoundedDiagnostic(list, value) {
  if (!value || list.length >= 12) return;
  list.push(value);
}

function safePreviewDiagnosticText(value) {
  return String(value || "")
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer <redacted>")
    .replace(/([?&](?:token|ticket|code|signature|credential)=)[^&\s]+/gi, "$1<redacted>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function safePreviewDiagnosticUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return `${url.origin}${url.pathname}`.slice(0, 500);
  } catch {
    return safePreviewDiagnosticText(value).split("?")[0];
  }
}

async function loadLazyInspectionReportImages(page) {
  await page.evaluate(async () => {
    const step = Math.max(600, Math.floor(window.innerHeight * 0.8));
    const maxY = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    for (let y = 0; y <= maxY; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(
    () => Array.from(document.images).every((image) => image.complete),
    undefined,
    { timeout: 20000 },
  ).catch(() => undefined);
}

async function discoverInspectionReportsAfterReportDate(options) {
  const [currentUser, viewPayload] = await Promise.all([
    fetchTradeBeyondJson(new URL(CURRENT_USER_API_PATH, options.baseUrl).toString(), {
      config: options.config,
      fetchImpl: options.fetchImpl,
      headers: options.authorization?.headers,
    }),
    fetchTradeBeyondJson(new URL(INSPECTION_REPORT_VIEW_API_PATH, options.baseUrl).toString(), {
      config: options.config,
      fetchImpl: options.fetchImpl,
      headers: options.authorization?.headers,
    }),
  ]);
  const liveFields = resolveTradeBeyondInspectionReportFilterFields(viewPayload);
  const liveFactories = await fetchTradeBeyondWorkingForFactories(currentUser, {
    baseUrl: options.baseUrl,
    config: options.config,
    fetchImpl: options.fetchImpl,
    headers: options.authorization?.headers,
  });
  const {
    selectedFactories,
    unavailableFactories,
  } = resolveTradeBeyondFactorySelections(liveFactories, options.factories);
  if (unavailableFactories.length) {
    const error = new Error(`以下工厂已不在当前 TradeBeyond 账号可选列表中：${unavailableFactories.join("、")}。请刷新筛选条件后重试。`);
    error.code = "TRADEBEYOND_FACTORY_OPTIONS_CHANGED";
    error.statusCode = 409;
    throw error;
  }

  const requests = [];
  const recordsByNumber = new Map();
  // TradeBeyond rotates the refresh token after every Working For switch.
  // Carry the newly issued authorization into the next factory instead of
  // retrying all factories with the now-invalid original refresh token.
  let factoryAuthorizationSource = options.authorization;
  for (const factory of selectedFactories) {
    const factoryContextId = resolveTradeBeyondFactoryDomainId(factory)
      || resolveTradeBeyondWorkingForUserId(factory);
    const factoryAuthorization = await switchTradeBeyondWorkingFactoryAuthorization({
      authorization: factoryAuthorizationSource,
      baseUrl: options.baseUrl,
      config: options.config,
      factory,
      fetchImpl: options.fetchImpl,
      log: options.log,
    });
    factoryAuthorizationSource = factoryAuthorization;
    const request = {
      headers: {},
      method: "GET",
      url: buildTradeBeyondInspectionReportFilterUrl({
        baseUrl: options.baseUrl,
        dateFilterMode: options.dateFilterMode,
        factories: [factory.name],
        fields: liveFields,
        inspectors: options.inspectors,
        page: 1,
        pageSize: 100,
        reportDateFrom: options.reportDateFrom,
        reportDateTo: options.reportDateTo,
      }),
    };
    requests.push(request);
    options.log?.("Querying TradeBeyond inspection reports in the selected Working For context.", {
      factoryCode: factory.code,
      factoryContextId,
      factoryName: factory.name,
    });
    const factoryRecords = await queryAllTradeBeyondInspectionReportsFromCapturedRequest({
      capturedRequest: request,
      config: options.config,
      downloadConcurrency: options.downloadConcurrency,
      fetchImpl: options.fetchImpl,
      headers: factoryAuthorization.headers,
      log: options.log,
    });
    for (const record of factoryRecords) {
      const key = String(record.reportNo || "").trim().toUpperCase();
      if (!key) continue;
      const previous = recordsByNumber.get(key);
      const normalized = previous
        ? {
          ...previous,
          ...record,
          poNumbers: Array.from(new Set([
            ...(previous.poNumbers || []),
            ...(record.poNumbers || []),
          ])),
        }
        : { ...record };
      normalized.factoryDomainId = factoryContextId;
      normalized.factoryWorkingForUserId = resolveTradeBeyondWorkingForUserId(factory);
      normalized.factoryName = factory.name;
      Object.defineProperty(normalized, INSPECTION_REPORT_FACTORY_AUTHORIZATION, {
        configurable: true,
        enumerable: false,
        value: factoryAuthorization,
        writable: true,
      });
      recordsByNumber.set(key, normalized);
    }
  }
  await options.onAuthorizationRotated?.(factoryAuthorizationSource);
  const records = Array.from(recordsByNumber.values());
  const cbxql = requests.map((item) => new URL(item.url).searchParams.get("cbxql") || "")
    .filter(Boolean)
    .join(" | ");
  if (!records.length) {
    const error = new Error(`TradeBeyond 筛选结果中没有验货报告（${cbxql || "未设置条件"}）。`);
    error.code = "TRADEBEYOND_REPORT_DATE_NO_RESULTS";
    error.noResults = true;
    throw error;
  }

  const groupsByKey = new Map();
  for (const record of records) {
    const poNumbers = Array.isArray(record.poNumbers)
      ? record.poNumbers.map((value) => String(value || "").trim()).filter(Boolean)
      : [];
    const groupKey = poNumbers[0] || record.reportNo;
    const existing = groupsByKey.get(groupKey) || {
      no: groupKey,
      poNumber: groupKey,
      poNumbers: poNumbers.length ? poNumbers : [groupKey],
      rows: [],
      preloadedRecords: [],
    };
    existing.poNumbers = Array.from(new Set([...existing.poNumbers, ...poNumbers]));
    existing.preloadedRecords.push(record);
    groupsByKey.set(groupKey, existing);
  }
  const groups = Array.from(groupsByKey.values());
  return {
    capturedRequest: requests[0] || null,
    capturedRequests: requests,
    groups,
    poNumbers: groups.map((group) => group.poNumber),
    records,
    redactedQueryUrl: requests.map((item) => redactTradeBeyondQueryUrl(item.url)).join(" | "),
  };
}

async function queryAllTradeBeyondInspectionReportsFromCapturedRequest(options) {
  const pageSize = 100;
  const fetchPage = async (pageNumber) => {
    const url = new URL(options.capturedRequest.url);
    url.searchParams.set("page", String(pageNumber));
    url.searchParams.set("pageSize", String(pageSize));
    return fetchTradeBeyondJson(url.toString(), {
      config: options.config,
      fetchImpl: options.fetchImpl,
      headers: options.headers,
      log: options.log,
    });
  };

  const firstPayload = await fetchPage(1);
  const totalPage = Math.min(
    MAX_LIST_PAGES,
    Math.max(1, Number(firstPayload?.totalPage) || 1),
  );
  const payloads = new Array(totalPage);
  payloads[0] = firstPayload;
  let nextPage = 2;
  const workerCount = Math.max(
    1,
    Math.min(
      resolveInspectionReportDownloadConcurrency({
        downloadConcurrency: options.downloadConcurrency,
      }),
      totalPage - 1 || 1,
    ),
  );
  const runWorker = async () => {
    while (true) {
      const pageNumber = nextPage;
      nextPage += 1;
      if (pageNumber > totalPage) return;
      payloads[pageNumber - 1] = await fetchPage(pageNumber);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  const recordsByNumber = new Map();
  for (const payload of payloads) {
    for (const record of extractTradeBeyondInspectionReportRecords(payload)) {
      const key = record.reportNo.toUpperCase();
      const previous = recordsByNumber.get(key);
      if (!previous) {
        recordsByNumber.set(key, record);
        continue;
      }
      recordsByNumber.set(key, {
        ...previous,
        ...record,
        poNumbers: Array.from(new Set([
          ...(previous.poNumbers || []),
          ...(record.poNumbers || []),
        ])),
      });
    }
  }
  return Array.from(recordsByNumber.values());
}

async function queryAllTradeBeyondInspectionReports(options) {
  const records = [];
  const seen = new Set();
  for (let pageNumber = 1; pageNumber <= MAX_LIST_PAGES; pageNumber += 1) {
    const pageSize = Number(options.pageSize || 50);
    const queryUrl = buildTradeBeyondInspectionReportQueryUrl(options.poNumber, {
      baseUrl: options.baseUrl,
      page: pageNumber,
      pageSize,
    });
    const payload = await fetchTradeBeyondJson(queryUrl, {
      config: options.config,
      fetchImpl: options.fetchImpl,
      headers: options.headers,
    });
    const pageRecords = extractTradeBeyondInspectionReportRecords(payload);
    let addedCount = 0;
    for (const record of pageRecords) {
      const key = record.reportNo.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      records.push(record);
      addedCount += 1;
    }
    const totalPage = Math.max(0, Number(payload?.totalPage) || 0);
    if (
      (totalPage && pageNumber >= totalPage)
      || pageRecords.length < pageSize
      || addedCount === 0
    ) {
      break;
    }
  }
  return records;
}

async function fetchInspectionReportDetail(options) {
  const url = buildTradeBeyondInspectionReportDetailUrl(
    options.record.reportNo,
    normalizeInspectionReportVersion(options.record.version),
    { baseUrl: options.baseUrl },
  );
  return fetchTradeBeyondJson(url, {
    config: options.config,
    fetchImpl: options.fetchImpl,
    headers: options.headers,
  });
}

async function fetchTradeBeyondJson(url, options) {
  const response = await fetchWithTimeout(url, {
    fetchImpl: options.fetchImpl,
    headers: {
      Accept: "application/json, text/plain, */*",
      ...options.headers,
    },
    requestTimeoutMs: requestTimeout(options.config),
  });
  if (response.status === 401 || response.status === 403) {
    const error = new Error("TradeBeyond 请求令牌已失效。");
    error.code = "TRADEBEYOND_REQUEST_AUTH_EXPIRED";
    error.statusCode = response.status;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(`TradeBeyond 请求失败：HTTP ${response.status}。`);
    error.code = "TRADEBEYOND_REQUEST_HTTP_ERROR";
    error.statusCode = response.status;
    throw error;
  }
  const contentType = String(response.headers.get("content-type") || "");
  const rawText = await readTradeBeyondResponseText(response, "读取 TradeBeyond JSON");
  try {
    return parseTradeBeyondJsonText(rawText, contentType, {
      allowPrimitive: options.allowPrimitive === true,
    });
  } catch (error) {
    const requestUrl = new URL(url);
    const diagnostics = {
      bodyLength: rawText.length,
      contentType,
      path: requestUrl.pathname,
      responseLooksLikeHtml: /^\s*</.test(rawText),
      statusCode: response.status,
    };
    options.log?.("TradeBeyond JSON response diagnostics.", diagnostics);
    error.code = error.code || "TRADEBEYOND_INVALID_JSON";
    error.diagnostics = diagnostics;
    error.statusCode = response.status;
    throw error;
  }
}

async function fetchWithTimeout(url, options) {
  const timeoutMs = Math.max(1000, Number(options.requestTimeoutMs) || DEFAULT_REQUEST_TIMEOUT_MS);
  const retryAttempts = Number.isFinite(Number(options.retryAttempts))
    ? Math.max(1, Math.floor(Number(options.retryAttempts)))
    : String(options.method || "GET").trim().toUpperCase() === "GET" ? 3 : 1;
  let lastError = null;
  for (let attempt = 1; attempt <= retryAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await options.fetchImpl(url, {
        body: options.body,
        headers: options.headers,
        method: options.method || "GET",
        redirect: options.redirect || "follow",
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`TradeBeyond 请求超时（${timeoutMs}ms）。`);
      }
      lastError = error;
      if (attempt < retryAttempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 250));
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }
  const reason = String(lastError?.cause?.code || lastError?.code || lastError?.message || "")
    .replace(/\s+/g, " ")
    .trim();
  throw new Error(`TradeBeyond 请求网络失败${reason ? `（${reason}）` : ""}。`);
}

async function readTradeBeyondResponseText(response, action) {
  try {
    return await response.text();
  } catch (error) {
    const reason = String(error?.cause?.code || error?.code || error?.message || "")
      .replace(/\s+/g, " ")
      .trim();
    throw new Error(`${action}响应读取失败${reason ? `（${reason}）` : ""}。`);
  }
}

export function parseTradeBeyondJsonText(rawText, contentType = "", options = {}) {
  const text = String(rawText || "").replace(/^\uFEFF/, "").trim();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    const normalizedContentType = String(contentType || "").trim();
    throw new Error(
      /json/i.test(normalizedContentType)
        ? "TradeBeyond 请求返回了无效 JSON。"
        : `TradeBeyond 请求未返回 JSON（${normalizedContentType || "unknown content type"}）。`,
    );
  }
  if (
    payload == null
    || (!options.allowPrimitive && typeof payload !== "object")
  ) {
    throw new Error("TradeBeyond 请求返回了无效 JSON。");
  }
  return payload;
}

function buildInspectionReportRecordCandidate(value, reportNo) {
  const candidate = {
    reportNo,
    version: readReportVersion(value),
  };
  const poNumbers = readInspectionReportPoNumbers(value);
  if (poNumbers.length) candidate.poNumbers = poNumbers;
  const reportDate = readInspectionReportDate(value);
  if (reportDate) candidate.reportDate = reportDate;
  const inspectors = readInspectionReportInspectors(value);
  if (inspectors.length) candidate.inspectors = inspectors;
  const factory = readInspectionReportFactory(value);
  if (factory) candidate.factory = factory;
  return candidate;
}

function readInspectionReportInspectors(value) {
  const matches = [];
  for (const [key, nested] of Object.entries(value || {})) {
    const normalizedKey = normalizeSemanticToken(key);
    if (!normalizedKey.includes("inspector")) continue;
    collectTradeBeyondTextValues(nested, matches);
  }
  return Array.from(new Set(matches));
}

function readInspectionReportFactory(value) {
  for (const [key, nested] of Object.entries(value || {})) {
    const normalizedKey = normalizeSemanticToken(key);
    if (!["factory", "factoryname", "factoryref"].includes(normalizedKey)) continue;
    const values = [];
    collectTradeBeyondTextValues(nested, values);
    const selected = values.find((item) => item.length > 2);
    if (selected) return selected;
  }
  return "";
}

function collectTradeBeyondTextValues(value, target, depth = 0) {
  if (depth > 5 || value == null) return;
  if (Array.isArray(value)) {
    value.forEach((item) => collectTradeBeyondTextValues(item, target, depth + 1));
    return;
  }
  if (typeof value === "object") {
    for (const key of ["name", "value", "label", "text"]) {
      if (typeof value[key] === "string") {
        collectTradeBeyondTextValues(value[key], target, depth + 1);
      }
    }
    return;
  }
  const text = String(value || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (!text || /^(null|undefined|n\/a)$/i.test(text)) return;
  for (const item of text.split(/\s*[,;|]\s*/)) {
    const normalized = item.trim();
    if (normalized && normalized.length <= 200) target.push(normalized);
  }
}

function extractTradeBeyondFactories(payload) {
  const companies = findNestedArray(payload, "accountCompanyList");
  const seen = new Set();
  const factories = [];
  for (const company of companies) {
    if (String(company?.refEntity || "").trim().toLowerCase() !== "fact") continue;
    const name = String(company?.name || company?.companyName || "").trim();
    const code = String(company?.code || company?.refNo || "").trim();
    if (!name) continue;
    const key = String(company?.id || code || name).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    factories.push({
      id: String(company?.id || "").trim(),
      code,
      domainId: resolveTradeBeyondFactoryDomainId(company),
      refNo: String(company?.refNo || code).trim(),
      name,
    });
  }
  return factories.sort((left, right) => left.name.localeCompare(right.name, "en", { sensitivity: "base" }));
}

async function fetchTradeBeyondWorkingForFactories(currentUser, options = {}) {
  // TradeBeyond's `/api/users/current` entity id is not always the same value
  // accepted by getWorkingForUserList.  The official portal uses the `userId`
  // claim from the current Bearer token, so prefer that claim and retain the
  // current-user response only as a compatibility fallback.
  const bearerClaims = readTradeBeyondBearerClaims(readAuthorizationHeader(options.headers));
  const currentUserIdCandidates = resolveTradeBeyondCurrentUserIdCandidates(
    bearerClaims,
    currentUser,
  );
  const currentUserId = currentUserIdCandidates[0] || "";
  options.log?.("Resolving TradeBeyond current user for Working For options.", {
    bearerClaimKeys: Object.keys(bearerClaims).sort().slice(0, 40),
    currentUserIdCandidateCount: currentUserIdCandidates.length,
    currentUserIdPresent: Boolean(currentUserId),
    objectKeySets: summarizeNestedObjectKeySets(currentUser),
  });
  if (!currentUserId) return extractTradeBeyondFactories(currentUser);
  const baseUrl = normalizeTradeBeyondOrigin(options.baseUrl);
  for (let index = 0; index < currentUserIdCandidates.length; index += 1) {
    const candidateId = currentUserIdCandidates[index];
    let workingForUsers;
    try {
      workingForUsers = await fetchTradeBeyondJson(new URL(
        `${WORKING_FOR_USERS_API_PATH}${encodeURIComponent(candidateId)}`,
        baseUrl,
      ).toString(), {
        config: options.config,
        fetchImpl: options.fetchImpl || globalThis.fetch,
        headers: options.headers,
      });
    } catch (error) {
      // The endpoint rejects some syntactically valid JWT claims with 401/403
      // even though the same Bearer token has just passed the current-user,
      // view and report-list requests above. That response rejects only this
      // candidate identifier; it must not be surfaced as an expired session.
      if (
        error?.code === "TRADEBEYOND_REQUEST_AUTH_EXPIRED"
        || [400, 404].includes(Number(error?.statusCode))
      ) {
        options.log?.("TradeBeyond Working For user-id candidate was rejected.", {
          candidateIndex: index,
          code: String(error?.code || ""),
          statusCode: Number(error?.statusCode) || 0,
        });
        continue;
      }
      throw error;
    }
    const factories = extractTradeBeyondWorkingForFactories(
      workingForUsers,
      currentUser,
      candidateId,
    );
    const discoveredUsers = findTradeBeyondWorkingForUsersArray(workingForUsers);
    options.log?.("Resolved TradeBeyond Working For factory option candidate.", {
      candidateIndex: index,
      factoryCount: factories.length,
      objectKeySets: summarizeNestedObjectKeySets(workingForUsers),
      responseCount: Array.isArray(workingForUsers) ? workingForUsers.length : 0,
      responseType: Array.isArray(workingForUsers) ? "array" : typeof workingForUsers,
      userCount: discoveredUsers.length,
      userKeys: discoveredUsers[0] && typeof discoveredUsers[0] === "object"
        ? Object.keys(discoveredUsers[0]).slice(0, 30)
        : [],
    });
    if (factories.length) return factories;
  }
  // Vendor accounts expose the same top-menu "Working For" choices through
  // getSwitchUserList instead of getWorkingForUserList.  Its records carry
  // both the user id needed by OAuth refresh and the domain id needed by the
  // official pre-switch request.
  for (let index = 0; index < currentUserIdCandidates.length; index += 1) {
    const candidateId = currentUserIdCandidates[index];
    let switchUsers;
    try {
      switchUsers = await fetchTradeBeyondJson(new URL(
        `${SWITCH_USERS_API_PATH}${encodeURIComponent(candidateId)}`,
        baseUrl,
      ).toString(), {
        config: options.config,
        fetchImpl: options.fetchImpl || globalThis.fetch,
        headers: options.headers,
      });
    } catch (error) {
      if (
        error?.code === "TRADEBEYOND_REQUEST_AUTH_EXPIRED"
        || [400, 404].includes(Number(error?.statusCode))
      ) {
        options.log?.("TradeBeyond switch-user candidate was rejected.", {
          candidateIndex: index,
          code: String(error?.code || ""),
          statusCode: Number(error?.statusCode) || 0,
        });
        continue;
      }
      throw error;
    }
    const factories = mergeTradeBeyondFactoriesWithSwitchUsers(currentUser, switchUsers);
    const directSwitchUsers = Array.isArray(switchUsers) ? switchUsers : [];
    options.log?.("Resolved TradeBeyond switch-user factory option candidate.", {
      candidateIndex: index,
      candidateMatches: directSwitchUsers.filter((item) => (
        String(item?.id || item?.userId || item?.user_id || "").trim().toLowerCase()
        === candidateId.toLowerCase()
      )).length,
      distinctUserIdCount: new Set(directSwitchUsers.map((item) => (
        String(item?.id || item?.userId || item?.user_id || "").trim().toLowerCase()
      )).filter(Boolean)).size,
      directNameCount: directSwitchUsers.filter((item) => Boolean(
        item?.userName
        || item?.dataAbstract
        || item?.companyName
        || item?.name
        || item?.accountCompany?.name
        || item?.accountCompany?.companyName
      )).length,
      domainIdCount: directSwitchUsers.filter((item) => Boolean(item?.domainId || item?.domain_id)).length,
      factoryCount: factories.length,
      responseCount: Array.isArray(switchUsers) ? switchUsers.length : 0,
      responseType: Array.isArray(switchUsers) ? "array" : typeof switchUsers,
      switchUserKeys: Array.isArray(switchUsers) && switchUsers[0] && typeof switchUsers[0] === "object"
        ? Object.keys(switchUsers[0]).sort().slice(0, 40)
        : [],
    });
    if (factories.length) return factories;
  }
  return extractTradeBeyondFactories(currentUser);
}

function mergeTradeBeyondFactoriesWithSwitchUsers(currentUser, switchUsersPayload) {
  const accountFactories = extractTradeBeyondFactories(currentUser);
  const switchUsers = findTradeBeyondWorkingForUsersArray(switchUsersPayload);
  if (!accountFactories.length || !switchUsers.length) return [];
  const contexts = switchUsers.map((user) => ({
    accountCompanyId: String(user?.accountCompany?.id || "").trim().toLowerCase(),
    domainId: String(user?.domainId || user?.domain_id || "").trim(),
    names: [
      user?.userName,
      user?.dataAbstract,
      user?.companyName,
      user?.name,
      user?.accountCompany?.name,
      user?.accountCompany?.companyName,
    ].map(normalizeTradeBeyondFactoryMatchText).filter(Boolean),
    workingForUserId: String(user?.id || user?.userId || user?.user_id || "").trim(),
  })).filter((context) => context.workingForUserId && context.domainId);
  return accountFactories.flatMap((factory) => {
    const factoryIdentity = String(factory?.id || "").trim().toLowerCase();
    const factoryDomainId = String(factory?.domainId || "").trim().toLowerCase();
    const factoryName = normalizeTradeBeyondFactoryMatchText(factory?.name);
    const context = contexts.find((candidate) => (
      candidate.domainId.toLowerCase() === factoryDomainId
      || candidate.accountCompanyId === factoryIdentity
      || candidate.names.includes(factoryName)
    ));
    if (!context) return [];
    return [{
      ...factory,
      domainId: context.domainId,
      workingForUserId: context.workingForUserId,
    }];
  });
}

function normalizeTradeBeyondFactoryMatchText(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTradeBeyondWorkingForFactories(payload, currentUser, candidateUserId = "") {
  const users = findTradeBeyondWorkingForUsersArray(payload);
  const currentUserId = String(
    candidateUserId || resolveTradeBeyondCurrentUserId(currentUser),
  ).trim().toLowerCase();
  const seen = new Set();
  const factories = [];
  for (const user of users) {
    const workingForUserId = String(
      user?.id
      || user?.userId
      || user?.user_id
      || "",
    ).trim();
    if (!workingForUserId || workingForUserId.toLowerCase() === currentUserId) continue;
    const name = String(
      user?.userName
      || user?.dataAbstract
      || user?.companyName
      || user?.name
      || user?.accountCompany?.name
      || user?.accountCompany?.companyName
      || "",
    ).trim();
    if (!name) continue;
    const key = workingForUserId.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const code = String(user?.code || user?.refNo || "").trim();
    factories.push({
      id: workingForUserId,
      code,
      domainId: String(user?.domainId || user?.domain_id || "").trim(),
      refNo: String(user?.refNo || code).trim(),
      name,
      workingForUserId,
    });
  }
  return factories.sort((left, right) => left.name.localeCompare(right.name, "en", { sensitivity: "base" }));
}

function resolveTradeBeyondCurrentUserIdCandidates(bearerClaims, currentUser) {
  const candidates = [
    bearerClaims?.userId,
    bearerClaims?.user_id,
    bearerClaims?.sub,
    bearerClaims?.currentUserCombinedId,
    bearerClaims?.current_user_combined_id,
    bearerClaims?.workingForUserId,
    bearerClaims?.working_for_user_id,
    resolveTradeBeyondCurrentUserId(currentUser),
    bearerClaims?.id,
  ];
  const seen = new Set();
  return candidates.flatMap((value) => {
    const normalized = String(value || "").trim();
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) return [];
    seen.add(key);
    return [normalized];
  });
}

function findTradeBeyondWorkingForUsersArray(payload) {
  const visited = new Set();
  const queue = [payload];
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      if (current.some((item) => (
        item
         && typeof item === "object"
         && (item.id || item.userId || item.user_id)
         && (
           item.userName
           || item.dataAbstract
           || item.companyName
           || item.name
           || item.accountCompany?.name
           || item.accountCompany?.companyName
         )
       ))) return current;
      queue.push(...current);
      continue;
    }
    for (const nested of Object.values(current)) {
      if (nested && typeof nested === "object") queue.push(nested);
    }
  }
  return [];
}

function summarizeNestedObjectKeySets(payload, limit = 8) {
  const visited = new Set();
  const queue = [payload];
  const keySets = [];
  while (queue.length && keySets.length < limit) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      queue.push(...current.slice(0, 3));
      continue;
    }
    keySets.push(Object.keys(current).sort().slice(0, 40));
    for (const nested of Object.values(current)) {
      if (nested && typeof nested === "object") queue.push(nested);
    }
  }
  return keySets;
}

function resolveTradeBeyondCurrentUserId(currentUser) {
  const visited = new Set();
  const queue = [currentUser];
  let fallbackId = "";
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      queue.push(...current);
      continue;
    }
    const id = String(current.id || "").trim();
    if (
      (
        Array.isArray(current.accountCompanyList)
        || current.userName
        || current.username
        || current.email
      )
    ) {
      const currentEntityId = String(id || current.userId || current.user_id || "").trim();
      if (currentEntityId) return currentEntityId;
    }
    const explicitUserId = String(current.userId || current.user_id || "").trim();
    if (explicitUserId) return explicitUserId;
    if (!fallbackId && id) fallbackId = id;
    for (const nested of Object.values(current)) {
      if (nested && typeof nested === "object") queue.push(nested);
    }
  }
  return fallbackId;
}

function resolveTradeBeyondWorkingForUserId(value) {
  const source = value && typeof value === "object" ? value : {};
  return String(
    source.workingForUserId
    || source.working_for_user_id
    || source.workingForId
    || source.working_for_id
    || source.workingFor?.id
    || source.working_for?.id
    || "",
  ).trim();
}

function resolveTradeBeyondAuthorizationDomainId(value) {
  const source = value && typeof value === "object" ? value : {};
  return String(
    source.workingDomainId
    || source.working_domain_id
    || source.workingDomain
    || source.working_domain
    || source.domainId
    || source.domain_id
    || "",
  ).trim();
}

function resolveTradeBeyondFactoryDomainId(factory) {
  const source = factory && typeof factory === "object" ? factory : { domainId: factory };
  const explicitCandidates = [
    source.domainId,
    source.domain_id,
    source.workingDomainId,
    source.working_domain_id,
    source.vendorDomainId,
  ];
  const explicitDomainId = explicitCandidates.find((value) => (
    isTradeBeyondFactoryDomainId(value)
  ));
  if (explicitDomainId) return String(explicitDomainId).trim();

  // TradeBeyond currently returns the Working For value as the company's
  // opaque 32-character id. Older tenants returned a VDID-* identifier. Keep
  // both formats, but do not fall back to short business codes such as F005056
  // or 1L8006 because checkSwitchVendor expects the opaque domain identity.
  const identityCandidates = [
    source.id,
    source.refId,
  ];
  return String(identityCandidates.find((value) => (
    isTradeBeyondFactoryDomainId(value)
  )) || "").trim();
}

function isTradeBeyondFactoryDomainId(value) {
  const normalized = String(value || "").trim();
  return /^VDID[\w-]+$/i.test(normalized)
    || /^[a-f0-9]{24,64}$/i.test(normalized)
    || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(normalized);
}

function factoryIdentityKey(factory) {
  return String(
    resolveTradeBeyondFactoryDomainId(factory)
    || resolveTradeBeyondWorkingForUserId(factory)
    || factory?.id
    || factory?.code
    || factory?.refNo
    || factory?.name
    || "",
  ).trim().toLowerCase();
}

function factoryMatchesSelection(factory, selection) {
  const target = String(selection || "").trim().toLowerCase();
  if (!target) return false;
  return [
    factory?.name,
    factory?.code,
    factory?.refNo,
    factory?.id,
    factory?.workingForUserId,
    factory?.domainId,
  ].some((value) => String(value || "").trim().toLowerCase() === target);
}

export function resolveTradeBeyondFactorySelections(factories, selections) {
  const requestedFactories = normalizeFilterTextList(selections);
  const selectedFactories = [];
  const selectedKeys = new Set();
  const unavailableFactories = [];

  for (const selection of requestedFactories) {
    const factory = findTradeBeyondFactory(factories, selection);
    if (!factory) {
      unavailableFactories.push(selection);
      continue;
    }
    const identityKey = factoryIdentityKey(factory);
    if (identityKey && selectedKeys.has(identityKey)) continue;
    if (identityKey) selectedKeys.add(identityKey);
    selectedFactories.push(factory);
  }

  return {
    requestedFactories,
    selectedFactories,
    unavailableFactories,
  };
}

function findTradeBeyondFactory(factories, selection) {
  return (Array.isArray(factories) ? factories : []).find((factory) => (
    factoryMatchesSelection(factory, selection)
  )) || null;
}

function readAuthorizationHeader(headers) {
  return String(headers?.Authorization || headers?.authorization || "").trim();
}

function readTradeBeyondBearerClaims(authorization) {
  const token = String(authorization || "").replace(/^Bearer\s+/i, "").trim();
  const payload = token.split(".")[1] || "";
  if (!payload) return {};
  try {
    const base64 = payload.replaceAll("-", "+").replaceAll("_", "/");
    return JSON.parse(Buffer.from(base64, "base64").toString("utf8"));
  } catch {
    return {};
  }
}

function parseTradeBeyondBearerToken(...rawValues) {
  const preferredKeys = new Set([
    "accesstoken",
    "access_token",
    "authorization",
    "bearertoken",
    "bearer_token",
    "jwt",
    "token",
  ]);
  const queue = [...rawValues];
  const visited = new Set();
  while (queue.length) {
    const candidate = queue.shift();
    if (candidate === null || candidate === undefined) continue;
    if (typeof candidate === "string") {
      const text = candidate.replace(/^\uFEFF/, "").trim();
      const token = text.replace(/^Bearer\s+/i, "").trim();
      if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
        return token;
      }
      if (/^[{[\"]/.test(text)) {
        try {
          queue.push(JSON.parse(text));
        } catch {
          // Not JSON; keep looking at the remaining candidates.
        }
      }
      continue;
    }
    if (typeof candidate !== "object" || visited.has(candidate)) continue;
    visited.add(candidate);
    if (Array.isArray(candidate)) {
      queue.push(...candidate);
      continue;
    }
    const entries = Object.entries(candidate);
    for (const [key, value] of entries) {
      if (preferredKeys.has(String(key).toLowerCase())) queue.unshift(value);
    }
    for (const [key, value] of entries) {
      if (!preferredKeys.has(String(key).toLowerCase())) queue.push(value);
    }
  }
  return "";
}

function parseTradeBeyondRefreshToken(...rawValues) {
  const preferredKeys = new Set(["refreshtoken", "refresh_token"]);
  const queue = [...rawValues];
  const visited = new Set();
  while (queue.length) {
    const candidate = queue.shift();
    if (candidate === null || candidate === undefined) continue;
    if (typeof candidate === "string") {
      const text = candidate.replace(/^\uFEFF/, "").trim();
      if (/^[{[\"]/.test(text)) {
        try {
          queue.push(JSON.parse(text));
        } catch {
          // A non-JSON string is not accepted as a refresh token by itself.
        }
      }
      continue;
    }
    if (typeof candidate !== "object" || visited.has(candidate)) continue;
    visited.add(candidate);
    if (Array.isArray(candidate)) {
      queue.push(...candidate);
      continue;
    }
    const entries = Object.entries(candidate);
    for (const [key, value] of entries) {
      if (!preferredKeys.has(String(key).toLowerCase())) continue;
      const token = String(value || "").trim();
      if (token) return token;
    }
    for (const [key, value] of entries) {
      if (!preferredKeys.has(String(key).toLowerCase())) queue.push(value);
    }
  }
  return "";
}

function readTradeBeyondResponseHeader(response, name) {
  try {
    if (typeof response?.headers?.get === "function") {
      return String(response.headers.get(name) || "").trim();
    }
    const headers = response?.headers && typeof response.headers === "object"
      ? response.headers
      : {};
    const matchedKey = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
    return matchedKey ? String(headers[matchedKey] || "").trim() : "";
  } catch {
    return "";
  }
}

function describeTradeBeyondSwitchResponse(response, rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "").trim();
  const headerNames = [];
  try {
    if (typeof response?.headers?.forEach === "function") {
      response.headers.forEach((_value, key) => headerNames.push(String(key).toLowerCase()));
    } else if (response?.headers && typeof response.headers === "object") {
      headerNames.push(...Object.keys(response.headers).map((key) => key.toLowerCase()));
    }
  } catch {
    // Header names are diagnostic only.
  }
  let bodyType = text ? "text" : "empty";
  let bodyKeys = [];
  if (text) {
    try {
      const payload = JSON.parse(text);
      bodyType = Array.isArray(payload) ? "array" : typeof payload;
      if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        bodyKeys = Object.keys(payload).slice(0, 20);
      }
    } catch {
      // Non-JSON text is described only by type and length.
    }
  }
  return {
    bodyKeys,
    bodyLength: text.length,
    bodyType,
    contentType: readTradeBeyondResponseHeader(response, "content-type"),
    headerNames: Array.from(new Set(headerNames)).sort().slice(0, 30),
    status: Number(response?.status) || 0,
  };
}

function assertTradeBeyondResponseOk(response, action) {
  if (response?.status === 401 || response?.status === 403) {
    const error = new Error("TradeBeyond 请求令牌已失效。");
    error.code = "TRADEBEYOND_REQUEST_AUTH_EXPIRED";
    throw error;
  }
  if (response?.ok) return;
  const error = new Error(`${action}失败：HTTP ${Number(response?.status) || 0}。`);
  error.code = "TRADEBEYOND_REQUEST_HTTP_ERROR";
  error.statusCode = Number(response?.status) || 0;
  throw error;
}

function findNestedArray(payload, key) {
  const visited = new Set();
  const queue = [payload];
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current[key])) return current[key];
    for (const nested of Object.values(current)) {
      if (nested && typeof nested === "object") queue.push(nested);
    }
  }
  return [];
}

function findTradeBeyondViewColumns(payload) {
  const candidates = [];
  const visited = new Set();
  const queue = [payload];
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current.columns)) candidates.push(...current.columns);
    for (const nested of Object.values(current)) {
      if (nested && typeof nested === "object") queue.push(nested);
    }
  }
  return candidates.filter((item) => item && typeof item === "object");
}

function resolveTradeBeyondFilterField(columns, definition) {
  const labels = new Set(definition.labels.map(normalizeSemanticToken));
  const tokens = definition.semanticTokens.map(normalizeSemanticToken);
  const preferred = normalizeSemanticToken(definition.fallbackFieldId);
  const selected = columns.find((column) => (
    normalizeSemanticToken(column?.fieldId || column?.id) === preferred
  )) || columns.find((column) => (
    labels.has(normalizeSemanticToken(column?.name || column?.label || column?.displayName))
  )) || columns.find((column) => {
    const haystack = normalizeSemanticToken([
      column?.fieldId,
      column?.id,
      column?.name,
      column?.label,
      column?.esMapping,
    ].filter(Boolean).join(" "));
    return tokens.some((token) => haystack.includes(token));
  });
  return {
    fieldId: normalizeFilterFieldId(selected?.fieldId || selected?.id || definition.fallbackFieldId),
    label: String(selected?.name || selected?.label || definition.labels[0]).trim(),
    type: String(selected?.type || selected?.dataType || "Text").trim(),
  };
}

function normalizeFilterFieldId(value) {
  const fieldId = String(value || "").trim();
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(fieldId) ? fieldId : "";
}

function normalizeFilterDate(value) {
  const date = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "";
}

function normalizeFilterTextList(value) {
  const values = Array.isArray(value) ? value : [value];
  const seen = new Set();
  return values.map((item) => String(item?.name || item?.label || item || "")
    .replace(/[\r\n]/g, " ")
    .replace(/;\s*(?:,|\|\|)\s*;/g, " ")
    .replace(/\s+/g, " ")
    .trim())
    .filter((item) => item && !seen.has(item) && seen.add(item));
}

function normalizeSemanticToken(value) {
  return String(value || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function readInspectionReportPoNumbers(value) {
  const poValues = [];
  for (const [key, nested] of Object.entries(value || {})) {
    const normalizedKey = String(key || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
    if (
      normalizedKey === VPO_FILTER_FIELD.replace(/[^a-z0-9]/gi, "").toLowerCase()
      || normalizedKey.includes("custaggregate8")
      || ["vpo", "vpos", "pono", "ponumber", "purchaseorder", "purchaseorderno"].includes(normalizedKey)
    ) {
      poValues.push(nested);
    }
  }
  const numbers = [];
  const seen = new Set();
  const visit = (nested, depth = 0) => {
    if (depth > 5 || nested == null) return;
    if (Array.isArray(nested)) {
      nested.forEach((item) => visit(item, depth + 1));
      return;
    }
    if (typeof nested === "object") {
      Object.values(nested).forEach((item) => visit(item, depth + 1));
      return;
    }
    for (const match of String(nested).matchAll(/\b\d{5,24}\b/g)) {
      const poNumber = match[0];
      if (seen.has(poNumber)) continue;
      seen.add(poNumber);
      numbers.push(poNumber);
    }
  };
  poValues.forEach((nested) => visit(nested));
  return numbers;
}

function readInspectionReportDate(value) {
  for (const [key, nested] of Object.entries(value || {})) {
    const normalizedKey = String(key || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
    if (!["reportdate", "inspectreportdate", "inspectionreportdate"].includes(normalizedKey)) {
      continue;
    }
    const raw = String(nested || "").trim();
    const isoMatch = raw.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    const usMatch = raw.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
    if (usMatch) {
      return `${usMatch[3]}-${usMatch[1].padStart(2, "0")}-${usMatch[2].padStart(2, "0")}`;
    }
  }
  return "";
}

function readReportNumber(value) {
  for (const key of [
    "inspectReportNo",
    "inspectionReportNo",
    "reportNo",
    "refNo",
    "referenceNo",
    "documentNo",
  ]) {
    const candidate = String(value?.[key] || "").trim();
    if (/^QCR[A-Z0-9-]+$/i.test(candidate)) return candidate;
  }
  for (const nested of Object.values(value || {})) {
    if (typeof nested !== "string") continue;
    const match = nested.match(/\bQCR[A-Z0-9-]+\b/i);
    if (match) return match[0];
  }
  return "";
}

function readReportVersion(value) {
  for (const key of ["version", "docVersion", "currentVersion", "ver"]) {
    const parsed = Number(value?.[key]);
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  }
  for (const nested of Object.values(value || {})) {
    if (typeof nested !== "string") continue;
    const hrefMatch = nested.match(/\/document\/quality\/inspectReport\/[^/?#]+\/(\d+)/i);
    if (hrefMatch) return Number(hrefMatch[1]) || 0;
  }
  return 0;
}

function normalizeTradeBeyondOrigin(value) {
  const raw = String(value || TRADEBEYOND_ORIGIN).trim();
  const url = new URL(raw || TRADEBEYOND_ORIGIN);
  if (url.protocol !== "https:" || url.hostname !== "adidas.tradebeyond.com") {
    throw new Error("验货报告模块只允许访问 https://adidas.tradebeyond.com。");
  }
  return url.origin;
}

function navigationTimeout(config = {}) {
  const value = Number(config.navigationTimeoutMs);
  return Number.isFinite(value) ? Math.max(10000, value) : 45000;
}

function requestTimeout(config = {}) {
  const value = Number(config.inspectionReportRequestTimeoutMs);
  return Number.isFinite(value) ? Math.max(5000, value) : DEFAULT_REQUEST_TIMEOUT_MS;
}

function previewTimeout(config = {}) {
  const value = Number(config.inspectionReportPreviewTimeoutMs);
  return Number.isFinite(value) ? Math.max(15000, value) : DEFAULT_PREVIEW_TIMEOUT_MS;
}

function buildInspectionReportPdfFileName(poNumber, index) {
  const safePoNumber = sanitizeFileName(poNumber) || "PO";
  return index === 0 ? `${safePoNumber}.pdf` : `${safePoNumber}-${index}.pdf`;
}

export function resolveInspectionReportResultWorkbookSequence(runFolderName) {
  const match = String(runFolderName || "").trim().match(/-report-(\d+)$/i);
  if (!match) return 0;
  const sequence = Number(match[1]);
  return Number.isFinite(sequence) ? Math.max(0, Math.trunc(sequence)) : 0;
}

function normalizeReservedFilePath(filePath) {
  return path.resolve(String(filePath || "")).toLowerCase();
}

export async function resolveUnusedFilePath(
  downloadDirectory,
  requestedFileName,
  reservedFilePaths = new Set(),
) {
  const parsed = path.parse(requestedFileName);
  for (let index = 0; index < 1000; index += 1) {
    const fileName = index === 0
      ? requestedFileName
      : `${parsed.name}-${index}${parsed.ext || ".pdf"}`;
    const filePath = path.join(downloadDirectory, fileName);
    const reservationKey = normalizeReservedFilePath(filePath);
    if (reservedFilePaths.has(reservationKey)) continue;
    // Reserve synchronously before yielding to the filesystem check. Multiple
    // PDF workers can ask for the same PO filename in the same event-loop turn.
    reservedFilePaths.add(reservationKey);
    if (await pathExists(filePath)) continue;
    return filePath;
  }
  throw new Error(`无法在 ${downloadDirectory} 中创建唯一的文件名。`);
}

export async function validateInspectionReportPdfFile(filePath) {
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile() || fileStat.size < MIN_PDF_BYTES) return false;
    const handle = await open(filePath, "r");
    try {
      const header = Buffer.alloc(5);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      return bytesRead === header.length && header.toString("ascii") === "%PDF-";
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

export async function reconcileInspectionReportPdfFiles(groupResults = []) {
  const affectedGroups = [];
  const missingFilePaths = [];

  for (const groupResult of groupResults || []) {
    if (!Array.isArray(groupResult?.fileResults) || groupResult.fileResults.length === 0) continue;
    const validFileResults = [];
    const reportsToRetry = [];
    const knownPendingReports = new Set(
      (groupResult.pendingReports || []).map((item) => String(item?.reportNo || "").trim()),
    );

    for (const fileResult of groupResult.fileResults) {
      if (fileResult?.filePath && await validateInspectionReportPdfFile(fileResult.filePath)) {
        validFileResults.push(fileResult);
        continue;
      }
      missingFilePaths.push(String(fileResult?.filePath || ""));
      const reportNo = String(fileResult?.reportNo || "").trim();
      if (!reportNo || knownPendingReports.has(reportNo)) continue;
      knownPendingReports.add(reportNo);
      reportsToRetry.push({
        detailPreflightRecovered: true,
        prewarmDetailPage: true,
        reportNo,
        version: normalizeInspectionReportVersion(fileResult?.version),
      });
    }

    if (validFileResults.length === groupResult.fileResults.length) continue;
    groupResult.fileResults = validFileResults;
    groupResult.fileName = validFileResults[0]?.fileName || "";
    groupResult.filePath = validFileResults[0]?.filePath || "";
    groupResult.downloadSource = validFileResults[0]?.downloadSource || "";
    groupResult.pendingReports = [
      ...(Array.isArray(groupResult.pendingReports) ? groupResult.pendingReports : []),
      ...reportsToRetry,
    ];
    groupResult.ok = false;
    groupResult.retryPending = groupResult.pendingReports.length > 0;
    groupResult.renderExhausted = false;
    groupResult.error = reportsToRetry.length > 0
      ? `检测到 ${reportsToRetry.length} 份已记录 PDF 未完整落盘，已自动重新加入下载队列。`
      : "检测到已记录 PDF 未完整落盘，但缺少可恢复的报告编号。";
    affectedGroups.push(groupResult);
  }

  return {
    affectedGroups,
    missingCount: missingFilePaths.length,
    missingFilePaths,
  };
}

async function pathExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function sanitizeFileName(value) {
  return String(value || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[.\s]+$/g, "")
    .trim()
    .slice(0, 160);
}

function collectDownloadedFilePaths(groupResults) {
  const paths = [];
  for (const result of groupResults || []) {
    if (Array.isArray(result.fileResults)) {
      for (const file of result.fileResults) {
        if (file?.filePath) paths.push(file.filePath);
      }
    } else if (result.filePath) {
      paths.push(result.filePath);
    }
  }
  return Array.from(new Set(paths));
}

function buildFailedPoResult(group, poNumber, error) {
  const message = safeErrorMessage(error) || "验货报告下载失败。";
  return {
    no: group?.no || poNumber,
    poNumber,
    poNumbers: Array.isArray(group?.poNumbers) && group.poNumbers.length
      ? group.poNumbers
      : [poNumber],
    ok: false,
    error: message,
    noResults: Boolean(error?.noResults),
    reportNumbers: [],
    fileResults: [],
    attempts: [{
      error: message,
      noResults: Boolean(error?.noResults),
      ok: false,
      poNumber,
      step: "request-list-detail-and-headless-preview-print",
    }],
  };
}

function normalizeFailedPoResult(result) {
  return {
    no: result?.no || result?.poNumber || "",
    poNumber: result?.poNumber || result?.poNumbers?.[0] || "",
    poNumbers: result?.poNumbers || [],
    failedPoNumbers: result?.poNumbers || [],
    error: result?.error || "验货报告下载失败。",
    noResults: Boolean(result?.noResults),
    attempts: result?.attempts || [],
  };
}

function redactTradeBeyondQueryUrl(value) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}?${url.searchParams.toString()}`;
  } catch {
    return "";
  }
}

function safeJsonStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function safeErrorMessage(error) {
  return error instanceof Error ? error.message : String(error || "");
}

function setRunProgress(activeRun, patch) {
  if (!activeRun || typeof activeRun !== "object") return;
  activeRun.progress = {
    ...(activeRun.progress || {}),
    ...patch,
    runId: activeRun.runId,
    updatedAt: new Date().toISOString(),
  };
}
