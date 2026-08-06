import {
  createTaskCenterRequestRecorder,
  extractTaskCenterTasksFromLatestRequest,
  extractTaskCenterTasksFromRequestRecords,
  extractTicketOwnerRowsFromRequestRecords,
  fetchAllTaskCenterTasksFromRecordedRequest,
  summarizeTaskCenterRequestRecords,
} from "./request-first.mjs";
import {
  EXCLUDED_TASK_TYPE,
  extractTaskInfoFromText,
  extractTicketFieldsFromText,
  getTicketOwnerFieldPolicy,
  isEarlyHoldShipmentRequest,
  normalizeComparable,
  normalizeTicketPoItems,
  normalizeText,
  resolveTicketOwnerRow,
  resolveTicketOwnerRows,
} from "./ticket-fields.mjs";
import {
  buildTicketOwnerRowsFromTaskCenterTasks,
  isEarlyHoldShipmentProvideFeedbackTask,
  isReviewMainTicketResolutionTask,
  isSelectedTicketOwnerTaskTypeOption,
  isSupportedTicketOwnerTaskType,
  lookupTicketOwnerFields,
} from "./odata-lookups.mjs";
import {
  parseTaskListCountText,
  readTaskListCounts,
} from "./task-center-list.mjs";
import {
  emitDetailProgress,
  estimateTicketProgress,
  progressDetailsFromState,
  reportTicketOwnerProgress,
  showTicketOwnerProgress,
} from "./progress-overlay.mjs";
import {
  applyTicketOwnerExcelLookups,
  enrichTicketOwnerRowsWithExcelLookups,
} from "./excel-lookups.mjs";
import { isBrowserTargetClosedError } from "../../shared/browser-session-recovery.mjs";
import {
  claimTaskCenterCaseRowIfAvailable,
  findTaskCenterCaseActionControl,
} from "../sap-btp-login/task-center-case-action.mjs";

const TASK_CENTER_TILE_SELECTORS = [
  "#__tile32",
  "a[href*='taskcenter-display']",
  "text=/^Task Center$/",
];

const TASK_CENTER_INBOX_HASH = "taskcenter-display?sap-ui-app-id-hint=saas_approuter_com.sap.bpm.tc.inbox&/";

const TASK_CENTER_READY_SELECTORS = [
  "#application-taskcenter-display-component---worklist--taskDefinitionFilter-arrow",
  "#application-taskcenter-display-component---inboxTable--searchField-I",
  "[id$='taskDefinitionFilter-arrow']",
  "[id$='searchField-I']",
  "[id*='inboxTable']",
  "text=Task Type",
  "button:has-text(\"Go\")",
];

const TASK_ROW_SELECTOR = [
  "tr[role='row'][aria-level='1']",
  "[id*='inboxTable'] tr[role='row']",
  "[id*='inboxTable'] .sapMLIB",
  "tbody tr[role='row']",
  ".sapMListTblRow",
].join(", ");

const DEFAULT_BROWSER_PAGE_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_DETAIL_CONCURRENCY = 6;
const DEFAULT_DETAIL_PAGE_TIMEOUT_MS = DEFAULT_BROWSER_PAGE_TIMEOUT_MS;
const TASK_CENTER_TRANSIENT_ERROR_RETRY_DELAYS_MS = [0, 15000, 45000];
const TASK_CENTER_TRANSIENT_ERROR_READY_TIMEOUT_MS = 20000;

export async function collectTicketOwnerStatistics(page, options = {}) {
  page.__tosTicketOwnerProgressOverlayEnabled = options.showBrowserProgressOverlay !== false;
  const timeoutMs = normalizeBrowserPageTimeoutMs(options.navigationTimeoutMs, 45000);
  const maxTicketCount = normalizeTicketLimit(options.maxTicketCount);
  const excelLookups = options.excelLookups || null;
  const maxAttemptCount = normalizePositiveInteger(
    options.maxTicketAttemptCount,
    scaleTicketLimit(maxTicketCount, 8, 25)
  );
  const requestFirst = options.requestFirst !== false;
  const requestRecorder = requestFirst
    ? createTaskCenterRequestRecorder(page, {
        maxRecords: options.diagnoseOnly ? 320 : 180,
      })
    : null;

  let requestDiagnostics = null;
  try {
    await reportTicketOwnerProgress(page, options, {
      phase: "opening",
      message: "正在打开 SAP Task Center",
      percent: 6,
    });
    await openTaskCenter(page, timeoutMs);
    await reportTicketOwnerProgress(page, options, {
      phase: "filtering",
      message: "正在筛选任务类型",
      percent: 10,
    });
    const selectedTaskTypes = await configureTicketOwnerTaskTypeFilter(page, timeoutMs);
    await reportTicketOwnerProgress(page, options, {
      phase: "queue",
      message: "正在读取工单列表",
      percent: 16,
    });
    await pageWait(page, 1200);
    const taskListCounts = await readTaskListCounts(page);
    let hydratedTaskCenterTasks = [];
    if (requestFirst && taskListCounts.filteredCount > 0) {
      await reportTicketOwnerProgress(page, options, {
        phase: "queue",
        message: `筛选后共有 ${taskListCounts.filteredCount} 个工单，正在补充读取列表请求`,
        percent: 17,
        filteredTotalCount: taskListCounts.filteredCount,
        taskCenterTotalCount: taskListCounts.totalCount,
      });
      hydratedTaskCenterTasks = await hydrateTaskCenterTaskRequests(page, requestRecorder, {
        targetCount: taskListCounts.filteredCount,
        maxAttemptCount,
        onDirectProgress: async ({ count, target }) => {
          await reportTicketOwnerProgress(page, options, {
            phase: "queue",
            message: `已通过 Task Center 列表接口读取 ${count}/${target} 个工单`,
            percent: count >= target ? 19 : 18,
            filteredTotalCount: target,
            taskCenterTotalCount: taskListCounts.totalCount,
          });
        },
      });
    }

    const requestRows = requestFirst
      ? extractCompleteRowsFromRequestRecords(requestRecorder.records, maxTicketCount)
      : [];
    const requestCandidates = requestFirst
      ? extractTicketOwnerRowsFromRequestRecords(requestRecorder.records)
      : [];
    const taskCenterTasks = requestFirst
      ? mergeTaskCenterTasks(
          hydratedTaskCenterTasks,
          extractTaskCenterTasksFromLatestRequest(requestRecorder.records)
        )
      : hydratedTaskCenterTasks;
    assertFilteredTaskCoverage(taskListCounts, taskCenterTasks);
    const expectedTicketCount = estimateExpectedTicketCount(taskCenterTasks, maxTicketCount);
    const appSourceDiagnostics = options.diagnoseOnly && options.diagnoseAppSources
      ? await inspectBusinessAppSources(page)
      : [];
    const odataLookup = requestFirst && !options.diagnoseSkipODataLookup
      ? await buildTicketOwnerRowsFromTaskCenterTasks(page, taskCenterTasks, {
        maxTicketCount,
        maxTaskLookupCount: maxAttemptCount,
        expectedTicketCount,
        filteredTotalCount: taskListCounts.filteredCount,
        taskCenterTotalCount: taskListCounts.totalCount,
        requestLookupConcurrency: options.requestLookupConcurrency,
        reportProgress: async (progress) => {
          await reportTicketOwnerProgress(page, options, progress);
        },
        workflowTaskOnly: options.diagnoseWorkflowTaskOnly === true,
      })
      : null;
    const candidateCoverage = assertCandidateTaskCoverage(taskListCounts, taskCenterTasks, odataLookup);

    let uiLinkDiagnostics = [];
    if (options.diagnoseOnly && options.diagnoseOpenUiLinks) {
      uiLinkDiagnostics = await inspectTaskUiLinks(page, requestRecorder.records, options, timeoutMs);
    }

    if (options.diagnoseOnly) {
      requestDiagnostics = requestRecorder.summarize();
      return {
        ok: true,
        diagnoseOnly: true,
        rowCount: 0,
        failedTicketCount: 0,
        attemptedTicketCount: 0,
        selectedTaskTypes,
        rows: [],
        ticketResults: [],
        failedTickets: [],
        requestFirst: requestDiagnostics,
        odataLookup,
        candidateCoverage,
        uiLinkDiagnostics,
        appSourceDiagnostics,
        requestCandidates: requestCandidates.slice(0, 30),
        finalTaskCenterUrl: page.url(),
        message: `诊断模式已捕获 ${requestDiagnostics.recordCount} 条相关请求，识别 ${requestDiagnostics.candidateCount} 个候选 ticket。`,
      };
    }

    const hasODataRows = Boolean(odataLookup?.rows?.length);
    const shouldCollectAllDetailTasks = options.detailFirst === true
      || (options.detailFirst !== false && !hasODataRows);
    const routedDetailTasks = Array.isArray(odataLookup?.detailTasks)
      ? odataLookup.detailTasks
      : taskCenterTasks.filter((task) => isHandleRequestTask(task));
    const detailTaskCenterTasks = (shouldCollectAllDetailTasks
      ? taskCenterTasks
      : routedDetailTasks)
      .filter((task) => isTicketOwnerDetailPageFallbackCandidate(task));
    const detailFirstCollection = detailTaskCenterTasks.length > 0
      ? await collectTicketOwnerRowsFromDetailPages(page, detailTaskCenterTasks, {
        ...options,
        maxTicketCount,
        maxAttemptCount,
        sampleAcrossBranches: options.sampleAcrossBranches === true,
        timeoutMs,
        excelLookups,
        filteredTotalCount: taskListCounts.filteredCount,
        taskCenterTotalCount: taskListCounts.totalCount,
        discoveredTaskCount: taskCenterTasks.length,
      })
      : null;

    if (shouldCollectAllDetailTasks && detailFirstCollection?.rows?.length > 0) {
      await reportTicketOwnerProgress(page, options, {
        phase: "export",
        message: "正在生成 Excel",
        percent: 96,
        totalCount: Math.min(maxTicketCount, detailFirstCollection.rows.length),
        completedCount: detailFirstCollection.rows.length,
        successCount: detailFirstCollection.rows.length,
        failedCount: 0,
        attemptedCount: detailFirstCollection.attemptedTicketCount,
        diagnosticFailedCount: detailFirstCollection.failedTickets.length,
      });
      requestDiagnostics = requestRecorder.summarize();
      return {
        ok: true,
        rowCount: detailFirstCollection.rows.length,
        failedTicketCount: 0,
        attemptedTicketCount: detailFirstCollection.attemptedTicketCount,
        selectedTaskTypes,
        rows: detailFirstCollection.rows,
        ticketResults: detailFirstCollection.ticketResults,
        failedTickets: [],
        requestFirst: requestDiagnostics,
        odataLookup,
        candidateCoverage,
        detailFirst: detailFirstCollection,
        excelLookup: excelLookups?.summary || null,
        finalTaskCenterUrl: page.url(),
        message: withIgnoredTaskMessage(
          `已按 ticket 详情页 A/B/C/D/F/G/H 规则生成 ${detailFirstCollection.rows.length} 条 Ticket ownership 记录。`,
          candidateCoverage
        ),
      };
    }

    const odataRows = odataLookup?.rows || [];
    const detailRows = shouldCollectAllDetailTasks
      ? []
      : (detailFirstCollection?.rows || []);
    const combinedRows = mergeTicketOwnerRows(odataRows, detailRows);
    if (combinedRows.length > 0) {
      const odataFailedTickets = odataLookup?.failedTickets || [];
      const detailFailedTickets = shouldCollectAllDetailTasks
        ? []
        : (detailFirstCollection?.failedTickets || []);
      const combinedFailedTickets = [...odataFailedTickets, ...detailFailedTickets];
      const coverageTasks = resolvePlannedTaskCoverage(taskCenterTasks, odataLookup);
      const attemptedTicketCount = (odataLookup?.attemptedTicketCount
        ?? (odataRows.length + odataFailedTickets.length))
        + (shouldCollectAllDetailTasks ? 0 : (detailFirstCollection?.attemptedTicketCount || 0));
      assertHandleRequestCoverage(coverageTasks, combinedRows, combinedFailedTickets);
      assertProceedWithRequestCoverage(coverageTasks, combinedRows, combinedFailedTickets);
      assertUpdateSystemAndProceedWithRequestCoverage(coverageTasks, combinedRows, combinedFailedTickets);
      assertProvideInformationCoverage(coverageTasks, combinedRows, combinedFailedTickets);
      await reportTicketOwnerProgress(page, options, {
        phase: "export",
        message: "正在生成 Excel",
        percent: 96,
        totalCount: Math.min(expectedTicketCount, combinedRows.length + combinedFailedTickets.length),
        completedCount: combinedRows.length,
        successCount: combinedRows.length,
        failedCount: combinedFailedTickets.length,
        attemptedCount: attemptedTicketCount,
      });
      requestDiagnostics = requestRecorder?.summarize?.() || summarizeTaskCenterRequestRecords([]);
      return {
        ok: true,
        rowCount: combinedRows.length,
        failedTicketCount: combinedFailedTickets.length,
        attemptedTicketCount,
        selectedTaskTypes,
        rows: enrichTicketOwnerRowsWithExcelLookups(combinedRows, excelLookups),
        ticketResults: [
          ...(odataLookup?.ticketResults || []),
          ...(shouldCollectAllDetailTasks ? [] : (detailFirstCollection?.ticketResults || [])),
        ],
        failedTickets: combinedFailedTickets,
        requestFirst: requestDiagnostics,
        odataLookup,
        candidateCoverage,
        detailFirst: detailFirstCollection,
        excelLookup: excelLookups?.summary || null,
        finalTaskCenterUrl: page.url(),
        message: withIgnoredTaskMessage(detailRows.length > 0
          ? `已统一采集 A/B/C/D/F/G/H 七类工单并生成 ${combinedRows.length} 条 Ticket ownership 记录。`
          : `已通过 Task Center + OData 请求生成 ${combinedRows.length} 条 Ticket ownership 记录。`, candidateCoverage),
      };
    }

    if (requestRows.length > 0) {
      await reportTicketOwnerProgress(page, options, {
        phase: "export",
        message: "正在生成 Excel",
        percent: 96,
        totalCount: maxTicketCount,
        completedCount: requestRows.length,
        successCount: requestRows.length,
        failedCount: 0,
      });
      requestDiagnostics = requestRecorder.summarize();
      return {
        ok: true,
        rowCount: requestRows.length,
        failedTicketCount: 0,
        attemptedTicketCount: requestRows.length,
        selectedTaskTypes,
        rows: enrichTicketOwnerRowsWithExcelLookups(requestRows, excelLookups),
        ticketResults: requestRows.map((row, index) => ({
          ok: true,
          requestFirst: true,
          taskKey: `request-first-${index + 1}`,
          branchId: row.branchId,
          caseNumber: row["Case Number"],
          taskType: row["Task Type"],
          request: row.Request,
          poNumber: row["PO Number"],
          workingNumber: row["Working Number"],
          warnings: [],
        })),
        failedTickets: [],
        requestFirst: requestDiagnostics,
        candidateCoverage,
        excelLookup: excelLookups?.summary || null,
        finalTaskCenterUrl: page.url(),
        message: withIgnoredTaskMessage(
          `已通过请求优先模式生成 ${requestRows.length} 条 Ticket ownership 记录。`,
          candidateCoverage
        ),
      };
    }

    const taskCenterUrl = page.url();

    const rows = [];
    const ticketResults = [];
    const failedTickets = [];
    const processedKeys = new Set();
    let exhaustedVisibleRows = false;

    while (processedKeys.size < Math.min(maxTicketCount, maxAttemptCount)) {
      const visibleTasks = await collectVisibleTaskRows(page, maxAttemptCount * 2);
      const nextTask = visibleTasks.find((task) => {
        if (!isTicketOwnerDetailPageFallbackCandidate(task)) {
          return false;
        }
        return !processedKeys.has(buildTaskKey(task));
      });

      if (!nextTask) {
        if (exhaustedVisibleRows) {
          break;
        }
        exhaustedVisibleRows = true;
        const scrolled = await scrollTaskCenterRows(page);
        if (!scrolled) {
          break;
        }
        await pageWait(page, 700);
        continue;
      }

      exhaustedVisibleRows = false;
      const taskKey = buildTaskKey(nextTask);
      processedKeys.add(taskKey);

      try {
        await showTicketOwnerProgress(
          page,
          `正在打开第 ${processedKeys.size} 个工单`,
          estimateTicketProgress(rows.length, maxTicketCount)
        );
        const selected = await focusTaskRow(page, nextTask);
        if (!selected) {
          throw new Error(`没有找到可点击的 Task Center 行：${summarizeTask(nextTask)}`);
        }

        await showTicketOwnerProgress(
          page,
          "正在认领并打开详情页",
          estimateTicketProgress(rows.length, maxTicketCount) + 2
        );
        const claim = await claimTaskIfAvailable(page);
        const openInApp = await openSelectedTaskInApp(page, timeoutMs);
        if (openInApp?.appPage) {
          openInApp.appPage.__tosTicketOwnerProgressOverlayEnabled = options.showBrowserProgressOverlay !== false;
        }
        await showTicketOwnerProgress(
          openInApp.appPage,
          "正在采集 A/B/C/D/F/G/H 字段",
          estimateTicketProgress(rows.length, maxTicketCount) + 4
        );
        const detail = await readTicketDetail(openInApp.appPage, nextTask, timeoutMs, openInApp.detailFrame);
        const resolved = await resolveOwnerRowsFromDetailPage(openInApp.appPage, nextTask, detail, { excelLookups });
        const ownerRows = resolved.rows;
        if (ownerRows.some((ownerRow) => ownerRow.branchId === "UNKNOWN")) {
          throw new Error(`当前 ticket 不属于 A/B/C/D/F/G/H 类型：${summarizeTask(nextTask)}`);
        }
        const incompleteRows = ownerRows
          .map((ownerRow) => ({
            ownerRow,
            missingRequiredFields: collectMissingRequiredOwnerFields(ownerRow),
          }))
          .filter((item) => item.missingRequiredFields.length > 0);
        if (incompleteRows.length > 0) {
          throw new Error(
            `ticket 明细存在 ${incompleteRows.length} 个 PO 行缺少关键字段：` +
            `${[...new Set(incompleteRows.flatMap((item) => item.missingRequiredFields))].join(", ")}。` +
            `当前页面片段：${detail.rawTextSnippet.slice(0, 500)}`
          );
        }

        rows.push(...ownerRows);
        await showTicketOwnerProgress(
          page,
          `已完成 ${rows.length} 条，正在继续下一条`,
          estimateTicketProgress(rows.length, maxTicketCount)
        );
        ticketResults.push(...ownerRows.map((ownerRow) => ({
            ok: true,
            taskKey: `${taskKey}|${ownerRow["PO Number"]}`,
            branchId: ownerRow.branchId,
            caseNumber: ownerRow["Case Number"],
            taskType: ownerRow["Task Type"],
            request: ownerRow.Request,
            poNumber: ownerRow["PO Number"],
            workingNumber: ownerRow["Working Number"],
            warnings: ownerRow.warnings,
            claim,
            openInApp: openInApp.summary,
            detailTextSnippet: detail.rawTextSnippet,
            lookupAttempts: resolved.lookup?.attempts || [],
          })));

        await restoreTaskCenter(page, openInApp, taskCenterUrl, timeoutMs);
      } catch (error) {
        if (isTicketOwnerBrowserInterruption(error, page)) {
          throw error;
        }
        const message = error?.message || "ticket 采集失败。";
        failedTickets.push({
          ok: false,
          taskKey,
          caseNumber: nextTask.caseNumber,
          taskType: nextTask.taskType,
          request: nextTask.request,
          rowTextSnippet: normalizeText(nextTask.text).slice(0, 300),
          message,
        });
        await recoverTaskCenter(page, taskCenterUrl, timeoutMs);
      }
    }

    requestDiagnostics = requestRecorder?.summarize?.() || summarizeTaskCenterRequestRecords([]);
      await showTicketOwnerProgress(
        page,
        rows.length > 0
          ? "正在生成 Excel"
          : "没有采集到可导出的 ticket，正在整理诊断信息...",
        96
      );

    return {
      ok: rows.length > 0,
      rowCount: rows.length,
      failedTicketCount: failedTickets.length,
      attemptedTicketCount: processedKeys.size,
      selectedTaskTypes,
      rows,
      ticketResults,
      failedTickets,
      requestFirst: requestDiagnostics,
      candidateCoverage,
      excelLookup: excelLookups?.summary || null,
      finalTaskCenterUrl: page.url(),
      message: withIgnoredTaskMessage(rows.length > 0
        ? `已生成 ${rows.length} 条 Ticket ownership 记录。`
        : failedTickets.length > 0
          ? `已尝试 ${failedTickets.length} 条 ticket，但都缺少生成 Ticket ownership 所需的关键字段。`
          : "没有采集到可生成 Ticket ownership 的 ticket。", candidateCoverage),
    };
  } catch (error) {
    await reportTicketOwnerProgress(page, options, {
      phase: "failed",
      message: `自动化已停止：${error?.message || "Task Center 采集失败"}`,
      percent: 100,
    }).catch(() => {});
    throw error;
  } finally {
    requestRecorder?.stop?.();
  }
}

function extractCompleteRowsFromRequestRecords(records, maxTicketCount) {
  const rows = extractTicketOwnerRowsFromRequestRecords(records)
    .filter((candidate) => (
      candidate.missingFields.length === 0
      && candidate.row?.branchId !== "UNKNOWN"
      && !(
        normalizeComparable(candidate.row?.["Task Type"]).includes("provide feedback")
        && isEarlyHoldShipmentRequest(candidate.row?.Request)
      )
    ))
    .map((candidate) => candidate.row);
  const allowedTasks = new Set();
  for (const row of rows) {
    const key = [
      normalizeComparable(row?.["Case Number"]),
      normalizeComparable(row?.["Task Type"]),
    ].join("|");
    if (allowedTasks.has(key)) {
      continue;
    }
    if (allowedTasks.size >= maxTicketCount) {
      break;
    }
    allowedTasks.add(key);
  }
  return rows.filter((row) => allowedTasks.has([
    normalizeComparable(row?.["Case Number"]),
    normalizeComparable(row?.["Task Type"]),
  ].join("|")));
}

async function inspectTaskUiLinks(page, records, options, timeoutMs) {
  const maxLinks = normalizePositiveInteger(options.diagnoseUiLinkCount, 3);
  const tasks = pickDiagnosticUiLinkTasks(
    extractTaskCenterTasksFromRequestRecords(records)
      .filter((task) => task.uiLink && isTicketOwnerCandidate(task)),
    maxLinks
  );
  const inspected = [];

  for (const task of tasks) {
    const appPage = await page.context().newPage();
    try {
      await appPage.goto(task.uiLink, {
        waitUntil: "domcontentloaded",
        timeout: Math.max(timeoutMs, 60000),
      });
      await showTicketOwnerProgress(
        appPage,
        `正在诊断 Ticket 详情页 ${task.caseNumber || ""}`.trim(),
        18,
        {
          phase: "diagnose-detail-page",
          currentTickets: [task.caseNumber].filter(Boolean),
        }
      );
      await appPage.waitForLoadState("networkidle", { timeout: normalizeBrowserPageTimeoutMs(timeoutMs) }).catch(() => {});
      await pageWait(appPage, Number(options.diagnoseUiLinkWaitMs || 2500));
      const sectionClicks = await clickDiagnosticSections(appPage);

      inspected.push({
        ok: true,
        caseNumber: task.caseNumber,
        taskType: task.taskType,
        status: task.status,
        uiLink: task.uiLink,
        finalUrl: appPage.url(),
        title: await safeTitle(appPage),
        sectionClicks,
        bodyTextSnippet: normalizeText(await readAllBodyText(appPage).catch(() => "")).slice(0, 1200),
      });
    } catch (error) {
      inspected.push({
        ok: false,
        caseNumber: task.caseNumber,
        taskType: task.taskType,
        status: task.status,
        uiLink: task.uiLink,
        finalUrl: appPage.url(),
        title: await safeTitle(appPage),
        message: error?.message || "uiLink diagnostic failed",
      });
    } finally {
      await appPage.close().catch(() => {});
      await page.bringToFront().catch(() => {});
    }
  }

  return inspected;
}

function pickDiagnosticUiLinkTasks(tasks, maxLinks) {
  const picked = [];
  const preferred = [
    "provide feedback",
    "review main ticket resolution",
    "review sub-ticket resolution",
    "handle request",
    "update system and proceed with request",
    "proceed with request",
  ];

  for (const taskType of preferred) {
    const task = tasks.find((item) => normalizeComparable(item.taskType).includes(taskType));
    if (task && !picked.includes(task)) {
      picked.push(task);
    }
    if (picked.length >= maxLinks) {
      return picked;
    }
  }

  for (const task of tasks) {
    if (!picked.includes(task)) {
      picked.push(task);
    }
    if (picked.length >= maxLinks) {
      break;
    }
  }

  return picked;
}

async function clickDiagnosticSections(page) {
  const labels = [
    "Release",
    "Unrelease",
    "Factory Price",
    "PO Information",
    "Customer Information",
    "Product Information",
    "Information",
  ];
  const results = [];

  for (const label of labels) {
    const clicked = await clickFirstVisibleText(page, label);
    if (clicked) {
      await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
      await pageWait(page, 800);
    }
    results.push({ label, clicked });
  }

  return results;
}

async function inspectBusinessAppSources(page) {
  const appRoots = [
    "/zscpoadecfs.comadidasproductsupplyzscpoadecfs/",
    "/zscmnggtstkfs.comadidasproductsupplyzscmnggtstkfs/",
  ];
  const sourceFiles = [
    "Component-preload.js",
    "Component.js",
    "manifest.json",
  ];
  const needles = [
    "workingNumber",
    "_RequestID",
    "RequestID",
    "userTaskId",
    "currentStepCode",
    "getCurrentTaskSettings",
    "currentTaskSettings",
    "startupParameters",
    "CustomAttribute",
    "customAttributes",
    "PurchaseOrders",
    "PurchaseOrderItems",
    "ProcessRequests_Head",
    "ProcessRequests_Items",
    "ProcessRequests_Details_AggregationTree",
    "MainAndSubProcessRequestItems",
    "DetailsWithSingleItem",
    "read(",
    ".bind",
    "bindList",
  ];
  const diagnostics = [];

  for (const root of appRoots) {
    for (const file of sourceFiles) {
      const path = `${root}${file}`;
      const source = await fetchTextFromPage(page, path);
      diagnostics.push({
        path,
        ok: source.ok,
        status: source.status,
        length: source.text.length,
        error: source.error || "",
        hits: collectSourceHits(source.text, needles),
      });
    }
  }

  return diagnostics;
}

async function fetchTextFromPage(page, path) {
  return page.evaluate(async (path) => {
    const url = new URL(path, window.location.origin);
    const response = await fetch(url.toString(), {
      method: "GET",
      credentials: "include",
      headers: {
        accept: "text/javascript, application/javascript, application/json, text/plain, */*",
      },
    });
    const text = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      text: text.slice(0, 1200000),
    };
  }, path).catch((error) => ({
    ok: false,
    status: 0,
    text: "",
    error: error?.message || "fetch failed",
  }));
}

function collectSourceHits(source, needles) {
  const text = String(source || "");
  const hits = [];
  for (const needle of needles) {
    let index = text.indexOf(needle);
    let count = 0;
    while (index >= 0 && count < 5) {
      hits.push({
        needle,
        index,
        snippet: normalizeText(text.slice(Math.max(0, index - 360), index + 780)),
      });
      index = text.indexOf(needle, index + needle.length);
      count += 1;
    }
  }
  return hits;
}

export async function openTaskCenter(page, timeoutMs) {
  if (page.isClosed?.()) {
    throw new Error("Target page was closed while opening Task Center.");
  }
  if (page.url().includes("taskcenter-display")) {
    if (isTaskCenterDetailUrl(page.url())) {
      return false;
    }
    await normalizeTaskCenterInboxRoute(page, timeoutMs);
    await waitForTaskCenterReady(page, timeoutMs);
    return;
  }

  const targetUrl = buildTaskCenterUrl(page.url());
  if (targetUrl) {
    await navigateToTaskCenterRoute(page, targetUrl, timeoutMs);
  } else {
    await waitForAny(page, TASK_CENTER_TILE_SELECTORS, timeoutMs);
    const clicked = await clickTaskCenterTile(page);
    if (!clicked) {
      await clickFirstVisible(page, TASK_CENTER_TILE_SELECTORS);
    }
  }
  await waitFor(async () => {
    return (
      await isTaskCenterTransientErrorPage(page) ||
      page.url().includes("taskcenter-display") ||
      await anyVisible(page, TASK_CENTER_READY_SELECTORS)
    );
  }, timeoutMs, 250);
  await waitForTaskCenterReady(page, timeoutMs);
}

export function buildTaskCenterUrl(currentUrl) {
  try {
    const url = new URL(currentUrl);
    if (!url.origin || !url.pathname.includes("/site")) {
      return "";
    }
    url.searchParams.delete("sap-ushell-config");
    url.hash = TASK_CENTER_INBOX_HASH;
    return normalizeTaskCenterUrl(url.toString());
  } catch (_error) {
    return "";
  }
}

async function normalizeTaskCenterInboxRoute(page, timeoutMs) {
  const currentUrl = page.url();
  const parsedUrl = parseUrl(currentUrl);
  const normalizedUrl = normalizeTaskCenterUrl(currentUrl);
  if (
    !currentUrl.includes("taskcenter-display") ||
    isTaskCenterDetailUrl(currentUrl) ||
    (
      currentUrl.includes("&/") &&
      currentUrl === normalizedUrl &&
      parsedUrl?.searchParams?.get("sap-ushell-config") !== "lean"
    )
  ) {
    return false;
  }

  const targetUrl = buildTaskCenterUrl(currentUrl);
  if (!targetUrl || targetUrl === currentUrl) {
    return false;
  }

  await page.goto(targetUrl, {
    waitUntil: "domcontentloaded",
    timeout: normalizeBrowserPageTimeoutMs(timeoutMs),
  });
  await pageWait(page, 1200);
  return true;
}

function normalizeTaskCenterUrl(value) {
  return String(value || "").replace(/&\/(?:&\/)+/g, "&/");
}

function parseUrl(value) {
  try {
    return new URL(value);
  } catch (_error) {
    return null;
  }
}

async function clickTaskCenterTile(page) {
  for (const target of listTargets(page)) {
    const clicked = await target.evaluate(() => {
      const isTosOverlay = (element) => Boolean(element?.closest?.(
        "#tos-ticket-owner-progress, #tos-browser-automation-status-badge, [data-tos-ticket-owner-progress='true']"
      ));
      const textOf = (element) => String(element?.innerText || element?.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      const candidates = [
        ...document.querySelectorAll("#__tile32, a[href*='taskcenter-display'], [role='button'], .sapMGT, .sapMGenericTile"),
      ];
      const tile = candidates.find((element) => {
        if (!element || isTosOverlay(element)) {
          return false;
        }
        const text = textOf(element);
        return /\bTask Center\b/i.test(text);
      });
      if (!tile) {
        return false;
      }
      tile.scrollIntoView({ block: "center", inline: "center" });
      tile.click();
      return true;
    }).catch(() => false);
    if (clicked) {
      return true;
    }
  }
  return false;
}

export async function waitForTaskCenterReady(page, timeoutMs) {
  await normalizeTaskCenterInboxRoute(page, timeoutMs).catch(() => false);

  let detectedState = "";
  await waitFor(async () => {
    if (await isTaskCenterTransientErrorPage(page)) {
      detectedState = "transient-error";
      return true;
    }
    if (await isTaskCenterReadyNow(page)) {
      detectedState = "ready";
      return true;
    }
    return false;
  }, normalizeBrowserPageTimeoutMs(timeoutMs, 45000), 500)
    .catch((error) => {
      if (isTicketOwnerBrowserInterruption(error, page)) {
        throw error;
      }
    });

  if (detectedState === "ready") {
    await pageWait(page, 400);
    return;
  }

  if (detectedState === "transient-error") {
    const recovered = await recoverTaskCenterTransientError(page, timeoutMs);
    if (recovered) {
      await pageWait(page, 600);
      return;
    }
    throw new Error(
      `SAP Task Center 显示临时错误页，自动刷新 ${TASK_CENTER_TRANSIENT_ERROR_RETRY_DELAYS_MS.length} 次后仍未恢复。` +
      "请稍后重试；如果本批次已有完成记录，请使用断点续跑继续未完成项。"
    );
  }

  const debug = await collectPageDebug(page);
  if (isTaskCenterShellOnly(debug)) {
    const recovered = await recoverTaskCenterReadyFromShell(page, timeoutMs);

    if (recovered) {
      await pageWait(page, 600);
      return;
    }
    const finalDebug = await collectPageDebug(page).catch(() => debug);
    throw new Error(`Task Center 页面长时间停留在 SAP 外壳，没有加载出工单列表，无法开始采集。Debug: ${JSON.stringify(finalDebug)}`);
  }
  throw new Error(`Task Center 页面没有就绪，无法开始采集。Debug: ${JSON.stringify(debug)}`);
}

async function isTaskCenterReadyNow(page) {
  return (
    await anyVisible(page, TASK_CENTER_READY_SELECTORS) ||
    await isTaskCenterSurfaceReady(page)
  );
}

export function isTaskCenterTransientErrorText(value) {
  const text = normalizeComparable(value);
  const hasEnglishErrorHeading = text.includes("an error has occurred");
  const asksForEnglishRefresh = text.includes("refresh the page") && text.includes("few minutes");
  const mentionsEnglishSapSupport = text.includes("sap support");
  const hasChineseErrorHeading = text.includes("出现错误");
  const asksForChineseRefresh = text.includes("刷新页面") && text.includes("几分钟");
  const mentionsChineseSapSupport = text.includes("sap 支持") || text.includes("sap支持");
  return (
    hasEnglishErrorHeading && (asksForEnglishRefresh || mentionsEnglishSapSupport)
  ) || (
    hasChineseErrorHeading && (asksForChineseRefresh || mentionsChineseSapSupport)
  );
}

async function isTaskCenterTransientErrorPage(page) {
  const currentUrl = String(page.url?.() || "");
  if (!currentUrl.includes("/site")) {
    return false;
  }
  const bodyText = await readAllBodyText(page).catch(() => "");
  return isTaskCenterTransientErrorText(bodyText);
}

export async function recoverTaskCenterTransientError(page, timeoutMs, options = {}) {
  const retryDelaysMs = Array.isArray(options.retryDelaysMs) && options.retryDelaysMs.length > 0
    ? options.retryDelaysMs.map((value) => Math.max(0, Number(value) || 0))
    : TASK_CENTER_TRANSIENT_ERROR_RETRY_DELAYS_MS;
  const readyTimeoutMs = Math.max(
    1,
    Number(options.readyTimeoutMs) || Math.min(
      TASK_CENTER_TRANSIENT_ERROR_READY_TIMEOUT_MS,
      normalizeBrowserPageTimeoutMs(timeoutMs)
    )
  );
  const pollIntervalMs = Math.max(1, Number(options.pollIntervalMs) || 500);
  const navigationTimeoutMs = normalizeBrowserPageTimeoutMs(timeoutMs);
  const targetUrl = buildTaskCenterUrl(page.url());

  for (let index = 0; index < retryDelaysMs.length; index += 1) {
    if (page.isClosed?.()) {
      throw new Error("浏览器页面已关闭，无法恢复 SAP Task Center。");
    }

    await showTicketOwnerProgress(
      page,
      `SAP Task Center 暂时异常，正在刷新恢复（${index + 1}/${retryDelaysMs.length}）`,
      8
    ).catch(() => {});
    await pageWait(page, retryDelaysMs[index]);

    if (index === 1 && targetUrl) {
      await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: navigationTimeoutMs,
      }).catch(() => {});
    } else {
      await page.reload({
        waitUntil: index === retryDelaysMs.length - 1 ? "load" : "domcontentloaded",
        timeout: navigationTimeoutMs,
      }).catch(() => {});
    }

    await pageWait(page, 1200);
    const recovered = await waitFor(async () => {
      if (await isTaskCenterTransientErrorPage(page)) {
        return false;
      }
      return await isTaskCenterReadyNow(page);
    }, readyTimeoutMs, pollIntervalMs)
      .then(() => true)
      .catch(() => false);
    if (recovered) {
      return true;
    }
  }

  return false;
}

async function recoverTaskCenterReadyFromShell(page, timeoutMs) {
  const targetUrl = buildTaskCenterUrl(page.url());
  const attempts = [
    async () => {
      if (!targetUrl) return false;
      await page.goto(targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: normalizeBrowserPageTimeoutMs(timeoutMs),
      }).catch(() => {});
      return true;
    },
    async () => {
      await page.reload({
        waitUntil: "domcontentloaded",
        timeout: normalizeBrowserPageTimeoutMs(timeoutMs),
      }).catch(() => {});
      return true;
    },
    async () => {
      if (!targetUrl) return false;
      await page.goto(targetUrl, {
        waitUntil: "load",
        timeout: normalizeBrowserPageTimeoutMs(timeoutMs),
      }).catch(() => {});
      return true;
    },
  ];

  for (const attempt of attempts) {
    await attempt();
    await pageWait(page, 1500);
    const recovered = await waitFor(async () => {
      return (
        await anyVisible(page, TASK_CENTER_READY_SELECTORS) ||
        await isTaskCenterSurfaceReady(page)
      );
    }, normalizeBrowserPageTimeoutMs(timeoutMs), 500)
      .then(() => true)
      .catch(() => false);
    if (recovered) {
      return true;
    }
  }
  return false;
}

function isTaskCenterShellOnly(debug) {
  const url = String(debug?.url || "");
  const title = normalizeComparable(debug?.title || "");
  const bodyText = normalizeText(debug?.bodyTextSnippet || "");
  const comparableBody = normalizeComparable(bodyText);
  if (!url.includes("taskcenter-display") || !title.includes("task center")) {
    return false;
  }
  if (!comparableBody.includes("task center")) {
    return false;
  }
  return !(
    comparableBody.includes("task type") ||
    comparableBody.includes("adapt filters") ||
    comparableBody.includes("claim") ||
    comparableBody.includes("release") ||
    /\bTasks\s*\(/i.test(bodyText)
  );
}

async function configureTicketOwnerTaskTypeFilter(page, timeoutMs) {
  await openTaskTypePopup(page, timeoutMs);
  const optionTexts = await collectTaskTypeOptionTexts(page);
  if (!optionTexts.length) {
    const debug = await collectPageDebug(page);
    throw new Error(`Task Type 下拉选项没有加载出来。Debug: ${JSON.stringify(debug)}`);
  }

  const selectedTaskTypes = [];
  for (const optionText of optionTexts) {
    if (isSelectAllOption(optionText)) {
      continue;
    }

    const shouldSelect = isSelectedTicketOwnerTaskTypeOption(optionText);
    const changed = await setTaskTypeOptionSelected(page, optionText, shouldSelect, timeoutMs);
    if (shouldSelect && changed !== false) {
      selectedTaskTypes.push(optionText);
    }
  }

  await page.keyboard.press("Escape").catch(() => {});
  await clickGoButton(page);
  await pageWait(page, 900);

  return selectedTaskTypes;
}

async function openTaskTypePopup(page, timeoutMs) {
  if (await anyVisible(page, taskTypePopupSelectors())) {
    return;
  }

  const filterArrowSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter-arrow",
    "[id$='taskDefinitionFilter-arrow']",
    "[id*='taskDefinitionFilter-arrow']",
    "[id*='taskDefinitionFilter'] .sapMInputBaseIcon",
    "xpath=//*[normalize-space()='Task Type']/following::*[contains(@id,'arrow') or contains(@class,'sapMInputBaseIcon')][1]",
  ];
  const filterFieldSelectors = [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter",
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter-inner",
    "[id$='taskDefinitionFilter']",
    "[id$='taskDefinitionFilter-inner']",
    "[id*='taskDefinitionFilter'] input[role='combobox']",
    "input[name='taskDefinition']",
    "[role='combobox'][aria-label*='Task Type']",
    "input[aria-label*='Task Type']",
    "xpath=//*[normalize-space()='Task Type']/following::*[@role='combobox' or self::input or contains(@class,'sapMInputBase')][1]",
  ];

  if (await anyVisible(page, filterArrowSelectors)) {
    await clickFirstVisible(page, filterArrowSelectors);
  } else {
    const filterField = await firstVisibleTarget(page, filterFieldSelectors);
    if (!filterField) {
      throw new Error("没有找到 Task Type 筛选控件。");
    }
    await filterField.locator.click().catch(() => {});
    await page.keyboard.press("Alt+ArrowDown").catch(() => {});
  }

  await waitForAny(page, taskTypePopupSelectors(), normalizeBrowserPageTimeoutMs(timeoutMs));
  await pageWait(page, 250);
}

async function collectTaskTypeOptionTexts(page) {
  const optionTexts = [];
  for (const target of listTargets(page)) {
    const options = target.locator("li.sapMMultiComboBoxItem[role='option'], li[role='option'].sapMMultiComboBoxItem, li[role='option']");
    const count = await options.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const option = options.nth(index);
      if (!await option.isVisible().catch(() => false)) {
        continue;
      }
      const text = normalizeText(await option.innerText().catch(() => ""));
      if (text && !optionTexts.includes(text)) {
        optionTexts.push(text);
      }
    }
  }
  return optionTexts;
}

async function setTaskTypeOptionSelected(page, optionText, selected, timeoutMs) {
  await openTaskTypePopup(page, timeoutMs).catch(() => {});
  const option = await findTaskTypeOption(page, optionText);
  if (!option) {
    return false;
  }

  const isSelected = await isTaskTypeOptionSelected(option);
  if (isSelected === selected) {
    return true;
  }

  await option.scrollIntoViewIfNeeded().catch(() => {});
  const checkbox = option.locator(".sapMCbBg, [role='checkbox']").first();
  if (await checkbox.isVisible().catch(() => false)) {
    await checkbox.click().catch(async () => option.click());
  } else {
    await option.click();
  }
  await pageWait(page, 200);
  return true;
}

async function findTaskTypeOption(page, optionText) {
  for (const target of listTargets(page)) {
    const option = target
      .locator("li.sapMMultiComboBoxItem[role='option'], li[role='option'].sapMMultiComboBoxItem, li[role='option']")
      .filter({ hasText: optionText })
      .first();
    if (await option.isVisible().catch(() => false)) {
      return option;
    }
  }
  return null;
}

async function isTaskTypeOptionSelected(option) {
  return option.evaluate((node) => {
    if (node.getAttribute("aria-selected") === "true") {
      return true;
    }
    if (node.querySelector(".sapMCbMarkChecked")) {
      return true;
    }
    const checkbox = node.querySelector("[role='checkbox']");
    return checkbox?.getAttribute("aria-checked") === "true";
  }).catch(() => false);
}

async function clickGoButton(page) {
  const goButtonSelectors = [
    "#application-taskcenter-display-component---worklist--filterBar-btnGo",
    "[id$='filterBar-btnGo']",
    "[id*='filterBar-btnGo']",
    "button:has-text(\"Go\")",
  ];
  if (await anyVisible(page, goButtonSelectors)) {
    await clickFirstVisible(page, goButtonSelectors);
  }
}

async function collectVisibleTaskRows(page, limit) {
  const collected = [];
  const seen = new Set();

  for (const target of listTargets(page)) {
    const rows = target.locator(TASK_ROW_SELECTOR);
    const count = await rows.count().catch(() => 0);
    for (let index = 0; index < count && collected.length < limit; index += 1) {
      const row = rows.nth(index);
      if (!await row.isVisible().catch(() => false)) {
        continue;
      }

      const text = normalizeText(await row.innerText().catch(() => ""));
      if (!text || seen.has(text)) {
        continue;
      }

      const cells = await collectRowCells(row);
      const extracted = extractTaskInfoFromText(text, cells);
      const taskTypeFromFirstColumn = extractTaskTypeFromTaskCell(cells[0]);
      const task = {
        ...extracted,
        taskType: taskTypeFromFirstColumn || extracted.taskType,
        text,
        cells,
        rowIndex: index,
        frameUrl: typeof target.url === "function" ? target.url() : "",
      };

      seen.add(text);
      collected.push(task);
    }
  }

  return collected;
}


async function hydrateTaskCenterTaskRequests(page, requestRecorder, options = {}) {
  if (!requestRecorder?.records) {
    return [];
  }

  const targetCount = normalizePositiveInteger(options.targetCount, 0);
  const maxAttemptCount = normalizePositiveInteger(options.maxAttemptCount, 200);
  const desiredCount = targetCount > 0 ? Math.min(targetCount, maxAttemptCount) : maxAttemptCount;
  // Direct request replay is the primary path. Keep at most two bottom jumps
  // only to trigger the tenant's own continuation request when needed.
  const maxRounds = 2;
  let requestTasks = await fetchAllTaskCenterTasksFromRecordedRequest(page, requestRecorder.records, {
    targetCount: desiredCount,
    maxTaskCount: maxAttemptCount,
    requestTimeoutMs: 15000,
  }).catch(() => extractTaskCenterTasksFromLatestRequest(requestRecorder.records));
  if (typeof options.onDirectProgress === "function") {
    await options.onDirectProgress({
      count: requestTasks.length,
      target: desiredCount,
    }).catch(() => {});
  }
  if (requestTasks.length >= desiredCount) {
    return requestTasks.slice(0, desiredCount);
  }
  let domTasks = await collectVisibleTaskRows(page, maxAttemptCount * 2);
  let stableRounds = 0;
  let lastCount = mergeTaskCenterTasks(
    requestTasks,
    domTasks
  ).length;

  for (let round = 0; round < maxRounds && stableRounds < 3; round += 1) {
    const changed = await scrollTaskCenterRows(page);
    await pageWait(page, changed ? 1200 : 250);
    domTasks = mergeTaskCenterTasks(
      domTasks,
      await collectVisibleTaskRows(page, maxAttemptCount * 2)
    );
    requestTasks = mergeTaskCenterTasks(
      requestTasks,
      extractTaskCenterTasksFromLatestRequest(requestRecorder.records)
    );
    const currentCount = mergeTaskCenterTasks(
      requestTasks,
      domTasks
    ).length;
    if (currentCount <= lastCount) {
      stableRounds += 1;
    } else {
      stableRounds = 0;
    }
    lastCount = currentCount;

    if (currentCount >= desiredCount) {
      break;
    }
  }

  return mergeTaskCenterTasks(requestTasks, domTasks);
}

export function assertFilteredTaskCoverage(counts, tasks) {
  const filteredCount = normalizePositiveInteger(counts?.filteredCount, 0);
  if (filteredCount <= 0) {
    return true;
  }
  const discoveredCount = Array.isArray(tasks) ? tasks.length : 0;
  if (discoveredCount < filteredCount) {
    throw new Error(
      `Task Center 筛选结果共有 ${filteredCount} 条，但自动化只完整读取到 ${discoveredCount} 条；` +
      "已停止导出，避免把不完整结果误报为成功。"
    );
  }
  return true;
}

export function assertCandidateTaskCoverage(counts, tasks, lookup) {
  const filteredCount = normalizePositiveInteger(counts?.filteredCount, 0);
  const discoveredCount = Array.isArray(tasks) ? tasks.length : 0;
  const candidateCount = normalizePositiveInteger(lookup?.candidateTaskCount, 0);
  const unsupportedTasks = Array.isArray(lookup?.unsupportedTasks)
    ? lookup.unsupportedTasks
    : (Array.isArray(tasks) ? tasks : [])
      .filter((task) => !isTicketOwnerCandidate(task))
      .map((task) => ({
        caseNumber: normalizeText(task?.caseNumber),
        taskType: normalizeText(task?.taskType),
        subject: normalizeText(task?.subject || task?.text).slice(0, 240),
      }));
  const ignoredTaskCount = normalizePositiveInteger(
    lookup?.unsupportedTaskCount,
    unsupportedTasks.length
  );
  const ignoredTaskTypes = [...new Set(
    unsupportedTasks
      .map((task) => normalizeText(task?.taskType || task?.subject))
      .filter(Boolean)
  )];

  return {
    complete: true,
    filteredCount,
    discoveredCount,
    candidateCount,
    ignoredTaskCount,
    ignoredTaskTypes,
    ignoredTasks: unsupportedTasks.slice(0, 30),
    warning: ignoredTaskCount > 0
      ? `已忽略 ${ignoredTaskCount} 条不属于当前支持类型的任务，不影响其余工单导出。`
      : "",
  };
}

function withIgnoredTaskMessage(message, coverage) {
  const ignoredTaskCount = normalizePositiveInteger(coverage?.ignoredTaskCount, 0);
  return ignoredTaskCount > 0
    ? `${message} 另有 ${ignoredTaskCount} 条不属于当前支持类型，已忽略。`
    : message;
}

export function assertHandleRequestCoverage(tasks, rows, failedTickets = []) {
  return assertTaskTypeCoverage({
    tasks,
    rows,
    failedTickets,
    matchesTask: (task) => isHandleRequestTask(task),
    matchesRow: (item) => normalizeComparable(item?.taskType || item?.["Task Type"]).includes("handle request"),
    label: "D 类 Handle Request",
  });
}

export function assertProceedWithRequestCoverage(tasks, rows, failedTickets = []) {
  return assertTaskTypeCoverage({
    tasks,
    rows,
    failedTickets,
    matchesTask: (task) => isProceedWithRequestTask(task),
    matchesRow: (item) => isProceedWithRequestTask({
      taskType: item?.taskType || item?.["Task Type"],
    }),
    label: "F 类 Proceed with Request",
  });
}

export function assertUpdateSystemAndProceedWithRequestCoverage(tasks, rows, failedTickets = []) {
  return assertTaskTypeCoverage({
    tasks,
    rows,
    failedTickets,
    matchesTask: (task) => isUpdateSystemAndProceedWithRequestTask(task),
    matchesRow: (item) => isUpdateSystemAndProceedWithRequestText(
      item?.taskType || item?.["Task Type"]
    ),
    label: "G 类 Update System and Proceed with Request",
  });
}

export function assertProvideInformationCoverage(tasks, rows, failedTickets = []) {
  return assertTaskTypeCoverage({
    tasks,
    rows,
    failedTickets,
    matchesTask: (task) => isProvideInformationTask(task),
    matchesRow: (item) => isProvideInformationTask({
      taskType: item?.taskType || item?.["Task Type"],
    }),
    label: "H 类 Provide Information",
  });
}

export function resolvePlannedTaskCoverage(tasks, odataLookup) {
  if (odataLookup && Array.isArray(odataLookup.plannedTasks)) {
    return odataLookup.plannedTasks;
  }
  return Array.isArray(tasks) ? tasks : [];
}

function assertTaskTypeCoverage(options = {}) {
  const expectedTasks = (Array.isArray(options.tasks) ? options.tasks : [])
    .filter((task) => options.matchesTask?.(task));
  const expectedKeys = new Set(expectedTasks.map((task, index) => (
    buildTaskCoverageKey(task) || `expected-${index + 1}`
  )));
  const expectedCount = expectedKeys.size;
  if (expectedCount <= 0) {
    return true;
  }
  const exportedKeys = new Set(
    (Array.isArray(options.rows) ? options.rows : [])
      .filter((row) => options.matchesRow?.(row))
      .map(buildTaskCoverageKey)
      .filter(Boolean)
  );
  const failedKeys = new Set(
    (Array.isArray(options.failedTickets) ? options.failedTickets : [])
      .filter((item) => options.matchesRow?.(item))
      .map(buildTaskCoverageKey)
      .filter(Boolean)
  );
  const missingKeys = [...expectedKeys].filter((key) => !exportedKeys.has(key));
  if (missingKeys.length > 0) {
    throw new Error(
      `${options.label || "目标 Task Type"} 共 ${expectedCount} 条，但 Excel 只生成 ${exportedKeys.size} 条 ticket` +
      (failedKeys.size > 0 ? `，另有 ${failedKeys.size} 条失败` : "") +
      "；已停止把不完整结果标记为成功。"
    );
  }
  return true;
}

function buildTaskCoverageKey(item) {
  return normalizeComparable(
    item?.caseNumber
    || item?.["Case Number"]
    || extractTaskInfoFromText(item?.subject || item?.text || "").caseNumber
  );
}

export function mergeTaskCenterTasks(...taskGroups) {
  const merged = [];
  const aliasToIndex = new Map();

  for (const task of taskGroups.flatMap((group) => Array.isArray(group) ? group : [])) {
    const aliases = taskIdentityAliases(task);
    let index = aliases
      .map((alias) => aliasToIndex.get(alias))
      .find((candidate) => Number.isInteger(candidate));

    if (!Number.isInteger(index)) {
      index = merged.length;
      merged.push({ ...task });
    } else {
      merged[index] = mergeTaskCenterTask(merged[index], task);
    }

    for (const alias of taskIdentityAliases(merged[index])) {
      aliasToIndex.set(alias, index);
    }
  }

  return merged;
}

function taskIdentityAliases(task = {}) {
  const aliases = [];
  const add = (prefix, value) => {
    const normalized = normalizeComparable(value);
    if (normalized) aliases.push(`${prefix}:${normalized}`);
  };
  add("urn", task.urn);
  add("local", task.localId);
  add("case", task.caseNumber);
  add("link", task.uiLink);
  add("subject", task.subject);
  return [...new Set(aliases)];
}

function mergeTaskCenterTask(current = {}, incoming = {}) {
  const merged = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (key === "taskType") {
      const currentSupported = isTicketOwnerCandidate({ ...current, text: "", subject: "" });
      const incomingSupported = isTicketOwnerCandidate({ ...incoming, text: "", subject: "" });
      if (!normalizeText(current.taskType) || (!currentSupported && incomingSupported)) {
        merged.taskType = value;
      }
      continue;
    }
    if (key === "namedCustomAttributes" || key === "customCodeValues") {
      merged[key] = { ...(current[key] || {}), ...(value || {}) };
      continue;
    }
    if (!normalizeText(merged[key]) || (Array.isArray(value) && value.length > (merged[key]?.length || 0))) {
      merged[key] = value;
    }
  }
  return merged;
}

async function collectTicketOwnerRowsFromDetailPages(page, taskCenterTasks, options = {}) {
  const maxTicketCount = normalizeTicketLimit(options.maxTicketCount);
  const maxAttemptCount = normalizePositiveInteger(
    options.maxAttemptCount,
    scaleTicketLimit(maxTicketCount, 8, 25)
  );
  const timeoutMs = normalizeBrowserPageTimeoutMs(options.detailPageTimeoutMs);
  const concurrency = Math.min(
    DEFAULT_DETAIL_CONCURRENCY,
    normalizePositiveInteger(options.detailConcurrency, DEFAULT_DETAIL_CONCURRENCY)
  );
  const rows = [];
  const ticketResults = [];
  const failedTickets = [];
  const processedKeys = new Set();
  const requestOnlyFilteredTasks = (Array.isArray(taskCenterTasks) ? taskCenterTasks : [])
    .filter((task) => isTicketOwnerDetailPageFallbackCandidate(task));
  const queue = buildDetailTaskQueue(requestOnlyFilteredTasks, {
    sampleAcrossBranches: options.sampleAcrossBranches === true,
  }).slice(0, Math.min(maxAttemptCount, maxTicketCount));
  const plannedCount = Math.max(1, Math.min(maxTicketCount, queue.length || maxTicketCount));
  const skippedCount = Math.max(0, (Array.isArray(taskCenterTasks) ? taskCenterTasks.length : 0) - queue.length);
  const progressState = {
    totalCount: plannedCount,
    plannedCount,
    completedCount: 0,
    successCount: 0,
    failedCount: 0,
    attemptedCount: 0,
    diagnosticFailedCount: 0,
    filteredTotalCount: normalizePositiveInteger(options.filteredTotalCount, 0),
    taskCenterTotalCount: normalizePositiveInteger(options.taskCenterTotalCount, 0),
    discoveredTaskCount: normalizePositiveInteger(options.discoveredTaskCount, Array.isArray(taskCenterTasks) ? taskCenterTasks.length : 0),
    skippedCount,
    concurrencyCount: concurrency,
    active: new Map(),
  };
  let nextIndex = 0;

  await emitDetailProgress(page, options, progressState, "正在准备详情页队列", 18);

  async function worker(workerIndex) {
    while (processedKeys.size < queue.length && processedKeys.size < maxAttemptCount) {
      const task = queue[nextIndex];
      nextIndex += 1;
      if (!task) {
        return;
      }

      const taskKey = buildTaskKey(task);
      if (processedKeys.has(taskKey)) {
        continue;
      }
      processedKeys.add(taskKey);
      progressState.attemptedCount = processedKeys.size;

      const displayName = task.caseNumber || task.subject || `worker-${workerIndex + 1}`;
      progressState.active.set(taskKey, displayName);
      await emitDetailProgress(page, options, progressState, `正在打开第 ${processedKeys.size} 个工单详情`, estimateTicketProgress(progressState.completedCount, plannedCount));

      const result = await processTicketOwnerDetailTask(page, task, {
        ...options,
        taskKey,
        timeoutMs,
        progressState,
      });

      progressState.active.delete(taskKey);

      if (result.ok) {
        rows.push(...result.ownerRows);
        ticketResults.push(...result.ticketResults);
      } else {
        failedTickets.push(result.failedTicket);
      }
      progressState.completedCount = Math.min(plannedCount, progressState.completedCount + 1);
      progressState.successCount += result.ok ? 1 : 0;
      progressState.failedCount = 0;
      progressState.diagnosticFailedCount = failedTickets.length;

      await emitDetailProgress(
        page,
        options,
        progressState,
        progressState.completedCount >= plannedCount ? "已达到目标数量，正在整理结果" : "当前工单已处理，继续下一条",
        estimateTicketProgress(progressState.completedCount, plannedCount)
      );
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, queue.length || 1));
  await Promise.all(Array.from({ length: workerCount }, (_, index) => worker(index)));

  return {
    rows,
    ticketResults,
    failedTickets,
    attemptedTicketCount: processedKeys.size,
  };
}

function estimateExpectedTicketCount(taskCenterTasks, maxTicketCount) {
  const supportedCount = (Array.isArray(taskCenterTasks) ? taskCenterTasks : [])
    .filter((task) => isTicketOwnerCandidate(task))
    .length;
  if (supportedCount <= 0) {
    return 1;
  }
  const fallback = normalizeTicketLimit(maxTicketCount);
  return Math.max(1, Math.min(fallback, supportedCount));
}

export function isTicketOwnerDetailPageFallbackCandidate(task) {
  return Boolean(
    isTicketOwnerCandidate(task)
    && !isHandleRequestTask(task)
    && !isProvideInformationTask(task)
    && !isProceedWithRequestTask(task)
    && !isUpdateSystemAndProceedWithRequestTask(task)
  );
}

export function resolveTicketOwnerDetailEntryStrategy(task) {
  const reviewMainReadOnly = isReviewMainTicketResolutionTask(task);
  if (reviewMainReadOnly) {
    return {
      reviewMainReadOnly: true,
      openViaUiLink: false,
      source: "task-center-navigation-detail-column",
    };
  }
  return {
    reviewMainReadOnly: false,
    openViaUiLink: false,
    source: "task-center-navigation-detail-column",
  };
}

async function processTicketOwnerDetailTask(taskCenterPage, task, options = {}) {
  const timeoutMs = normalizeBrowserPageTimeoutMs(options.timeoutMs);
  const taskCenterUrl = taskCenterPage.url();
  const taskKey = options.taskKey || buildTaskKey(task);
  const entryStrategy = resolveTicketOwnerDetailEntryStrategy(task);
  const reviewMainReadOnly = entryStrategy.reviewMainReadOnly;
  const earlyHoldShipmentDetail = isEarlyHoldShipmentProvideFeedbackTask(task);
  let taskPage = null;
  let openInApp = null;
  let claim = {
    clicked: false,
    reason: "Task was opened from Task Center uiLink.",
  };

  try {
    taskPage = taskCenterPage;
    taskPage.__tosTicketOwnerProgressOverlayEnabled = options.showBrowserProgressOverlay !== false;
    await reportTicketOwnerDetailPageProgress(
      taskPage,
      options,
      options.progressState,
      reviewMainReadOnly
        ? "正在从 Task Center 的 Case 行打开 B 类只读页面"
        : "正在从 Task Center 的 Case 行认领并打开详情页",
      2
    );
    openInApp = await openTicketOwnerTaskInAppFromTaskCenter(taskPage, task, timeoutMs);
    claim = openInApp.claim || claim;
    if (openInApp?.appPage) {
      openInApp.appPage.__tosTicketOwnerProgressOverlayEnabled = options.showBrowserProgressOverlay !== false;
    }
    await reportTicketOwnerDetailPageProgress(
      openInApp.appPage,
      options,
      options.progressState,
      reviewMainReadOnly
        ? "正在只读采集 B 类 PO Details 全部行"
        : earlyHoldShipmentDetail
          ? "正在采集 Early/Hold Shipment 扩展字段"
        : "正在采集 A/B/C/D/F/G/H 字段",
      4
    );

    const detail = await readTicketDetail(openInApp.appPage, task, timeoutMs, openInApp.detailFrame);
    const resolved = await resolveOwnerRowsFromDetailPage(openInApp.appPage, task, detail, {
      excelLookups: options.excelLookups || null,
    });
    const ownerRows = resolved.rows;
    if (ownerRows.some((ownerRow) => ownerRow.branchId === "UNKNOWN")) {
      throw new Error(`当前 ticket 详情页不属于 A/B/C/D/F/G/H 类型：${summarizeTask(task)}`);
    }
    const incompleteRows = ownerRows
      .map((ownerRow) => ({
        ownerRow,
        missingRequiredFields: collectMissingRequiredOwnerFields(ownerRow),
      }))
      .filter((item) => item.missingRequiredFields.length > 0);
    if (incompleteRows.length > 0) {
      throw new Error(
        `ticket 明细存在 ${incompleteRows.length} 个 PO 行缺少关键字段：` +
        `${[...new Set(incompleteRows.flatMap((item) => item.missingRequiredFields))].join(", ")}。` +
        `当前页面片段：${detail.rawTextSnippet.slice(0, 500)}`
      );
    }

    // Keep the same lifecycle contract as the proven Microsoft Login / SAP BTP
    // PO-decision flow. Open in App can reuse the Task Center tab instead of
    // creating a popup, so every successful Case must explicitly restore the
    // original list before the next Case is located.
    await restoreTaskCenter(taskCenterPage, openInApp, taskCenterUrl, timeoutMs);

    return {
      ok: true,
      ownerRows,
      ticketResults: ownerRows.map((ownerRow) => ({
        ok: true,
        detailFirst: true,
        taskKey: `${taskKey}|${ownerRow["PO Number"]}`,
        branchId: ownerRow.branchId,
        caseNumber: ownerRow["Case Number"],
        taskType: ownerRow["Task Type"],
        request: ownerRow.Request,
        poNumber: ownerRow["PO Number"],
        workingNumber: ownerRow["Working Number"],
        source: resolved.lookup?.source || "ticket-detail-page",
        warnings: ownerRow.warnings || [],
        claim,
        openInApp: openInApp.summary,
        detailTextSnippet: detail.rawTextSnippet,
        lookupAttempts: resolved.lookup?.attempts || [],
      })),
    };
  } catch (error) {
    if (isTicketOwnerBrowserInterruption(error, taskCenterPage)) {
      throw error;
    }
    // A failed child page can leave either a popup or the shared main tab on a
    // business-detail route. Recover the list here just like the complete
    // Microsoft Login / SAP BTP implementation does between Case groups.
    await recoverTaskCenter(taskCenterPage, taskCenterUrl, timeoutMs);
    return {
      ok: false,
      failedTicket: {
        ok: false,
        detailFirst: true,
        taskKey,
        caseNumber: task.caseNumber,
        taskType: task.taskType,
        request: task.request,
        message: error?.message || "ticket 详情页采集失败。",
      },
    };
  } finally {
    await closeDetailPages(taskCenterPage, taskPage, openInApp);
  }
}

function buildDetailTaskQueue(taskCenterTasks, options = {}) {
  const candidates = (Array.isArray(taskCenterTasks) ? taskCenterTasks : [])
    .filter((task) => task.uiLink && isTicketOwnerCandidate(task));
  if (options.sampleAcrossBranches !== true) {
    return candidates;
  }

  const buckets = new Map([
    ["provide feedback", []],
    ["review main ticket resolution", []],
    ["review sub-ticket resolution", []],
    ["handle request", []],
    ["update system and proceed with request", []],
    ["proceed with request", []],
    ["other", []],
  ]);
  for (const task of candidates) {
    const taskType = [task.taskType, task.subject, task.text]
      .map(normalizeComparable)
      .filter(Boolean)
      .join(" ");
    const key = taskType.includes("provide feedback")
      ? "provide feedback"
      : taskType.includes("review main ticket resolution")
        ? "review main ticket resolution"
        : taskType.includes("review sub-ticket resolution")
          ? "review sub-ticket resolution"
          : taskType.includes("handle request")
            ? "handle request"
            : taskType.includes("update system and proceed with request")
              ? "update system and proceed with request"
              : taskType.includes("proceed with request")
                ? "proceed with request"
                : "other";
    buckets.get(key).push(task);
  }

  const balanced = [];
  let added = true;
  while (added) {
    added = false;
    for (const bucket of buckets.values()) {
      const task = bucket.shift();
      if (task) {
        balanced.push(task);
        added = true;
      }
    }
  }
  return balanced;
}

export async function reportTicketOwnerDetailPageProgress(target, options = {}, state = {}, message = "", percentOffset = 0) {
  const completedCount = Number(state?.completedCount || 0);
  const totalCount = Math.max(1, Number(state?.totalCount || 1));
  await reportTicketOwnerProgress(target, options, {
    phase: "detail-pages",
    message,
    percent: Math.min(94, estimateTicketProgress(completedCount, totalCount) + Number(percentOffset || 0)),
    ...progressDetailsFromState(state),
  });
}

export function mergeTicketOwnerRows(...rowGroups) {
  const rows = [];
  const keyToIndex = new Map();
  for (const group of rowGroups) {
    for (const row of Array.isArray(group) ? group : []) {
      const key = [
        row?.["Case Number"],
        row?.["Task Type"],
        row?.["PO Number"],
      ].map((value) => normalizeComparable(value)).join("|");
      if (keyToIndex.has(key)) {
        const existing = rows[keyToIndex.get(key)];
        for (const [field, value] of Object.entries(row || {})) {
          if (!normalizeText(existing?.[field]) && normalizeText(value)) {
            existing[field] = value;
          }
        }
        continue;
      }
      keyToIndex.set(key, rows.length);
      rows.push(row);
    }
  }
  return rows;
}

async function openTaskCenterTaskLink(page, uiLink, timeoutMs) {
  const taskPage = await page.context().newPage();
  await taskPage.goto(uiLink, {
    waitUntil: "domcontentloaded",
    timeout: normalizeBrowserPageTimeoutMs(timeoutMs),
  });
  await waitForTaskInboxDetailReady(taskPage, timeoutMs);
  return taskPage;
}

async function resolveOwnerRowsFromDetailPage(page, task, detail, options = {}) {
  let fields = { ...(detail.fields || {}) };
  const reviewMainReadOnly = isReviewMainTicketResolutionTask(task);
  if (reviewMainReadOnly) {
    fields.factoryCode = "";
    fields.factory = "";
    fields.poItems = normalizeTicketPoItems(fields.poItems).map((item) => ({
      ...item,
      factoryCode: "",
      factory: "",
    }));
  }
  let lookup = null;
  if (page && typeof page.evaluate === "function") {
    lookup = reviewMainReadOnly
      ? {
          poItems: normalizeTicketPoItems(fields.poItems),
          poNumber: fields.poNumber || "",
          workingNumber: fields.workingNumber || "",
          factoryCode: "",
          source: "sap-ui5-po-details-read-only",
          attempts: [{
            kind: "review-main-ui5-table-read",
            ok: detail.reviewMainTable?.complete === true,
            rowCount: detail.reviewMainTable?.poItems?.length || 0,
            totalRowCount: detail.reviewMainTable?.totalRowCount || 0,
            bindingPoCount: detail.reviewMainTable?.bindingPoCount || 0,
            scanCount: detail.reviewMainTable?.scanCount || 0,
            missingWorkingNumberCount: detail.reviewMainTable?.missingWorkingNumberCount || 0,
            pairSample: (detail.reviewMainTable?.poItems || []).slice(0, 10).map((item) => ({
              poNumber: item.poNumber || "",
              workingNumber: item.workingNumber || "",
            })),
            elapsedMs: detail.reviewMainTable?.elapsedMs || 0,
          }],
        }
      : await lookupTicketOwnerFields(page, task, fields);
    const poItems = normalizeTicketPoItems(
      fields.poItems,
      fields.poNumbers,
      lookup.poItems,
      {
        poNumber: fields.poNumber || lookup.poNumber,
        workingNumber: fields.workingNumber || lookup.workingNumber,
        factoryCode: fields.factoryCode || fields.factory || lookup.factoryCode,
      }
    );
    fields = {
      ...fields,
      poItems,
      poNumbers: poItems.map((item) => item.poNumber),
      poNumber: poItems[0]?.poNumber || fields.poNumber || lookup.poNumber || "",
      workingNumber: fields.workingNumber || lookup.workingNumber || poItems[0]?.workingNumber || "",
      releaseLookupWorkingNumber: fields.releaseLookupWorkingNumber || lookup.workingNumber || "",
      factoryCode: fields.factoryCode || fields.factory || lookup.factoryCode || poItems[0]?.factoryCode || "",
    };
  }

  const excelAttempts = [];
  const rows = resolveTicketOwnerRows(task, fields).map((row) => {
    const rowFields = {
      ...fields,
      poNumber: row["PO Number"],
      workingNumber: row["Working Number"],
      factoryCode: row.Factory,
      factory: row.Factory,
      merch: row.Merch,
    };
    const excelLookup = applyTicketOwnerExcelLookups({
      task,
      fields: rowFields,
      row,
      lookups: options.excelLookups || null,
    });
    excelAttempts.push(...(excelLookup.attempts || []));
    if (excelLookup.changed) {
      return resolveTicketOwnerRow(task, excelLookup.fields, {
        allowSupplementalFields: true,
      });
    }
    return row;
  });

  if (excelAttempts.length > 0) {
    lookup = {
      ...(lookup || {}),
      source: lookup?.source || "excel-lookups",
      attempts: [
        ...excelAttempts,
        ...(lookup?.attempts || []),
      ],
    };
  }
  for (const row of rows) {
    row.warnings = collectOwnerRowWarnings(row);
  }
  return { rows, row: rows[0] || resolveTicketOwnerRow(task, fields), fields, lookup };
}

async function closeDetailPages(taskCenterPage, taskPage, openInApp) {
  const pages = new Set();
  if (openInApp?.appPage && openInApp.appPage !== taskCenterPage) {
    pages.add(openInApp.appPage);
  }
  if (taskPage && taskPage !== taskCenterPage) {
    pages.add(taskPage);
  }
  for (const page of pages) {
    await page.close().catch(() => {});
  }
}

async function collectRowCells(row) {
  let cells = row.locator(":scope > [role='gridcell'], :scope > td, :scope > th");
  let count = await cells.count().catch(() => 0);
  if (count === 0) {
    cells = row.locator("[role='gridcell'], td, .sapMListTblCell, .sapMText, .sapMObjectIdentifierTitle, .sapMObjectAttributeText");
    count = await cells.count().catch(() => 0);
  }
  const values = [];
  for (let index = 0; index < Math.min(count, 24); index += 1) {
    const text = normalizeText(await cells.nth(index).innerText().catch(() => ""));
    if (text && !values.includes(text)) {
      values.push(text);
    }
  }
  return values;
}

function extractTaskTypeFromTaskCell(value) {
  const normalized = normalizeComparable(value);
  if (normalized.includes("provide feedback")) {
    return "Provide Feedback";
  }
  if (normalized.includes("review main ticket resolution")) {
    return "Review Main Ticket Resolution";
  }
  if (normalized.includes("review sub-ticket resolution")) {
    return "Review Sub-Ticket Resolution";
  }
  if (normalized.includes("handle request")) {
    return "Handle Request";
  }
  if (normalized === "update system and proceed with request") {
    return "Update System and Proceed with Request";
  }
  if (normalized === "proceed with request") {
    return "Proceed with Request";
  }
  if (normalized === "provide information") {
    return "Provide Information";
  }
  return "";
}

function isHandleRequestTask(task) {
  return [task?.taskType, task?.text, task?.subject]
    .some((value) => normalizeComparable(value).includes("handle request"));
}

function isProvideInformationTask(task) {
  const taskType = normalizeComparable(task?.taskType);
  if (taskType === "provide information") {
    return true;
  }
  if (taskType && taskType !== "workflow task") {
    return false;
  }
  return [task?.text, task?.subject].some((value) => {
    const normalized = normalizeComparable(value);
    return normalized === "provide information"
      || normalized.endsWith(" - provide information")
      || normalized.endsWith(" - provide information sap build process automation");
  });
}

function isProceedWithRequestTask(task) {
  const taskType = normalizeComparable(task?.taskType);
  if (taskType === "update system and proceed with request") {
    return false;
  }
  if (taskType === "proceed with request") {
    return true;
  }
  return [task?.text, task?.subject].some((value) => {
    const normalized = normalizeComparable(value);
    return normalized.includes("proceed with request")
      && !normalized.includes("update system and proceed with request");
  });
}

function isUpdateSystemAndProceedWithRequestText(value) {
  return normalizeComparable(value) === "update system and proceed with request";
}

function isUpdateSystemAndProceedWithRequestTask(task) {
  if (isUpdateSystemAndProceedWithRequestText(task?.taskType)) {
    return true;
  }
  return [task?.text, task?.subject]
    .some((value) => normalizeComparable(value).includes("update system and proceed with request"));
}

export function isTicketOwnerCandidate(task) {
  const taskType = normalizeComparable(task.taskType || task.subject || task.text);
  if (!taskType) {
    return false;
  }
  if (isExcludedTaskType(taskType)) {
    return false;
  }
  return isSupportedTicketOwnerTaskType(task);
}

async function focusTaskRow(page, task) {
  for (const target of listTargets(page)) {
    const rows = target.locator(TASK_ROW_SELECTOR);
    const count = await rows.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const row = rows.nth(index);
      if (!await row.isVisible().catch(() => false)) {
        continue;
      }
      const text = normalizeText(await row.innerText().catch(() => ""));
      if (!rowMatchesTask(text, task)) {
        continue;
      }

      await row.scrollIntoViewIfNeeded().catch(() => {});
      await row.click({ timeout: 5000 });
      await pageWait(page, 250);
      return true;
    }
  }
  return false;
}

async function openTicketOwnerTaskInAppFromTaskCenter(page, task, timeoutMs) {
  const caseNumber = normalizeText(task?.caseNumber);
  if (!caseNumber) {
    throw new Error("Ticket ownership detail task is missing Case Number.");
  }
  const reviewMainReadOnly = isReviewMainTicketResolutionTask(task);

  let rowMatch = await findTicketOwnerTaskCenterRow(page, task, Math.min(timeoutMs, 30000));
  if (!rowMatch) {
    throw new Error(
      `Task Center did not expose the requested Ticket ownership row for ${caseNumber}.`
    );
  }

  const detailColumnResult = await openTicketOwnerTaskViaNavigationDetailColumn(
    page,
    task,
    rowMatch,
    timeoutMs
  );
  if (detailColumnResult) {
    return detailColumnResult;
  }

  const actionMenuButtonSelectors = [
    "button[id*='responseOptionsButtonMenu'][id$='-arrowButton']",
    "[id*='responseOptionsButtonMenu'] button[aria-label='Open Menu']",
    "[id*='responseOptionsButtonMenu'][role='button'][aria-haspopup='menu']",
    "button[title='Open Menu'][aria-haspopup='menu']",
    "button[aria-label='Open Menu'][aria-haspopup='menu']",
  ];
  const openInAppMenuItemSelectors = [
    "li.sapMMenuItem:has-text(\"Open in App\")",
    "[role='menuitem']:has-text(\"Open in App\")",
    ".sapMMenuItemText:text-is(\"Open in App\")",
  ];
  const directOpenSelectors = [
    "button:has-text(\"Open in App\")",
    "[role='button']:has-text(\"Open in App\")",
  ];
  const findVisibleInRow = async (selectors) => {
    for (const selector of selectors) {
      const locator = rowMatch.row.locator(selector).first();
      if (await locator.isVisible().catch(() => false)) return locator;
    }
    return null;
  };

  await rowMatch.row.scrollIntoViewIfNeeded().catch(() => {});
  await rowMatch.row.hover().catch(() => {});
  const claim = await claimTaskCenterCaseRowIfAvailable(rowMatch);
  if (claim.clicked) {
    await pageWait(page, 900);
    rowMatch = await findTicketOwnerTaskCenterRow(page, task, Math.min(timeoutMs, 15000));
    if (!rowMatch) {
      throw new Error(`Task Center row ${caseNumber} disappeared after Claim.`);
    }
    await rowMatch.row.scrollIntoViewIfNeeded().catch(() => {});
    await rowMatch.row.hover().catch(() => {});
  }
  let openTarget = null;

  for (let attempt = 1; attempt <= 3 && !openTarget; attempt += 1) {
    const refreshedRow = await findTicketOwnerTaskCenterRow(
      page,
      task,
      Math.min(timeoutMs, 6000)
    );
    if (refreshedRow) {
      rowMatch = refreshedRow;
    }
    await rowMatch.row.scrollIntoViewIfNeeded().catch(() => {});
    await rowMatch.row.hover().catch(() => {});
    const rowAction = await findTaskCenterCaseActionControl(rowMatch, "menu");
    const menuButton = rowAction?.locator || await findVisibleInRow(actionMenuButtonSelectors);
    if (menuButton) {
      await menuButton.click({ timeout: 6000 }).catch(() => {});
      await waitFor(async () => {
        openTarget = await firstVisibleTarget(page, openInAppMenuItemSelectors);
        return Boolean(openTarget);
      }, 6000, 200).catch(() => {});
      if (openTarget) break;
      await page.keyboard.press("Escape").catch(() => {});
    } else {
      await rowMatch.row.click({ timeout: 6000 }).catch(() => {});
      await waitFor(async () => {
        openTarget = await firstVisibleTarget(page, directOpenSelectors);
        return Boolean(openTarget);
      }, 6000, 200).catch(() => {});
      if (openTarget) break;
    }
    await rowMatch.row.scrollIntoViewIfNeeded().catch(() => {});
    await rowMatch.row.hover().catch(() => {});
    await pageWait(page, 350);
  }

  if (!openTarget) {
    throw new Error(
      `The dedicated Task Center action menu for ${caseNumber} did not expose Open in App ` +
      "after 3 bounded attempts."
    );
  }

  // The row fallback may first navigate Task Center from the list into its
  // /detail/.../TwoColumns surface. Capture the baseline only now, immediately
  // before the real Open in App click, so that Task Center detail navigation
  // cannot be mistaken for the business application opening.
  const context = page.context();
  const beforeUrl = page.url();
  const beforePages = context.pages().filter((candidate) => !candidate.isClosed());
  await openTarget.locator.click({ timeout: 6000 });
  const opened = await waitForOpenInAppTarget(
    page,
    beforePages,
    beforeUrl,
    Math.min(timeoutMs, 60000),
    task
  );
  await opened.appPage.waitForLoadState("domcontentloaded", {
    timeout: Math.min(timeoutMs, 60000),
  }).catch(() => {});
  const activatedDetailFrame = reviewMainReadOnly
    ? await activateReviewMainPoDetailsTab(opened.appPage, Math.min(timeoutMs, 60000))
    : null;
  const detailFrame = opened.detailFrame
    || activatedDetailFrame
    || await waitForBusinessDetailReady(opened.appPage, Math.min(timeoutMs, 180000), task);

  return {
    ...opened,
    detailFrame,
    summary: {
      openedIn: opened.openedIn,
      finalUrl: opened.appPage.url(),
      title: await safeTitle(opened.appPage),
      frameUrl: typeof detailFrame?.url === "function" ? detailFrame.url() : "",
      source: "task-center-case-row-action-menu",
      readOnly: reviewMainReadOnly,
    },
    claim,
  };
}

async function openTicketOwnerTaskViaNavigationDetailColumn(page, task, rowMatch, timeoutMs) {
  const navigationSelectors = [
    "button[aria-label='Navigation']",
    "button[id$='-imgNav']",
    ".sapMLIBImgNav",
  ];
  let navigationButton = null;
  for (const selector of navigationSelectors) {
    const candidate = rowMatch.row.locator(selector).first();
    if (await candidate.isVisible().catch(() => false)) {
      navigationButton = candidate;
      break;
    }
  }
  if (!navigationButton) {
    return null;
  }

  const reviewMainReadOnly = isReviewMainTicketResolutionTask(task);
  const context = page.context();
  await rowMatch.row.scrollIntoViewIfNeeded().catch(() => {});
  await navigationButton.click({ timeout: 6000 });
  await waitForTaskInboxDetailReady(page, Math.min(timeoutMs, 30000));

  const detailActionToolbarSelectors = [
    "#application-taskcenter-display-component---detail--detailsObjectPageDynamicHeaderTitle-_actionsToolbar",
    "[id$='---detail--detailsObjectPageDynamicHeaderTitle-_actionsToolbar']",
    "[id*='---detail--detailsObjectPageDynamicHeaderTitle-_actionsToolbar']",
  ];
  let claim = {
    clicked: false,
    reason: "Task Center detail column was already reserved or read-only.",
  };
  const claimDeadline = Date.now() + Math.min(timeoutMs, 7000);
  while (Date.now() < claimDeadline && !claim.clicked) {
    let detailStateReady = false;
    for (const target of listTargets(page)) {
      let detailActionToolbar = null;
      for (const selector of detailActionToolbarSelectors) {
        const candidate = target.locator(selector).first();
        if (await candidate.isVisible().catch(() => false)) {
          detailActionToolbar = candidate;
          break;
        }
      }
      if (!detailActionToolbar) continue;
      const claimButton = detailActionToolbar.locator("button:has-text(\"Claim\")").first();
      if (await claimButton.isVisible().catch(() => false)) {
        await claimButton.click({ timeout: 6000 });
        claim = { clicked: true, scope: "task-center-detail-column" };
        await waitFor(async () => {
          const openButton = await firstVisibleTarget(page, [
            "#application-taskcenter-display-component---detail--openTaskButton",
            "[id$='---detail--openTaskButton']",
          ]);
          return Boolean(openButton);
        }, Math.min(timeoutMs, 15000), 250);
        break;
      }
      const releaseButton = detailActionToolbar.locator("button:has-text(\"Release\")").first();
      detailStateReady = await releaseButton.isVisible().catch(() => false);
    }
    if (claim.clicked || detailStateReady) break;
    await pageWait(page, 250);
  }

  let detailFrame = null;
  await waitFor(async () => {
    detailFrame = await findTicketBusinessFrame(page, task);
    return Boolean(detailFrame);
  }, reviewMainReadOnly ? 7000 : 2500, 250).catch(() => {});

  let opened = {
    appPage: page,
    detailFrame,
    openedIn: "task-center-detail-column",
  };
  if (!detailFrame) {
    const openTarget = await firstVisibleTarget(page, [
      "#application-taskcenter-display-component---detail--openTaskButton",
      "[id$='---detail--openTaskButton']",
      "[id*='---detail--openTaskButton']",
    ]);
    if (!openTarget) {
      throw new Error("Task Center 中间详情列没有显示真实的 Open in App 按钮。");
    }
    const beforeUrl = page.url();
    const beforePages = context.pages().filter((candidate) => !candidate.isClosed());
    await openTarget.locator.click({ timeout: 6000 });
    opened = await waitForOpenInAppTarget(
      page,
      beforePages,
      beforeUrl,
      Math.min(timeoutMs, 90000),
      task
    );
    detailFrame = opened.detailFrame
      || await waitForBusinessDetailReady(opened.appPage, Math.min(timeoutMs, 180000), task);
  }

  const activatedDetailFrame = reviewMainReadOnly
    ? await activateReviewMainPoDetailsTab(opened.appPage, Math.min(timeoutMs, 60000))
    : null;
  detailFrame = activatedDetailFrame || detailFrame;

  return {
    ...opened,
    openedIn: opened.appPage === page ? "task-center-detail-column" : opened.openedIn,
    taskCenterDetailColumn: true,
    detailFrame,
    summary: {
      openedIn: opened.appPage === page ? "task-center-detail-column" : opened.openedIn,
      finalUrl: opened.appPage.url(),
      title: await safeTitle(opened.appPage),
      frameUrl: typeof detailFrame?.url === "function" ? detailFrame.url() : "",
      source: "task-center-navigation-detail-column",
      readOnly: reviewMainReadOnly,
    },
    claim,
  };
}

async function activateReviewMainPoDetailsTab(page, timeoutMs) {
  const tabSelectors = [
    "[role='tab']",
    ".sapMITBFilter",
    ".sapMITBText",
  ];
  const waitMs = Math.max(10000, Math.min(60000, Number(timeoutMs) || 30000));
  const startedAt = Date.now();
  const observedTabTexts = new Set();
  const activationStates = [];

  while (Date.now() - startedAt < waitMs) {
    const existingFrame = await findReviewMainPoDetailsTarget(page);
    if (existingFrame) return existingFrame;

    let activated = false;
    for (const target of listTargets(page)) {
      for (const selector of tabSelectors) {
        const candidates = target.locator(selector);
        const count = await candidates.count().catch(() => 0);
        for (let index = 0; index < Math.min(count, 80); index += 1) {
          const candidate = candidates.nth(index);
          if (!await candidate.isVisible().catch(() => false)) continue;
          const text = normalizeComparable(await candidate.innerText().catch(() => ""));
          if (text) observedTabTexts.add(text.slice(0, 120));
          if (text !== "po details") continue;
          await candidate.scrollIntoViewIfNeeded().catch(() => {});
          const state = await candidate.evaluate((element) => {
            const root = element.closest("[role='tab'], .sapMITBFilter") || element;
            const rootClass = String(root.className || "");
            const selected = root.getAttribute("aria-selected") === "true"
              || /(?:^|\s)sapMITBSelected(?:\s|$)/.test(rootClass);
            const core = globalThis.sap?.ui?.getCore?.();
            const controlId = root.getAttribute("data-sap-ui") || root.id
              || element.getAttribute("data-sap-ui") || element.id || "";
            const control = controlId && core?.byId ? core.byId(controlId) : null;
            const controlType = control?.getMetadata?.()?.getName?.() || "";
            const key = String(control?.getKey?.() || root.getAttribute("data-key") || "");
            let owner = control;
            let ownerType = controlType;
            let expanded = null;
            let usedUi5Selection = false;
            for (let depth = 0; owner && depth < 6; depth += 1) {
              ownerType = owner?.getMetadata?.()?.getName?.() || ownerType;
              if (typeof owner.getExpanded === "function") {
                expanded = Boolean(owner.getExpanded());
              }
              if (key && typeof owner.setSelectedKey === "function") {
                owner.setSelectedKey(key);
                usedUi5Selection = true;
              } else if (control && typeof owner.setSelectedItem === "function") {
                owner.setSelectedItem(control);
                usedUi5Selection = true;
              }
              if (typeof owner.setExpanded === "function" && owner.getExpanded?.() === false) {
                owner.setExpanded(true);
                expanded = true;
              }
              owner = owner.getParent?.() || null;
            }
            core?.applyChanges?.();
            if (!selected && !usedUi5Selection) {
              root.dispatchEvent(new MouseEvent("click", {
                bubbles: true,
                cancelable: true,
                composed: true,
                view: window,
              }));
            }
            return {
              rootId: root.id || "",
              rootClass: rootClass.slice(0, 180),
              role: root.getAttribute("role") || "",
              selected,
              controlId,
              controlType,
              ownerType,
              key,
              expanded,
              usedUi5Selection,
            };
          }).catch((error) => ({ error: String(error?.message || error).slice(0, 240) }));
          activationStates.push(state);
          activated = true;
          break;
        }
        if (activated) break;
      }
      if (activated) break;
    }

    if (activated) {
      const detailFrame = await waitFor(async () => {
        return await findReviewMainPoDetailsTarget(page);
      }, Math.min(30000, Math.max(1000, waitMs - (Date.now() - startedAt))), 300).then(async () => {
        return await findReviewMainPoDetailsTarget(page);
      }).catch(() => null);
      if (detailFrame) return detailFrame;
    }
    await pageWait(page, 500);
  }

  throw new Error(
    "Review Main Ticket Resolution opened, but the PO DETAILS tab/table did not become ready. " +
    `Visible controls: ${Array.from(observedTabTexts).slice(0, 30).join(" | ") || "none"}. ` +
    `Activation: ${JSON.stringify(activationStates.slice(-4))}.`
  );
}

async function findReviewMainPoDetailsTarget(page) {
  for (const target of listTargets(page)) {
    const detected = await target.evaluate(() => {
      const normalize = (value) => String(value ?? "")
        .replace(/\s+/g, " ")
        .trim();
      const bodyText = normalize(document.body?.textContent);
      if (!/Review Main Ticket Resolution/i.test(bodyText)) return false;

      const table = document.querySelector(
        "#__xmlview3--table, [id$='--table'].sapUiTable, " +
        "[id*='smartTable.PODetails'] .sapUiTable, .sapUiTable"
      );
      if (!table) return false;
      const hasPoColumn = Boolean(document.querySelector(
        "[data-sap-ui-colid*='PODetails-POContractNumber'], " +
        "[data-sap-ui-colid$='-POContractNumber']"
      )) || /PO\s*\/\s*Contract\s*No|POContractNumber/i.test(normalize(table.textContent));
      const hasWorkingColumn = Boolean(document.querySelector(
        "[data-sap-ui-colid*='PODetails-POsWithItemAttributes_workingNumber'], " +
        "[data-sap-ui-colid$='-workingNumber'], [data-sap-ui-colid*='workingNumber']"
      )) || /Working\s*No|Working\s*Number/i.test(normalize(table.textContent));
      return hasPoColumn && hasWorkingColumn;
    }).catch((error) => {
      if (isTicketOwnerBrowserInterruption(error, page)) throw error;
      return false;
    });
    if (detected) return target;
  }
  return null;
}

async function findVisibleTicketOwnerTaskCenterRow(page, task) {
  const caseNumber = normalizeComparable(task?.caseNumber);
  const taskType = normalizeComparable(task?.taskType);
  if (!caseNumber) return null;
  const escapedCaseNumber = caseNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exactCasePattern = new RegExp(`(^|[^a-z0-9])${escapedCaseNumber}($|[^a-z0-9])`, "i");
  const exactTaskTypePattern = taskType
    ? new RegExp(taskType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
    : null;

  for (const target of listTargets(page)) {
    const rows = target.locator(TASK_ROW_SELECTOR);
    const count = await rows.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const row = rows.nth(index);
      if (!await row.isVisible().catch(() => false)) continue;
      const text = normalizeComparable(await row.innerText().catch(() => ""));
      if (
        exactCasePattern.test(text)
        && (!taskType || text.includes(taskType))
      ) {
        // SAP UI5 recycles virtual-list row nodes and their clone IDs while
        // scrolling. Returning rows.nth(index) can therefore click another
        // Case after a re-render. Keep a query-based Locator so Playwright
        // resolves the exact Case + Task Type again at click time.
        let stableRows = rows.filter({ hasText: exactCasePattern });
        if (exactTaskTypePattern) {
          stableRows = stableRows.filter({ hasText: exactTaskTypePattern });
        }
        const stableRow = stableRows.first();
        return {
          target,
          row: stableRow,
          rowId: await row.getAttribute("id").catch(() => ""),
          text,
        };
      }
    }
  }
  return null;
}

async function moveTaskCenterRowsViewport(page, mode = "advance") {
  for (const target of listTargets(page)) {
    const state = await target.evaluate(({ rowSelector, scrollMode }) => {
      const unique = (values) => [...new Set(values.filter(Boolean))];
      const firstTaskRow = document.querySelector(rowSelector);
      const rowAncestors = [];
      for (let element = firstTaskRow?.parentElement; element; element = element.parentElement) {
        rowAncestors.push(element);
      }
      const candidates = unique([
        ...document.querySelectorAll([
          "[id$='---worklist--page-contentWrapper']",
          "[id*='worklist--page-contentWrapper']",
          ".sapFDynamicPageContentWrapper.sapUiScrollDelegate",
          "[id*='inboxTable-scrollCont']",
          "[id*='inboxTable'] .sapMList",
          "[id*='inboxTable'] .sapMListUl",
          "[id*='inboxTable'] .sapMListTbl",
          ".sapMPageEnableScrolling",
          ".sapUiTableCCnt",
          ".sapUiTableVSb",
        ].join(", ")),
        ...rowAncestors,
        document.scrollingElement,
      ]).map((element) => {
        const maxScroll = Math.max(
          0,
          Number(element?.scrollHeight || 0) - Number(element?.clientHeight || 0)
        );
        const marker = `${element?.id || ""} ${element?.className || ""}`;
        return {
          element,
          maxScroll,
          score:
            (firstTaskRow && element?.contains?.(firstTaskRow) ? 1000 : 0)
            + (/inboxTable/i.test(marker) ? 500 : 0)
            + Math.min(100, maxScroll / 1000),
        };
      }).filter((item) => item.maxScroll > 1)
        .sort((left, right) => right.score - left.score);

      const selected = candidates[0];
      if (!selected) {
        return {
          changed: false,
          atEnd: true,
          before: 0,
          after: 0,
          maxScroll: 0,
          marker: "",
        };
      }

      const element = selected.element;
      const before = Number(element.scrollTop || 0);
      const next = scrollMode === "reset"
        ? 0
        : Math.min(
          selected.maxScroll,
          before + Math.max(240, Math.floor(Number(element.clientHeight || 0) * 0.8))
        );
      element.scrollTop = next;
      element.dispatchEvent(new Event("scroll", { bubbles: true }));
      const after = Number(element.scrollTop || 0);
      return {
        changed: Math.abs(after - before) > 1,
        atEnd: after >= selected.maxScroll - 1,
        before,
        after,
        maxScroll: selected.maxScroll,
        marker: `${element.id || ""} ${element.className || ""}`.trim(),
      };
    }, { rowSelector: TASK_ROW_SELECTOR, scrollMode: mode }).catch(() => null);
    if (state && (state.maxScroll > 0 || state.changed)) {
      return state;
    }
  }
  return {
    changed: false,
    atEnd: true,
    before: 0,
    after: 0,
    maxScroll: 0,
    marker: "",
  };
}

async function findTicketOwnerTaskCenterRow(page, task, timeoutMs) {
  const effectiveTimeoutMs = Math.max(5000, Number(timeoutMs) || 0);
  const startedAt = Date.now();
  let match = await findVisibleTicketOwnerTaskCenterRow(page, task);
  if (match) return match;

  // The local desktop helper discovers Task Center rows by reading the current
  // viewport and scrolling the inbox when no unprocessed row is visible. The
  // server detail queue starts from a pre-filtered task snapshot, so rewind the
  // same virtual list and scan it one viewport at a time for the exact Case and
  // Task Type. Do not use the Task Center search box here.
  await moveTaskCenterRowsViewport(page, "reset");
  await pageWait(page, 500);

  let stagnantRounds = 0;
  while (Date.now() - startedAt < effectiveTimeoutMs && stagnantRounds < 2) {
    match = await findVisibleTicketOwnerTaskCenterRow(page, task);
    if (match) return match;

    const scrollState = await moveTaskCenterRowsViewport(page, "advance");
    if (scrollState.changed) {
      stagnantRounds = 0;
      await pageWait(page, 700);
      continue;
    }
    stagnantRounds += 1;
    await pageWait(page, 350);
  }

  return await findVisibleTicketOwnerTaskCenterRow(page, task);
}

async function claimTaskIfAvailable(page) {
  const claimSelectors = [
    "button:has-text(\"Claim\")",
    "[role='button']:has-text(\"Claim\")",
    "text=Claim",
  ];
  if (!await anyVisible(page, claimSelectors)) {
    return {
      clicked: false,
      reason: "Claim button was not visible; the task may already be claimed.",
    };
  }

  await clickFirstVisible(page, claimSelectors);
  await pageWait(page, 900);
  return {
    clicked: true,
  };
}

async function openSelectedTaskInApp(page, timeoutMs, options = {}) {
  const context = page.context();
  const beforeUrl = page.url();
  const beforePages = context.pages().filter((candidate) => !candidate.isClosed());
  const directOpenSelectors = [
    "button:has-text(\"Open in App\")",
    "[role='button']:has-text(\"Open in App\")",
  ];
  const actionMenuButtonSelectors = [
    "button[id*='responseOptionsButtonMenu'][id$='-arrowButton']",
    "[id*='responseOptionsButtonMenu'] button[aria-label='Open Menu']",
    "button[title='Open Menu'][aria-haspopup='menu']",
    "button[aria-label='Open Menu'][aria-haspopup='menu']",
  ];
  const openInAppMenuItemSelectors = [
    "li.sapMMenuItem:has-text(\"Open in App\")",
    "[role='menuitem']:has-text(\"Open in App\")",
    ".sapMMenuItemText:text-is(\"Open in App\")",
    "li.sapMMenuItem:has-text(\"Open\")",
    "[role='menuitem']:has-text(\"Open\")",
  ];

  if (!await anyVisible(page, directOpenSelectors)) {
    // After Claim, Task Center can render "Open in App" asynchronously. Wait
    // for either supported entry point instead of committing immediately to
    // the action-menu path and then overlooking the late direct button.
    await waitForAny(
      page,
      [...directOpenSelectors, ...actionMenuButtonSelectors],
      timeoutMs
    );
  }
  if (await anyVisible(page, directOpenSelectors)) {
    await clickFirstVisible(page, directOpenSelectors);
  } else {
    await clickFirstVisible(page, actionMenuButtonSelectors);
    await waitForAny(page, openInAppMenuItemSelectors, normalizeBrowserPageTimeoutMs(timeoutMs));
    await clickFirstVisible(page, openInAppMenuItemSelectors);
  }

  const opened = await waitForOpenInAppTarget(page, beforePages, beforeUrl, timeoutMs);
  await opened.appPage.waitForLoadState("domcontentloaded", { timeout: normalizeBrowserPageTimeoutMs(timeoutMs) }).catch(() => {});
  const activatedReviewMainFrame = options.activateReviewMainPoDetails === true
    ? await activateReviewMainPoDetailsTab(opened.appPage, Math.min(timeoutMs, 60000))
    : null;
  const detailFrame = activatedReviewMainFrame
    || opened.detailFrame
    || await waitForBusinessDetailReady(opened.appPage, timeoutMs);

  return {
    ...opened,
    detailFrame,
    summary: {
      openedIn: opened.openedIn,
      finalUrl: opened.appPage.url(),
      title: await safeTitle(opened.appPage),
      frameUrl: typeof detailFrame?.url === "function" ? detailFrame.url() : "",
      ...(options.source ? { source: options.source } : {}),
      ...(options.readOnly === true ? { readOnly: true } : {}),
    },
  };
}

async function waitForOpenInAppTarget(page, beforePages, beforeUrl, timeoutMs, expectedTask = null) {
  const context = page.context();
  const startedAt = Date.now();
  const waitMs = Math.min(normalizeBrowserPageTimeoutMs(timeoutMs), 60000);
  while (Date.now() - startedAt < waitMs) {
    const livePages = context.pages().filter((candidate) => !candidate.isClosed());
    for (const candidate of livePages) {
      const detailFrame = await findTicketBusinessFrame(candidate, expectedTask);
      if (detailFrame) {
        return {
          appPage: candidate,
          detailFrame,
          openedIn: candidate === page
            ? (page.url() !== beforeUrl ? "same_page_navigation" : "same_page")
            : "popup",
        };
      }
    }

    const popupCandidate = livePages.find((candidate) => {
      if (candidate === page) return false;
      return !beforePages.includes(candidate);
    });
    if (popupCandidate) {
      return {
        appPage: popupCandidate,
        openedIn: "popup",
      };
    }

    if (page.url() !== beforeUrl || await isPotentialOpenInAppSurface(page)) {
      return {
        appPage: page,
        openedIn: page.url() !== beforeUrl ? "same_page_navigation" : "same_page",
      };
    }

    await pageWait(page, 250);
  }

  throw new Error(`Open in App did not create a usable target within ${waitMs}ms.`);
}

async function waitForTaskInboxDetailReady(page, timeoutMs) {
  const waitMs = normalizeBrowserPageTimeoutMs(timeoutMs);
  const ready = await waitFor(async () => await anyVisible(page, [
    "#application-taskcenter-display-component---detail--closeButton",
    "[id$='---detail--closeButton']",
    "#application-taskcenter-display-component---detail--openTaskButton",
    "[id$='---detail--openTaskButton']",
    "[id*='---detail--detailsObjectPageDynamicHeaderTitle-_actionsToolbar']",
  ]), waitMs, 350).then(() => true).catch((error) => {
    if (isTicketOwnerBrowserInterruption(error, page)) {
      throw error;
    }
    return false;
  });

  if (!ready) {
    const debug = await collectPageDebug(page);
    throw new Error(`Task Center ticket detail did not become ready. Debug: ${JSON.stringify(debug)}`);
  }
  await pageWait(page, 500);
}

async function waitForBusinessDetailReady(page, timeoutMs, expectedTask = null) {
  let detailFrame = null;
  const waitMs = normalizeBrowserPageTimeoutMs(timeoutMs);
  const ready = await waitFor(async () => {
    detailFrame = await findTicketBusinessFrame(page, expectedTask);
    return Boolean(detailFrame);
  }, waitMs, 350).then(() => true).catch((error) => {
    if (isTicketOwnerBrowserInterruption(error, page)) {
      throw error;
    }
    return false;
  });

  if (!ready || !detailFrame) {
    const debug = await collectPageDebug(page);
    throw new Error(`Open in App did not expose a ticket business detail frame. Debug: ${JSON.stringify(debug)}`);
  }
  await pageWait(page, 500);
  return detailFrame;
}

async function findTicketBusinessFrame(page, expectedTask = null) {
  const expectedReviewMain = isReviewMainTicketResolutionTask(expectedTask);
  for (const target of listTargets(page)) {
    const detected = await target.evaluate(({ expectedReviewMainTask }) => {
      const textOf = (element) => String(element?.innerText || element?.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      const bodyText = textOf(document.body);
      if (!bodyText) {
        return false;
      }

      const hasRequestObjectPage = Boolean(
        document.getElementById("__component1---ObjectPage")
        || document.getElementById("__component0---ObjectPage")
        || document.querySelector("[id$='---ObjectPage']")
      ) && /Provide Feedback|Proceed with Request|PO Information|Working No#|BTP Ticket Number/i.test(bodyText);
      const requestAreaTaskType = textOf(document.getElementById("__title0-inner"));
      const requestAreaHeader = document.getElementById("__xmlview3--header-innerTitle")
        || document.querySelector("[id$='--header-innerTitle']");
      const hasReviewTicketStructure = Boolean(requestAreaHeader)
        && /Case Number\s*:/i.test(textOf(requestAreaHeader))
        && Boolean(
          document.querySelector("[id*='smartTable.PODetails'], [id*='section.PODetails']")
        );
      const hasReviewTicketPoDetails = Boolean(
        document.querySelector("[id*='smartTable.PODetails'], [id*='section.PODetails']")
        || document.querySelector("[data-sap-ui-colid*='smartTable.PODetails-POContractNumber']")
        || (
          document.querySelector(".sapUiTable, [id$='--table']")
          && /PO\s*\/\s*Contract\s*No/i.test(bodyText)
          && /Working\s*(?:No|Number)/i.test(bodyText)
        )
      ) && (
        expectedReviewMainTask
        || /Review (Main|Sub)-Ticket Resolution/i.test(`${requestAreaTaskType} ${bodyText}`)
      );
      const requestArea = document.getElementById("__xmlview3--smartfield.requestArea-text")
        || document.querySelector("[id$='--smartfield.requestArea-text']");
      const hasRequestAreaObjectPage = /^(Handle Request|Provide Information)$/i.test(requestAreaTaskType)
        && Boolean(requestAreaHeader)
        && Boolean(requestArea);

      return hasRequestObjectPage
        || (hasReviewTicketStructure && expectedReviewMainTask)
        || hasReviewTicketPoDetails
        || hasRequestAreaObjectPage;
    }, { expectedReviewMainTask: expectedReviewMain }).catch((error) => {
      if (isTicketOwnerBrowserInterruption(error, page)) {
        throw error;
      }
      return false;
    });

    if (detected) {
      return target;
    }
  }
  return null;
}

async function waitForOpenInAppReady(page, timeoutMs) {
  const ready = await waitFor(async () => {
    const bodyText = await readAllBodyText(page);
    const lowered = bodyText.toLowerCase();
    const textLength = normalizeText(bodyText).length;
    return textLength > 120 && (
      lowered.includes("provide feedback") ||
      lowered.includes("review main ticket resolution") ||
      lowered.includes("review sub-ticket resolution") ||
      lowered.includes("handle request") ||
      lowered.includes("provide information") ||
      lowered.includes("po number") ||
      lowered.includes("working number") ||
      lowered.includes("object status") ||
      lowered.includes("request")
    );
  }, Math.max(timeoutMs, 60000), 500).then(() => true).catch((error) => {
    if (isTicketOwnerBrowserInterruption(error, page)) {
      throw error;
    }
    return false;
  });

  if (!ready) {
    const debug = await collectPageDebug(page);
    throw new Error(`Open in App 页面已打开，但没有识别到 ticket 明细内容。Debug: ${JSON.stringify(debug)}`);
  }
  await pageWait(page, 500);
}

async function readTicketDetail(page, task, timeoutMs, detailFrame = null) {
  await page.waitForLoadState("domcontentloaded", { timeout: normalizeBrowserPageTimeoutMs(timeoutMs) }).catch((error) => {
    if (isTicketOwnerBrowserInterruption(error, page)) {
      throw error;
    }
  });
  const targetFrame = detailFrame || await waitForBusinessDetailReady(page, timeoutMs, task);
  await expandTicketDetailSections(targetFrame);
  if (isEarlyHoldShipmentProvideFeedbackTask(task)) {
    await prepareEarlyHoldShipmentSections(targetFrame);
  }
  const structured = await waitForStructuredTicketFields(targetFrame, task, timeoutMs);
  const reviewMainTable = isReviewMainTicketResolutionTask(task)
    ? await collectReviewMainPoDetailsFromUi5Table(targetFrame, { timeoutMs })
    : null;
  if (isReviewMainTicketResolutionTask(task) && (
    !reviewMainTable?.supported
    || !reviewMainTable?.complete
    || reviewMainTable.missingWorkingNumberCount > 0
  )) {
    throw new Error(
      `Review Main Ticket Resolution PO Details 读取不完整：` +
      `已读取 ${reviewMainTable?.poItems?.length || 0}/${reviewMainTable?.totalRowCount || 0} 行，` +
      `Working Number 为空 ${reviewMainTable?.missingWorkingNumberCount || 0} 行。`
    );
  }
  const text = await collectTicketDetailText(page, targetFrame);
  const textFields = extractTicketFieldsFromText(text, task);
  const fields = applyReviewMainTableFields(
    mergeTicketFields(textFields, structured.fields),
    reviewMainTable
  );
  return {
    fields,
    detailKind: structured.kind,
    reviewMainTable,
    rawTextSnippet: normalizeText(text).slice(0, 1000),
  };
}

export function applyReviewMainTableFields(fields, reviewMainTable) {
  const merged = { ...(fields || {}) };
  const authoritativePoItems = normalizeTicketPoItems(reviewMainTable?.poItems);
  if (authoritativePoItems.length === 0) {
    return merged;
  }

  // The preliminary text/DOM snapshot is taken before the virtual UI5 table
  // scan and can retain stale Working Number values. A complete table scan is
  // the authoritative source for B-class PO/Working pairs, so replace instead
  // of merging with the earlier snapshot (normalizeTicketPoItems is first-wins).
  merged.poItems = authoritativePoItems;
  merged.poNumbers = authoritativePoItems.map((item) => item.poNumber);
  merged.poNumber = authoritativePoItems[0]?.poNumber || merged.poNumber || "";
  merged.workingNumber = authoritativePoItems[0]?.workingNumber || merged.workingNumber || "";
  return merged;
}

export async function collectReviewMainPoDetailsFromUi5Table(target, options = {}) {
  if (!target || typeof target.evaluate !== "function") {
    return {
      supported: false,
      complete: false,
      reason: "missing-page-target",
      poItems: [],
      totalRowCount: 0,
      scanCount: 0,
    };
  }

  const timeoutMs = Math.max(
    5000,
    Math.min(60000, normalizeBrowserPageTimeoutMs(options.timeoutMs, 30000))
  );
  return await target.evaluate(async ({ hardTimeoutMs }) => {
    const startedAt = Date.now();
    const deadlineAt = startedAt + hardTimeoutMs;
    const normalize = (value) => String(value ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const normalizePo = (value) => {
      const text = normalize(value);
      return text.match(/\b(?:0\d{8,11}|[1-9]\d{8,11})\b/)?.[0] || "";
    };
    const isVisible = (node) => {
      if (!node || !(node instanceof Element)) return false;
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return node.isConnected
        && node.getClientRects().length > 0
        && rect.width > 0
        && rect.height > 0
        && style.display !== "none"
        && style.visibility !== "hidden";
    };
    const waitForRender = async () => {
      await Promise.race([
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        new Promise((resolve) => setTimeout(resolve, 250)),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 180));
    };
    const readObjectField = (source, exactKeys, suffixes, depth = 0, seen = new Set()) => {
      if (!source || typeof source !== "object" || depth > 4 || seen.has(source)) return "";
      seen.add(source);
      for (const key of exactKeys) {
        const value = source[key];
        if (value != null && typeof value !== "object" && normalize(value)) return normalize(value);
      }
      for (const [key, value] of Object.entries(source)) {
        const lowered = key.toLowerCase();
        if (
          suffixes.some((suffix) => lowered === suffix || lowered.endsWith(`_${suffix}`))
          && value != null
          && typeof value !== "object"
          && normalize(value)
        ) {
          return normalize(value);
        }
      }
      for (const value of Object.values(source)) {
        if (!value || typeof value !== "object") continue;
        const nested = readObjectField(value, exactKeys, suffixes, depth + 1, seen);
        if (nested) return nested;
      }
      return "";
    };
    // UI5 OData row contexts can expose a nested Working Number that does not
    // belong to the context's PO. Treat contexts as PO discovery only and use
    // the two cells from the same rendered table row as the authoritative pair.
    const bindingPoNumbers = new Set();
    const renderedItemsByPo = new Map();
    const addRenderedItem = (poValue, workingValue) => {
      const poNumber = normalizePo(poValue);
      if (!poNumber) return;
      const workingNumber = normalize(workingValue);
      const current = renderedItemsByPo.get(poNumber) || {
        poNumber,
        workingNumber: "",
        factoryCode: "",
      };
      current.workingNumber = workingNumber || current.workingNumber;
      renderedItemsByPo.set(poNumber, current);
    };

    const core = globalThis.sap?.ui?.getCore?.();
    const tableNodes = Array.from(document.querySelectorAll(
      "#__xmlview3--table, [id$='--table'].sapUiTable, [id*='smartTable.PODetails'] .sapUiTable, .sapUiTable"
    ));
    const tableNode = tableNodes.find((node) => {
      const markup = `${node.id || ""} ${node.textContent || ""}`;
      return /PODetails|PO\s*\/\s*Contract\s*No|POContractNumber/i.test(markup)
        || Boolean(node.querySelector("[data-sap-ui-colid*='POContractNumber']"));
    }) || null;
    if (!tableNode) {
      return {
        supported: false,
        complete: false,
        reason: "po-details-table-not-found",
        poItems: [],
        totalRowCount: 0,
        scanCount: 0,
        elapsedMs: Date.now() - startedAt,
      };
    }

    const table = tableNode.id && core?.byId ? core.byId(tableNode.id) : null;
    const binding = table?.getBinding?.("rows") || null;
    const bodyText = normalize(document.body?.textContent);
    const headerCount = Number(bodyText.match(/PO\s*Details\s*\((\d+)\)/i)?.[1] || 0);
    let bindingLength = Math.max(0, Number(binding?.getLength?.()) || 0);
    let totalRowCount = headerCount || bindingLength;
    let visibleRowCount = Math.max(1, Number(table?.getVisibleRowCount?.()) || 10);
    let bindingLengthFinal = typeof binding?.isLengthFinal === "function"
      ? Boolean(binding.isLengthFinal())
      : true;
    let scanCount = 0;
    let firstVisibleRow = 0;
    let stagnantCount = 0;
    let lastSignature = "";

    const collectBindingObjects = () => {
      if (!binding || typeof binding.getContexts !== "function") return;
      const requestedLength = Math.max(totalRowCount, bindingLength, visibleRowCount, 1);
      let contexts = [];
      try {
        contexts = binding.getContexts(0, requestedLength) || [];
      } catch {
        contexts = [];
      }
      for (const context of contexts) {
        let record = null;
        try {
          record = context?.getObject?.() || null;
        } catch {
          record = null;
        }
        if (!record) continue;
        const poNumber = readObjectField(
          record,
          ["POContractNumber", "poContractNumber"],
          ["pocontractnumber"]
        );
        if (poNumber) bindingPoNumbers.add(normalizePo(poNumber));
      }
    };
    const collectRenderedRows = () => {
      const rows = Array.from(tableNode.querySelectorAll(
        "tr[role='row'], tr.sapUiTableRow, tr.sapMListTblRow"
      )).filter(isVisible);
      for (const row of rows) {
        const poCell = row.querySelector(
          "[data-sap-ui-colid*='smartTable.PODetails-POContractNumber'], " +
          "[data-sap-ui-colid$='-POContractNumber'], td[aria-colindex='2']"
        );
        if (!poCell) continue;
        const workingCell = row.querySelector(
          "[data-sap-ui-colid*='smartTable.PODetails-POsWithItemAttributes_workingNumber'], " +
          "[data-sap-ui-colid$='-workingNumber'], [data-sap-ui-colid*='workingNumber']"
        );
        addRenderedItem(poCell.textContent, workingCell?.textContent || "");
      }
    };

    while (Date.now() < deadlineAt && scanCount < 160) {
      if (table && typeof table.setFirstVisibleRow === "function") {
        table.setFirstVisibleRow(firstVisibleRow);
        core?.applyChanges?.();
      }
      await waitForRender();
      scanCount += 1;
      bindingLength = Math.max(bindingLength, Number(binding?.getLength?.()) || 0);
      totalRowCount = headerCount || bindingLength || totalRowCount;
      visibleRowCount = Math.max(1, Number(table?.getVisibleRowCount?.()) || visibleRowCount);
      bindingLengthFinal = typeof binding?.isLengthFinal === "function"
        ? Boolean(binding.isLengthFinal())
        : bindingLengthFinal;
      collectBindingObjects();
      collectRenderedRows();

      const poItems = Array.from(renderedItemsByPo.values());
      const signature = poItems.map((item) => `${item.poNumber}:${item.workingNumber}`).join("|");
      stagnantCount = signature === lastSignature ? stagnantCount + 1 : 0;
      lastSignature = signature;
      if (totalRowCount > 0 && poItems.length >= totalRowCount) break;

      const maxFirstVisibleRow = totalRowCount > 0
        ? Math.max(0, totalRowCount - visibleRowCount)
        : firstVisibleRow + visibleRowCount;
      const nextFirstVisibleRow = Math.min(
        maxFirstVisibleRow,
        firstVisibleRow + Math.max(1, visibleRowCount - 1)
      );
      if (nextFirstVisibleRow === firstVisibleRow) {
        if (stagnantCount >= 3) break;
      } else {
        firstVisibleRow = nextFirstVisibleRow;
      }
      if (stagnantCount >= 8) break;
    }

    if (table && typeof table.setFirstVisibleRow === "function") {
      table.setFirstVisibleRow(0);
      core?.applyChanges?.();
    }
    const poItems = Array.from(renderedItemsByPo.values());
    return {
      supported: true,
      complete: totalRowCount > 0
        ? poItems.length >= totalRowCount
        : poItems.length > 0,
      reason: poItems.length > 0 ? "ui5-po-details-rendered-row-read" : "po-details-empty",
      poItems,
      bindingPoCount: bindingPoNumbers.size,
      totalRowCount,
      bindingLength,
      bindingLengthFinal,
      visibleRowCount,
      scanCount,
      missingWorkingNumberCount: poItems.filter((item) => !item.workingNumber).length,
      elapsedMs: Date.now() - startedAt,
    };
  }, { hardTimeoutMs: timeoutMs });
}

async function waitForStructuredTicketFields(targetFrame, task, timeoutMs) {
  let latest = await extractTicketFieldsFromBusinessFrame(targetFrame, task);
  const startedAt = Date.now();
  const waitMs = normalizeBrowserPageTimeoutMs(timeoutMs);

  while (!isStructuredTicketFieldsReady(latest, task) && Date.now() - startedAt < waitMs) {
    await pageWait(targetFrame, 500);
    await expandTicketDetailSections(targetFrame);
    latest = await extractTicketFieldsFromBusinessFrame(targetFrame, task);
  }

  return latest;
}

function isStructuredTicketFieldsReady(structured, task) {
  const fields = structured?.fields || {};
  const taskType = normalizeComparable(fields.taskType || task?.taskType);
  if (taskType.includes("provide feedback")) {
    return Boolean(
      normalizeText(fields.caseNumber) &&
      normalizeText(fields.request) &&
      normalizeText(fields.poNumber) &&
      normalizeText(fields.workingNumber)
    );
  }

  if (taskType.includes("handle request")) {
    return Boolean(
      normalizeText(fields.caseNumber) &&
      normalizeText(fields.request) &&
      normalizeText(fields.poNumber)
    );
  }

  if (taskType.includes("review main ticket resolution")) {
    const poItems = Array.isArray(fields.poItems)
      ? fields.poItems.filter((item) => normalizeText(item?.poNumber))
      : [];
    return Boolean(
      normalizeText(fields.caseNumber) &&
      normalizeText(fields.request) &&
      poItems.length > 0 &&
      poItems.every((item) => normalizeText(item?.workingNumber))
    );
  }

  if (taskType.includes("review sub-ticket resolution")) {
    return Boolean(
      normalizeText(fields.caseNumber) &&
      normalizeText(fields.request) &&
      normalizeText(fields.poNumber)
    );
  }

  return Boolean(
    normalizeText(fields.caseNumber) ||
    normalizeText(fields.poNumber) ||
    normalizeText(fields.workingNumber)
  );
}

async function collectTicketDetailText(page, detailFrame = null) {
  const textParts = [];
  const initialText = detailFrame
    ? await detailFrame.locator("body").innerText({ timeout: 3000 }).catch(() => "")
    : await readAllBodyText(page);
  appendUniqueText(textParts, initialText);

  const detailSectionLabels = [
    "PO Information",
    "Customer Information",
    "Product Information",
    "Release",
    "Unrelease",
    "Information",
  ];

  for (const label of detailSectionLabels) {
    const clicked = detailFrame
      ? await clickFirstVisibleTextInTarget(detailFrame, label)
      : await clickFirstVisibleText(page, label);
    if (!clicked) {
      continue;
    }
    await pageWait(page, 700);
    const nextText = detailFrame
      ? await detailFrame.locator("body").innerText({ timeout: 3000 }).catch(() => "")
      : await readAllBodyText(page);
    appendUniqueText(textParts, nextText);
  }

  return textParts.join("\n");
}

async function expandTicketDetailSections(target) {
  const showMoreSelectors = [
    "[id$='--seeMore']:has-text(\"Show More\")",
    "[id*='PODetails--seeMore']:has-text(\"Show More\")",
    "button:has-text(\"Show More\")",
  ];

  for (let attempt = 0; attempt < 4; attempt += 1) {
    let clicked = false;
    for (const selector of showMoreSelectors) {
      const button = target.locator(selector).first();
      if (!await button.isVisible().catch(() => false)) {
        continue;
      }
      await button.scrollIntoViewIfNeeded().catch(() => {});
      await button.click({ timeout: 5000 }).catch(() => {});
      clicked = true;
      break;
    }
    if (!clicked) {
      return;
    }
    await pageWait(target, 700);
  }
}

async function prepareEarlyHoldShipmentSections(target) {
  if (!target || typeof target.locator !== "function") {
    return;
  }
  const selectors = [
    "[id*='--requestedUpdateTable']",
    "[id*='--outcomeTable']",
    "[id*='--listComments']",
  ];
  for (const selector of selectors) {
    const section = target.locator(selector).first();
    if (await section.count().catch(() => 0) <= 0) {
      continue;
    }
    await section.scrollIntoViewIfNeeded().catch(() => {});
    await pageWait(target, 250);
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
    const normalizePoddValue = (value) => {
      const cleaned = cleanValue(value);
      const sapDate = cleaned.match(/^\/Date\((-?\d+)(?:[+-]\d+)?\)\/$/i);
      if (!sapDate) {
        return cleaned;
      }
      const date = new Date(Number(sapDate[1]));
      if (!Number.isFinite(date.getTime())) {
        return cleaned;
      }
      return new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(date);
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
        podd: normalizePoddValue(values.podd),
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
      const readResponsivePopinValue = (row, pattern) => {
        // SAP Horizon moves these columns into the following pop-in row at
        // narrower viewport widths, including the secured n8n browser.
        for (const root of [row, row?.nextElementSibling].filter(Boolean)) {
          const pairs = queryAll(root, ".sapMListTblSubCntRow");
          for (const pair of pairs) {
            const header = queryOne(pair, ".sapMListTblSubCntHdr");
            const headerIdentity = [
              header?.id,
              header?.getAttribute?.("title"),
              textOf(header),
            ].filter(Boolean).join(" ");
            if (!pattern.test(headerIdentity)) {
              continue;
            }
            return textOf(queryOne(pair, ".sapMListTblSubCntVal"));
          }
        }
        return "";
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
          )) || readResponsivePopinValue(row, /modeOfTransportExternal_name|Original\s*MOT/i),
          podd: textOf(semanticCell(
            "requestedUpdateTable-purchaseOrderDeliveryDate",
            indexes.podd
          )) || readResponsivePopinValue(row, /purchaseOrderDeliveryDate|\bPODD\b/i),
          requestReason: textOf(semanticCell(
            "requestedUpdateTable-RequestReasonLabel",
            indexes.requestReason
          )) || readResponsivePopinValue(row, /RequestReasonLabel|Request\s*Reason/i),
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

export async function extractTicketFieldsFromBusinessFrame(target, task) {
  const extracted = await target.evaluate(() => {
    const normalize = (value) => String(value ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const cleanValue = (value) => {
      const normalized = normalize(value);
      return /^(?:-|–)?\s*Empty Value$/i.test(normalized) ? "" : normalized;
    };
    const textOf = (element) => cleanValue(element?.innerText || element?.textContent || element?.value || "");
    const firstTextByIdSuffix = (root, suffix) => {
      const selector = `[id$="${suffix.replace(/["\\]/g, "\\$&")}"]`;
      return textOf(root.querySelector(selector));
    };
    const extractAfterLabel = (source, label, nextLabels = []) => {
      const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const escapedNext = nextLabels.map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      const boundary = escapedNext.length > 0
        ? `(?=\\s+(?:${escapedNext.join("|")})\\b|$)`
        : "(?=$)";
      const match = source.match(new RegExp(`${escapedLabel}\\s*:?\\s*(.+?)${boundary}`, "i"));
      return cleanValue(match?.[1] || "");
    };
    const poRegex = /\b(?:0\d{8,11}|[1-9]\d{8,11})\b/;
    const workingRegex = /\b(?:RC|AF)[A-Z0-9]{6,}\b/i;
    const firstPo = (value) => normalize(value).match(poRegex)?.[0] || "";
    const firstWorking = (value) => normalize(value).match(workingRegex)?.[0] || "";
    const readDomTextById = (id) => textOf(document.getElementById(id));
    const readControlValue = (id, contextFieldNames = []) => {
      const core = window.sap?.ui?.getCore?.();
      const control = core?.byId?.(id);
      if (control) {
        for (const method of ["getValue", "getText", "getSelectedKey"]) {
          try {
            const value = typeof control[method] === "function" ? cleanValue(control[method]()) : "";
            if (value) {
              return value;
            }
          } catch {}
        }

        try {
          const innerControls = typeof control.getInnerControls === "function" ? control.getInnerControls() : [];
          for (const innerControl of innerControls || []) {
            for (const method of ["getValue", "getText", "getSelectedKey"]) {
              try {
                const value = typeof innerControl?.[method] === "function" ? cleanValue(innerControl[method]()) : "";
                if (value) {
                  return value;
                }
              } catch {}
            }
          }
        } catch {}

        try {
          const contextObject = control.getBindingContext?.()?.getObject?.();
          for (const fieldName of contextFieldNames) {
            const value = cleanValue(contextObject?.[fieldName]);
            if (value) {
              return value;
            }
          }
        } catch {}
      }

      return readDomTextById(`${id}-text`) || readDomTextById(id);
    };
    const requestTypeLabels = {
      EHSH: "Early/Hold Shipment",
      TMC: "Transport Mode Change",
      MOT: "Transport Mode Change",
    };
    const requestAreaTaskType = readDomTextById("__title0-inner");
    const requestAreaHeaderText = readDomTextById("__xmlview3--header-innerTitle")
      || firstTextByIdSuffix(document, "--header-innerTitle");
    const requestArea = readControlValue("__xmlview3--smartfield.requestArea", [
      "requestArea",
      "RequestArea",
    ]) || readDomTextById("__xmlview3--smartfield.requestArea-text")
      || firstTextByIdSuffix(document, "--smartfield.requestArea-text");
    const reviewRequest = readControlValue("__xmlview3--smartfield.RequestCategory_ID", [
      "RequestCategory_ID",
      "requestCategory",
      "requestCategoryLabel",
    ]) || readDomTextById("__xmlview3--smartfield.RequestCategory_ID-text")
      || firstTextByIdSuffix(document, "--smartfield.RequestCategory_ID-text");
    const normalizedReviewTaskType = /^(Review Main Ticket Resolution|Review Sub-Ticket Resolution)$/i
      .exec(requestAreaTaskType)?.[1] || "";
    const requestAreaPoItems = [...new Set([
      readDomTextById("__field0-__clone41-text"),
      ...[...document.querySelectorAll(
        ".sapUiTableCellInner [id^='__field0-'][id$='-text'], .sapUiTableCellInner .sapUiCompSmartFieldValue"
      )].map((element) => textOf(element)),
    ].flatMap((value) => String(value || "").match(/\b(?:0\d{8,11}|[1-9]\d{8,11})\b/g) || []))]
      .map((poNumber) => ({ poNumber }));
    const requestAreaPoNumber = requestAreaPoItems[0]?.poNumber || "";
    const normalizedRequestAreaTaskType = /^(Handle Request|Provide Information)$/i
      .exec(requestAreaTaskType)?.[1] || "";
    if (normalizedRequestAreaTaskType && (requestAreaHeaderText || requestArea)) {
      const caseNumber = requestAreaHeaderText.match(/\bCase Number\s*:\s*([A-Z0-9-]+)/i)?.[1]
        || requestAreaHeaderText.match(/\b(?:GTS\d{4,}(?:-\d+)?|\d{7,9})\b/i)?.[0]
        || "";
      return {
        kind: normalizedRequestAreaTaskType.toLowerCase() === "provide information"
          ? "provide-information-object-page"
          : "handle-request-object-page",
        fields: {
          caseNumber,
          taskType: normalizedRequestAreaTaskType,
          request: requestArea,
          poNumber: requestAreaPoNumber,
          poItems: requestAreaPoItems,
          workingNumber: "",
          factoryCode: "",
        },
      };
    }
    const objectPage = document.getElementById("__component1---ObjectPage")
      || document.getElementById("__component0---ObjectPage")
      || document.querySelector("[id$='---ObjectPage']");

    if (objectPage) {
      const objectText = textOf(objectPage);
      const objectPageTaskType = readDomTextById("__title0-inner")
        || [
          "Update System and Proceed with Request",
          "Proceed with Request",
          "Provide Feedback",
        ].find((value) => objectText.includes(value))
        || "";
      const requestContext = window.sap?.ui?.getCore?.()
        ?.byId?.("__component1---ObjectPage--btpTicketNumberSmartField")
        ?.getBindingContext?.()
        ?.getObject?.();
      const requestTypeCode = cleanValue(requestContext?.requestTypeCode).toUpperCase();
      const objectPagePoItems = [...new Set([
        readControlValue("__component1---ObjectPage--purchaseOrderNumberSmartField", [
          "purchaseOrderNumber",
        ]),
        ...[...objectPage.querySelectorAll(
          "[id*='purchaseOrderNumberSmartField'], [data-sap-ui-colid*='POContractNumber']"
        )].flatMap((element) => (
          textOf(element).match(/\b(?:0\d{8,11}|[1-9]\d{8,11})\b/g) || []
        )),
      ].flatMap((value) => String(value || "").match(/\b(?:0\d{8,11}|[1-9]\d{8,11})\b/g) || []))]
        .map((poNumber) => ({ poNumber }));
      return {
        kind: objectPageTaskType === "Provide Feedback"
          ? "provide-feedback-object-page"
          : "request-object-page",
        fields: {
          caseNumber: readControlValue("__component1---ObjectPage--btpTicketNumberSmartField", [
            "BTPTicketNumber",
          ]) || firstTextByIdSuffix(document, "--btpTicketNumberSmartField-text"),
          taskType: objectPageTaskType,
          request: readDomTextById("__component1---ObjectPage--titleExpandedHeading-inner")
            || readDomTextById("__component1---ObjectPage--titleSnappedHeading-inner")
            || firstTextByIdSuffix(document, "--titleExpandedHeading-inner")
            || firstTextByIdSuffix(document, "--titleSnappedHeading-inner")
            || requestTypeLabels[requestTypeCode]
            || cleanValue(requestContext?.requestCategoryLabel)
            || cleanValue(requestContext?.RequestReasonLabel),
          poNumber: objectPagePoItems[0]?.poNumber || "",
          poItems: objectPagePoItems,
          workingNumber: readControlValue("__component1---ObjectPage--workingNumberSmartField", [
            "workingNumber",
          ]) || firstTextByIdSuffix(document, "--workingNumberSmartField-text"),
          factoryCode: readControlValue("__component1---ObjectPage--factoryCodeSmartField", [
            "factoryCode",
          ]) || firstTextByIdSuffix(document, "--factoryCodeSmartField-text"),
        },
      };
    }

    const root = document.querySelector("#__component1---App, [id$='--page'], body") || document.body;
    const rootText = textOf(root);
    const poDetails = document.querySelector("[id*='smartTable.PODetails']")
      || document.querySelector("[id*='section.PODetails']");
    const poDetailsText = textOf(poDetails);
    let poNumber = "";
    let workingNumber = "";
    let factoryCode = "";
    const poItems = [];

    const poRowRoot = poDetails || (normalizedReviewTaskType ? document : null);
    if (poRowRoot) {
      const headers = poDetails
        ? [...poDetails.querySelectorAll("th, td[role='columnheader'], [role='columnheader']")]
        .map((header) => textOf(header))
        .filter(Boolean)
        : [];
      const poIndex = headers.findIndex((header) => /PO\s*\/\s*Contract\s*No#?|PO\s*(?:No|Number)#?/i.test(header));
      const workingIndex = headers.findIndex((header) => /Working\s*(?:No|Number)#?/i.test(header));
      const factoryIndex = headers.findIndex((header) => /Factory/i.test(header));
      const rows = [...poRowRoot.querySelectorAll("tr[role='row'], tr.sapUiTableRow, tr.sapMListTblRow, [role='row']")];

      for (const row of rows) {
        const rowText = textOf(row);
        if (!rowText || /PO \/ Contract No#|Aggregator|Cost Validation/i.test(rowText)) {
          continue;
        }

        const semanticPoCell = row.querySelector?.(
          "[data-sap-ui-colid*='smartTable.PODetails-POContractNumber'], [data-sap-ui-colid$='-POContractNumber']"
        );
        const semanticWorkingCell = row.querySelector?.(
          "[data-sap-ui-colid*='smartTable.PODetails-POsWithItemAttributes_workingNumber'], [data-sap-ui-colid$='-workingNumber']"
        );
        const semanticFactoryCell = row.querySelector?.(
          "[data-sap-ui-colid*='factory'], [data-sap-ui-colid*='Factory']"
        );
        if (!poDetails && !semanticPoCell) {
          continue;
        }

        const cells = [...row.querySelectorAll("td, [role='gridcell'], .sapMListTblCell")]
          .map((cell) => textOf(cell));
        const rowPoNumber = semanticPoCell
          ? firstPo(textOf(semanticPoCell))
          : (poIndex >= 0 && cells[poIndex])
            ? firstPo(cells[poIndex])
          : (firstPo(cells.join(" ")) || firstPo(rowText));
        poNumber = poNumber || rowPoNumber;
        let rowWorkingNumber = semanticWorkingCell ? cleanValue(textOf(semanticWorkingCell)) : "";
        if (!rowWorkingNumber && workingIndex >= 0 && cells[workingIndex]) {
          rowWorkingNumber = cleanValue(cells[workingIndex]);
        }
        rowWorkingNumber = rowWorkingNumber || firstWorking(rowText);
        workingNumber = workingNumber || rowWorkingNumber;
        let rowFactoryCode = semanticFactoryCell ? cleanValue(textOf(semanticFactoryCell)) : "";
        if (!rowFactoryCode && factoryIndex >= 0 && cells[factoryIndex]) {
          rowFactoryCode = cleanValue(cells[factoryIndex]);
        }
        factoryCode = factoryCode || rowFactoryCode;
        if (rowPoNumber) {
          const existing = poItems.find((item) => item.poNumber === rowPoNumber);
          if (existing) {
            existing.workingNumber = existing.workingNumber || rowWorkingNumber;
            existing.factoryCode = existing.factoryCode || rowFactoryCode;
          } else {
            poItems.push({
              poNumber: rowPoNumber,
              workingNumber: rowWorkingNumber,
              factoryCode: rowFactoryCode,
            });
          }
        }
      }

      poNumber = poNumber || firstPo(poDetailsText);
      workingNumber = workingNumber || firstWorking(poDetailsText);
    }

    const taskType = normalizedReviewTaskType
      || rootText.match(/\bReview Main Ticket Resolution\b/i)?.[0]
      || rootText.match(/\bReview Sub-Ticket Resolution\b/i)?.[0]
      || "";
    const requestLabels = [
      "Request Category",
      "Subject",
      "Description",
      "PO Details",
      "Comments",
      "Related Documents",
      "Main Ticket Tracking",
      "Sub-Ticket Tracking",
    ];

    return {
      kind: normalize(taskType).toLowerCase() === "review main ticket resolution"
        ? "review-main-ticket-po-details"
        : "review-ticket-po-details",
      fields: {
        caseNumber: requestAreaHeaderText.match(/\bCase Number\s*:\s*([A-Z0-9-]+)/i)?.[1]
          || requestAreaHeaderText.match(/\b(?:GTS\d{4,}(?:-\d+)?|\d{7,9})\b/i)?.[0]
          || rootText.match(/\bCase Number:?\s*([A-Z0-9-]+)/i)?.[1]
          || "",
        taskType,
        request: reviewRequest
          || extractAfterLabel(rootText, "Request Area", requestLabels)
          || extractAfterLabel(rootText, "Request Category", requestLabels),
        poNumber,
        poItems,
        workingNumber,
        factoryCode,
      },
    };
  }).catch(() => ({ kind: "unknown", fields: {} }));

  let fields = extracted?.fields || {};
  // The real A/B business pages do not consistently render the Task Center
  // Task Type inside the child application. The selected Task Center row is
  // authoritative; page text such as "Confirm Request" must not overwrite it.
  const resolvedTaskType = task?.taskType || task?.["Task Type"] || fields.taskType || "";
  const resolvedRequest = fields.request || task?.request || "";
  if (
    normalizeComparable(resolvedTaskType).includes("provide feedback")
    && isEarlyHoldShipmentRequest(resolvedRequest)
  ) {
    const earlyHoldFields = await extractEarlyHoldShipmentFieldsFromBusinessFrame(target, fields);
    const poItems = normalizeTicketPoItems(
      fields.poItems,
      earlyHoldFields.poItems,
      {
        poNumber: fields.poNumber,
        workingNumber: fields.workingNumber,
        factoryCode: fields.factoryCode || fields.factory,
        originalMot: earlyHoldFields.originalMot,
        podd: earlyHoldFields.podd,
        requestReason: earlyHoldFields.requestReason,
        requestedPodd: earlyHoldFields.requestedPodd,
        customerComments: earlyHoldFields.customerComments,
      }
    );
    fields = {
      ...fields,
      ...earlyHoldFields,
      poItems,
      poNumber: poItems[0]?.poNumber || fields.poNumber || "",
    };
  }
  return {
    kind: extracted?.kind || "unknown",
    fields: {
      caseNumber: fields.caseNumber || "",
      taskType: resolvedTaskType,
      request: fields.request || task?.request || "",
      poNumber: fields.poNumber || "",
      poItems: Array.isArray(fields.poItems) ? fields.poItems : [],
      workingNumber: fields.workingNumber || "",
      factoryCode: fields.factoryCode || "",
      factory: fields.factory || fields.factoryCode || "",
      originalMot: fields.originalMot || "",
      podd: fields.podd || "",
      requestReason: fields.requestReason || "",
      requestedPodd: fields.requestedPodd || "",
      customerComments: fields.customerComments || "",
      rawTextSnippet: "",
    },
  };
}

function mergeTicketFields(baseFields, preferredFields) {
  const merged = { ...(baseFields || {}) };
  for (const [key, value] of Object.entries(preferredFields || {})) {
    if (key === "poItems" || key === "poNumbers") {
      const poItems = normalizeTicketPoItems(merged.poItems, merged.poNumbers, value);
      if (poItems.length > 0) {
        merged.poItems = poItems;
        merged.poNumbers = poItems.map((item) => item.poNumber);
        merged.poNumber = poItems[0].poNumber;
      }
      continue;
    }
    const normalized = normalizeText(value);
    if (normalized) {
      merged[key] = normalized;
    }
  }
  return merged;
}

function appendUniqueText(textParts, text) {
  const normalized = normalizeText(text);
  if (normalized && !textParts.includes(normalized)) {
    textParts.push(normalized);
  }
}

async function restoreTaskCenter(page, openInApp, taskCenterUrl, timeoutMs) {
  if (openInApp?.taskCenterDetailColumn) {
    if (openInApp.appPage && openInApp.appPage !== page) {
      await openInApp.appPage.close().catch(() => {});
    }
    await page.bringToFront().catch(() => {});
    if (await closeTaskCenterDetailColumn(page, timeoutMs)) {
      return;
    }
    await ensureTaskCenterListSurface(page, taskCenterUrl, timeoutMs);
    return;
  }

  if (openInApp?.openedIn === "popup") {
    if (openInApp.appPage && openInApp.appPage !== page) {
      await openInApp.appPage.close().catch(() => {});
    }
    await page.bringToFront().catch(() => {});
    await ensureTaskCenterListSurface(page, taskCenterUrl, timeoutMs);
    return;
  }

  if (await isTaskCenterSurfaceReady(page).catch(() => false)) {
    await waitForTaskCenterReady(page, timeoutMs);
    return;
  }

  await ensureTaskCenterListSurface(page, taskCenterUrl, timeoutMs);
}

async function closeTaskCenterDetailColumn(page, timeoutMs) {
  const closeSelectors = [
    "#application-taskcenter-display-component---detail--closeButton",
    "[id$='---detail--closeButton']",
    "button[aria-label='Close column']",
    "button[title='Close column']",
  ];
  const closeTarget = await firstVisibleTarget(page, closeSelectors);
  if (!closeTarget) {
    return false;
  }
  await closeTarget.locator.click({ timeout: 6000 });
  const closed = await waitFor(async () => {
    if (isTaskCenterDetailUrl(page.url())) return false;
    return await isTaskCenterSurfaceReady(page);
  }, Math.min(timeoutMs, 20000), 250).then(() => true).catch(() => false);
  return closed;
}

async function ensureTaskCenterListSurface(page, taskCenterUrl, timeoutMs) {
  if (await isTaskCenterSurfaceReady(page).catch(() => false)) {
    await waitForTaskCenterReady(page, timeoutMs);
    return "already-ready";
  }

  // Open in App can replace the embedded business surface while leaving the
  // top-level URL on taskcenter-display. A URL check alone therefore produces
  // a false positive. Force the captured list route to load again and verify
  // the real Task Center DOM before the next Case is located by scrolling.
  const targetUrl = normalizeText(taskCenterUrl) || buildTaskCenterUrl(page.url());
  let navigated = false;
  if (targetUrl) {
    navigated = await page.goto(targetUrl, {
      waitUntil: "domcontentloaded",
      timeout: normalizeBrowserPageTimeoutMs(timeoutMs),
    }).then(() => true).catch(() => false);
  }
  if (!navigated) {
    await page.reload({
      waitUntil: "domcontentloaded",
      timeout: normalizeBrowserPageTimeoutMs(timeoutMs),
    });
  }

  await waitForTaskCenterReady(page, timeoutMs);
  if (!await isTaskCenterSurfaceReady(page).catch(() => false)) {
    throw new Error("SAP Task Center 列表页面未真实恢复，已停止继续定位后续 Case。");
  }
  return "forced-route";
}

async function navigateToTaskCenterRoute(page, targetUrl, timeoutMs) {
  const currentUrl = parseUrl(page.url());
  const nextUrl = parseUrl(targetUrl);
  const canUseShellHashNavigation = Boolean(
    currentUrl &&
    nextUrl &&
    currentUrl.origin === nextUrl.origin &&
    currentUrl.pathname === nextUrl.pathname &&
    currentUrl.search === nextUrl.search &&
    nextUrl.hash
  );

  if (canUseShellHashNavigation) {
    await page.evaluate((nextHash) => {
      window.location.hash = nextHash;
    }, nextUrl.hash);
    await pageWait(page, 250);
    return "shell-hash";
  }

  await page.goto(targetUrl, {
    waitUntil: "domcontentloaded",
    timeout: normalizeBrowserPageTimeoutMs(timeoutMs),
  });
  return "page-goto";
}

async function recoverTaskCenter(page, taskCenterUrl, timeoutMs) {
  for (const candidate of page.context().pages()) {
    if (candidate !== page && !candidate.isClosed()) {
      await candidate.close().catch(() => {});
    }
  }

  if (await closeTaskCenterDetailColumn(page, Math.min(timeoutMs, 20000)).catch(() => false)) {
    return;
  }
  await ensureTaskCenterListSurface(page, taskCenterUrl, timeoutMs).catch(() => {});
}

async function scrollTaskCenterRows(page) {
  let scrolled = false;
  for (const target of listTargets(page)) {
    const changed = await target.evaluate(() => {
      const candidates = [
        ...document.querySelectorAll("[id$='---worklist--page-contentWrapper'], [id*='worklist--page-contentWrapper'], .sapFDynamicPageContentWrapper.sapUiScrollDelegate, [id*='inboxTable'] .sapMList, [id*='inboxTable'] .sapMListUl, [id*='inboxTable-scrollCont'], [id*='inboxTable'] .sapMListTbl, .sapMPageEnableScrolling, .sapUiTableCCnt, .sapUiTableVSb"),
        document.scrollingElement,
      ].filter(Boolean);

      for (const element of candidates) {
        const before = element.scrollTop || 0;
        const maxScroll = Math.max(0, (element.scrollHeight || 0) - (element.clientHeight || 0));
        if (maxScroll <= before) {
          continue;
        }
        element.scrollTop = maxScroll;
        if ((element.scrollTop || 0) !== before) {
          return true;
        }
      }

      const beforeWindow = window.scrollY;
      window.scrollTo(0, Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0));
      return window.scrollY !== beforeWindow;
    }).catch(() => false);
    scrolled = scrolled || changed;
  }
  return scrolled;
}

async function readAllBodyText(page) {
  const textParts = [];
  for (const target of listTargets(page)) {
    const text = await target.evaluate(() => {
      const body = document.body;
      if (!body) return "";
      const clone = body.cloneNode(true);
      clone.querySelectorAll([
        "#tos-ticket-owner-progress",
        "#tos-browser-automation-status-badge",
        "[data-tos-ticket-owner-progress='true']",
        "[data-tos-browser-automation-badge='true']",
        "[data-tos-progress-message]",
        "[data-tos-progress-meta]",
      ].join(",")).forEach((element) => element.remove());
      return clone.innerText || clone.textContent || "";
    }).catch(() => "");
    const normalized = normalizeText(text);
    if (normalized && !textParts.includes(normalized)) {
      textParts.push(normalized);
    }
  }
  return textParts.join("\n");
}

async function clickFirstVisibleTextInTarget(target, label) {
  const candidates = [
    target.getByText(label, { exact: true }).first(),
    target.locator(`[aria-label="${cssEscape(label)}"]`).first(),
    target.locator(`[title="${cssEscape(label)}"]`).first(),
  ];

  for (const candidate of candidates) {
    if (!await candidate.isVisible().catch(() => false)) {
      continue;
    }
    await candidate.scrollIntoViewIfNeeded().catch(() => {});
    await candidate.click({ timeout: 5000 }).catch(() => {});
    return true;
  }
  return false;
}

async function clickFirstVisibleText(page, label) {
  for (const target of listTargets(page)) {
    const candidates = [
      target.getByText(label, { exact: true }).first(),
      target.locator(`[aria-label="${cssEscape(label)}"]`).first(),
      target.locator(`[title="${cssEscape(label)}"]`).first(),
    ];

    for (const candidate of candidates) {
      if (!await candidate.isVisible().catch(() => false)) {
        continue;
      }
      await candidate.scrollIntoViewIfNeeded().catch(() => {});
      await candidate.click({ timeout: 5000 }).catch(() => {});
      return true;
    }
  }
  return false;
}

async function isPotentialOpenInAppSurface(page) {
  if (page.isClosed?.()) {
    return false;
  }
  const url = page.url() || "";
  if (
    url.includes("WorkflowTask-DisplayMyInbox") ||
    url.includes("detail_deep")
  ) {
    return Boolean(await findTicketBusinessFrame(page));
  }
  if (url.includes("taskcenter-display")) {
    return false;
  }
  if (url && !url.includes("taskcenter-display")) {
    return true;
  }

  const bodyText = await readAllBodyText(page).catch(() => "");
  const lowered = bodyText.toLowerCase();
  return lowered.includes("my inbox");
}

async function isTaskCenterSurfaceReady(page) {
  if (!page.url().includes("taskcenter-display")) {
    return false;
  }
  if (isTaskCenterDetailUrl(page.url())) {
    return false;
  }

  const bodyText = await readAllBodyText(page).catch(() => "");
  const lowered = normalizeComparable(bodyText);
  const parsedCounts = parseTaskListCountText(bodyText);
  const hasTaskCenterTitle = lowered.includes("task center");
  const hasTaskTable = parsedCounts.filteredCount > 0 ||
    /\bTasks\s*\(\s*\d+\s*(?:[\/／]\s*\d+)?\s*\)/i.test(bodyText);
  const hasTaskTypeColumn = lowered.includes("task type");
  const hasRows = await anyVisible(page, [TASK_ROW_SELECTOR]).catch(() => false);
  const hasAction = lowered.includes("claim") || lowered.includes("release");
  const hasFilterControls = lowered.includes("go") || lowered.includes("adapt filters");
  return hasTaskCenterTitle && (
    hasFilterControls ||
    hasTaskTable ||
    hasRows ||
    hasAction ||
    hasTaskTypeColumn
  );
}

export function collectOwnerRowWarnings(row) {
  const warnings = [];
  const fieldPolicy = getTicketOwnerFieldPolicy(row, row);
  if (!row["Case Number"]) {
    warnings.push("Case Number 为空");
  }
  if (!row["PO Number"]) {
    warnings.push("PO Number 为空");
  }
  if (fieldPolicy.page.workingNumber && !row["Working Number"]) {
    warnings.push("Working Number 为空");
  }
  if (fieldPolicy.page.factory && !row.Factory) {
    warnings.push("Factory 为空");
  }
  if (!row.Request) {
    warnings.push("Request 为空");
  }
  if (
    normalizeComparable(row?.["Task Type"]).includes("provide feedback")
    && isEarlyHoldShipmentRequest(row?.Request)
  ) {
    for (const field of [
      "Original MOT",
      "PODD",
      "Request Reason",
      "Requested PODD",
      "Customer Comments",
    ]) {
      if (!normalizeText(row?.[field])) {
        warnings.push(`${field} is empty`);
      }
    }
  }
  return warnings;
}

function collectMissingRequiredOwnerFields(row) {
  const requiredFields = [
    "Case Number",
    "Task Type",
    "Request",
    "PO Number",
  ];
  if (isReviewMainTicketResolutionTask(row?.["Task Type"])) {
    requiredFields.push("Working Number");
  }
  return requiredFields.filter((field) => !normalizeText(row?.[field]));
}

function rowMatchesTask(text, task) {
  const normalizedText = normalizeText(text);
  if (normalizedText === normalizeText(task.text)) {
    return true;
  }

  const checks = [
    task.caseNumber,
    task.taskType,
    task.request,
  ].map(normalizeText).filter(Boolean);

  return checks.length > 0 && checks.every((value) => normalizedText.includes(value));
}

function buildTaskKey(task) {
  return [
    task.caseNumber,
    task.taskType,
    task.request,
    task.poNumber,
    normalizeText(task.text).slice(0, 120),
  ].map(normalizeText).join("|");
}

function isTaskCenterDetailUrl(url) {
  const normalizedUrl = String(url || "");
  return (
    normalizedUrl.includes("#taskcenter-display") &&
    (
      normalizedUrl.includes("/detail/") ||
      normalizedUrl.includes("TwoColumns")
    )
  );
}

function summarizeTask(task) {
  return [
    task.caseNumber || "Case Number 未识别",
    task.taskType || "Task Type 未识别",
    task.request || "Request 未识别",
  ].join(" / ");
}

function isExcludedTaskType(value) {
  return normalizeComparable(value).includes(EXCLUDED_TASK_TYPE.toLowerCase());
}

function isSelectAllOption(value) {
  const normalized = normalizeComparable(value);
  return normalized === "select all" || normalized === "all" || normalized.includes("全选");
}

function taskTypePopupSelectors() {
  return [
    "#application-taskcenter-display-component---worklist--taskDefinitionFilter-popup-list-listUl",
    "[id$='taskDefinitionFilter-popup-list-listUl']",
    "ul[role='listbox'][aria-multiselectable='true'].sapMListUl",
    "li.sapMMultiComboBoxItem[role='option']",
  ];
}

function listTargets(page) {
  return [page, ...page.frames().filter((frame) => frame !== page.mainFrame())];
}

async function anyVisible(page, selectors) {
  return Boolean(await firstVisibleTarget(page, selectors));
}

async function firstVisibleTarget(page, selectors) {
  for (const target of listTargets(page)) {
    for (const selector of selectors) {
      const locator = target.locator(selector).first();
      if (await locator.isVisible().catch(() => false)) {
        return {
          target,
          selector,
          locator,
        };
      }
    }
  }
  return null;
}

async function clickFirstVisible(page, selectors) {
  const found = await firstVisibleTarget(page, selectors);
  if (!found) {
    throw new Error(`没有找到可点击元素：${selectors.join(", ")}`);
  }
  await found.locator.click();
}

async function waitForAny(page, selectors, timeoutMs) {
  await waitFor(async () => await anyVisible(page, selectors), timeoutMs, 250);
}

function normalizeBrowserPageTimeoutMs(value, minimumMs = 12000) {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.max(minimumMs, parsed);
  }
  return Math.max(minimumMs, DEFAULT_BROWSER_PAGE_TIMEOUT_MS);
}

export function isTicketOwnerBrowserInterruption(error, page) {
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

async function waitFor(predicate, timeoutMs, intervalMs) {
  const startedAt = Date.now();
  let lastError;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      if (await predicate()) {
        return true;
      }
    } catch (error) {
      if (isBrowserTargetClosedError(error)) {
        throw error;
      }
      lastError = error;
    }
    await pageWait(null, intervalMs);
  }
  throw lastError || new Error(`Timed out after ${timeoutMs}ms.`);
}

async function pageWait(page, ms) {
  if (page?.waitForTimeout) {
    await page.waitForTimeout(ms);
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeTitle(page) {
  return await page.title().catch(() => "");
}

async function collectPageDebug(page) {
  return {
    url: page.url(),
    title: await safeTitle(page),
    bodyTextSnippet: normalizeText(await readAllBodyText(page).catch(() => "")).slice(0, 600),
  };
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

function cssEscape(value) {
  return String(value || "").replace(/["\\]/g, "\\$&");
}
