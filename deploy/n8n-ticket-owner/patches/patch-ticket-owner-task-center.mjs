import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DEFAULT_TARGET = "/opt/tos/tms-electron-app/automation-apps/microsoft-login-n8n-demo/modules/ticket-owner-statistics/task-center-page.mjs";

export function patchTaskCenterSource(input) {
  // Local feature work can leave a source file with mixed CRLF/LF hunks.
  // Normalize the in-memory Docker build input so every exact insertion point
  // remains deterministic; the desktop helper source on disk is untouched.
  let source = String(input || "").replace(/\r\n?/g, "\n");
  const lineEnding = "\n";

  const odataImportMarker = `  buildTicketOwnerRowsFromTaskCenterTasks,${lineEnding}`;
  const selectedTaskTypesImport = `  SELECTED_TICKET_OWNER_TASK_TYPES,${lineEnding}`;
  if (!source.includes(selectedTaskTypesImport)) {
    if (!source.includes(odataImportMarker)) {
      throw new Error("n8n Task Center patch: OData import insertion point was not found.");
    }
    source = source.replace(
      odataImportMarker,
      odataImportMarker + selectedTaskTypesImport
    );
  }

  const inboxHashMarker =
    `const TASK_CENTER_INBOX_HASH = "taskcenter-display?sap-ui-app-id-hint=saas_approuter_com.sap.bpm.tc.inbox&/";`;
  const directConstants = [
    "",
    "const N8N_DIRECT_TASKS_PATH =",
    '  "/comsapbpminbox-service.comsapbpmtcinbox/task-center-service/v1/tasks";',
    "const N8N_DIRECT_TASK_PAGE_SIZE = 100;",
  ].join(lineEnding);
  if (!source.includes("const N8N_DIRECT_TASKS_PATH =")) {
    if (!source.includes(inboxHashMarker)) {
      throw new Error("n8n Task Center patch: inbox hash constant was not found.");
    }
    source = source.replace(
      inboxHashMarker,
      inboxHashMarker + directConstants
    );
  }

  const readyStart = source.indexOf("const TASK_CENTER_READY_SELECTORS = [");
  const readyEnd = readyStart >= 0 ? source.indexOf("];", readyStart) : -1;
  if (readyStart < 0 || readyEnd < 0) {
    throw new Error("n8n Task Center patch: ready selector block was not found.");
  }
  const readyBlock = source.slice(readyStart, readyEnd + 2);
  const patchedReadyBlock = readyBlock.replace(
    /^\s*"\[id\*='inboxTable'\]",\r?\n/m,
    ""
  );
  source = source.slice(0, readyStart) + patchedReadyBlock + source.slice(readyEnd + 2);

  const unsafeGoCheck = 'const hasFilterControls = lowered.includes("go") || lowered.includes("adapt filters");';
  const safeGoCheck = 'const hasFilterControls = /\\bgo\\b/i.test(bodyText) || lowered.includes("adapt filters");';
  if (source.includes(unsafeGoCheck)) {
    source = source.replace(unsafeGoCheck, safeGoCheck);
  } else if (!source.includes(safeGoCheck)) {
    throw new Error("n8n Task Center patch: Go filter readiness check was not found.");
  }

  const popupStart = source.indexOf("async function openTaskTypePopup");
  if (popupStart < 0) {
    throw new Error("n8n Task Center patch: task type popup function was not found.");
  }
  const popupTail = source.slice(popupStart);
  if (!popupTail.includes("!await anyVisible(page, filterArrowSelectors)")) {
    const marker = `${lineEnding}${lineEnding}  if (await anyVisible(page, filterArrowSelectors)) {`;
    const markerOffset = popupTail.indexOf(marker);
    if (markerOffset < 0) {
      throw new Error("n8n Task Center patch: filter control insertion point was not found.");
    }
    const waitBlock = [
      "  if (",
      "    !await anyVisible(page, filterArrowSelectors) &&",
      "    !await anyVisible(page, filterFieldSelectors)",
      "  ) {",
      "    await waitForAny(",
      "      page,",
      "      [...filterArrowSelectors, ...filterFieldSelectors],",
      "      normalizeBrowserPageTimeoutMs(timeoutMs)",
      "    ).catch((error) => {",
      "      if (isTicketOwnerBrowserInterruption(error, page)) {",
      "        throw error;",
      "      }",
      "    });",
      "  }",
    ].join(lineEnding);
    const insertionAt = popupStart + markerOffset + lineEnding.length * 2;
    source = source.slice(0, insertionAt) + waitBlock + lineEnding + lineEnding + source.slice(insertionAt);
  }

  const openMarker = `    await openTaskCenter(page, timeoutMs);`;
  const directOpenBlock = [
    "    await openN8nTaskCenterRoute(page, timeoutMs);",
  ].join(lineEnding);
  if (source.includes(openMarker)) {
    source = source.replace(openMarker, directOpenBlock);
  } else if (!source.includes(directOpenBlock)) {
    throw new Error("n8n Task Center patch: collection entry route was not found.");
  }

  const selectedMarker =
    `    const selectedTaskTypes = await configureTicketOwnerTaskTypeFilter(page, timeoutMs);`;
  const directSelectionBlock = [
    "    let n8nDirectTaskCollection = null;",
    "    let n8nDirectTaskError = null;",
    "    try {",
    "      n8nDirectTaskCollection = await collectN8nDirectTaskCenterTasks(page, {",
    "        maxTaskCount: maxAttemptCount,",
    "        requestTimeoutMs: Math.min(45000, normalizeBrowserPageTimeoutMs(timeoutMs)),",
    "        definitionRecords: await n8nWaitForTaskDefinitionRecords(",
    "          requestRecorder,",
    "          Math.min(10000, normalizeBrowserPageTimeoutMs(timeoutMs))",
    "        ),",
    "      });",
    "    } catch (error) {",
    "      n8nDirectTaskError = error;",
    "    }",
    "",
    "    let selectedTaskTypes;",
    "    if (n8nDirectTaskCollection?.tasks?.length) {",
    "      selectedTaskTypes = [...SELECTED_TICKET_OWNER_TASK_TYPES];",
    "      if (requestRecorder?.records && n8nDirectTaskCollection.record) {",
    "        requestRecorder.records.push(n8nDirectTaskCollection.record);",
    "      }",
    "    } else {",
    "      await openTaskCenter(page, Math.min(20000, normalizeBrowserPageTimeoutMs(timeoutMs)));",
    "      try {",
    "        selectedTaskTypes = await configureTicketOwnerTaskTypeFilter(",
    "          page,",
    "          Math.min(20000, normalizeBrowserPageTimeoutMs(timeoutMs))",
    "        );",
    "      } catch (filterError) {",
    "        const directMessage = n8nDirectTaskError?.message",
    '          ? ` Direct task request failed: ${n8nDirectTaskError.message}`',
    '          : "";',
    '        throw new Error(`${filterError?.message || filterError}${directMessage}`);',
    "      }",
    "    }",
  ].join(lineEnding);
  if (source.includes(selectedMarker)) {
    source = source.replace(selectedMarker, directSelectionBlock);
  } else if (!source.includes("let n8nDirectTaskCollection = null;")) {
    throw new Error("n8n Task Center patch: filter selection entry was not found.");
  }

  const countsMarker = [
    "    const taskListCounts = await readTaskListCounts(page);",
    "    let hydratedTaskCenterTasks = [];",
  ].join(lineEnding);
  const directCountsBlock = [
    "    const taskListCounts = n8nDirectTaskCollection?.tasks?.length",
    "      ? {",
    "          filteredCount: n8nDirectTaskCollection.tasks.length,",
    "          totalCount: n8nDirectTaskCollection.totalCount,",
    "        }",
    "      : await readTaskListCounts(page);",
    "    let hydratedTaskCenterTasks = n8nDirectTaskCollection?.allTasks?.length",
    "      ? n8nDirectTaskCollection.allTasks",
    "      : [];",
  ].join(lineEnding);
  if (source.includes(countsMarker)) {
    source = source.replace(countsMarker, directCountsBlock);
  } else if (!source.includes("const taskListCounts = n8nDirectTaskCollection?.tasks?.length")) {
    throw new Error("n8n Task Center patch: list count initialization was not found.");
  }

  const hydrationMarker =
    "    if (requestFirst && taskListCounts.filteredCount > 0) {";
  const directHydrationMarker =
    "    if (requestFirst && taskListCounts.filteredCount > 0 && !n8nDirectTaskCollection?.tasks?.length) {";
  if (source.includes(hydrationMarker)) {
    source = source.replace(hydrationMarker, directHydrationMarker);
  } else if (!source.includes(directHydrationMarker)) {
    throw new Error("n8n Task Center patch: task hydration guard was not found.");
  }

  const detailFallbackPattern =
    /    const shouldCollectAllDetailTasks = options\.detailFirst === true\r?\n      \|\| \(options\.detailFirst !== false && !hasODataRows\);/;
  const explicitDetailOnlyPattern =
    /    const shouldCollectAllDetailTasks = options\.detailFirst === true;/;
  const directDetailFallbackBlock = [
    "    const shouldCollectAllDetailTasks = !n8nDirectTaskCollection?.tasks?.length && (",
    "      options.detailFirst === true",
    "    );",
  ].join(lineEnding);
  if (detailFallbackPattern.test(source)) {
    source = source.replace(detailFallbackPattern, directDetailFallbackBlock);
  } else if (explicitDetailOnlyPattern.test(source)) {
    source = source.replace(explicitDetailOnlyPattern, directDetailFallbackBlock);
  } else if (!source.includes("const shouldCollectAllDetailTasks = !n8nDirectTaskCollection?.tasks?.length && (")) {
    throw new Error("n8n Task Center patch: detail fallback guard was not found.");
  }

  const combinedRowsMarker =
    "    const combinedRows = mergeTicketOwnerRows(odataRows, detailRows);";
  const directCombinedRowsBlock = [
    "    const n8nCanonicalTaskCenterTasks = n8nDirectTaskCollection?.tasks?.length",
    "      ? mergeTaskCenterTasks(",
    "          n8nDirectTaskCollection.tasks,",
    "          taskCenterTasks,",
    "          extractTaskCenterTasksFromRequestRecords(requestRecorder.records)",
    "            .map(n8nNormalizeDirectTaskSummary)",
    "        )",
    "      : [];",
    "    const n8nDirectRows = n8nDirectTaskCollection?.tasks?.length",
    "      ? n8nBuildDirectTaskRows(",
    "          n8nCanonicalTaskCenterTasks.filter((task) => isTicketOwnerCandidate(task)),",
    "          maxTicketCount",
    "        )",
    "      : [];",
    "    const combinedRows = n8nApplyTicketOwnerFieldPolicy(",
    "      n8nDropResolvedEmptyPoRows(",
    "        mergeTicketOwnerRows(odataRows, detailRows, n8nDirectRows)",
    "      )",
    "    );",
  ].join(lineEnding);
  const previousCombinedRowsCall = [
    "    const combinedRows = n8nDropResolvedEmptyPoRows(",
    "      mergeTicketOwnerRows(odataRows, detailRows, n8nDirectRows)",
    "    );",
  ].join(lineEnding);
  const fieldPolicyCombinedRowsCall = [
    "    const combinedRows = n8nApplyTicketOwnerFieldPolicy(",
    "      n8nDropResolvedEmptyPoRows(",
    "        mergeTicketOwnerRows(odataRows, detailRows, n8nDirectRows)",
    "      )",
    "    );",
  ].join(lineEnding);
  if (source.includes(combinedRowsMarker)) {
    source = source.replace(combinedRowsMarker, directCombinedRowsBlock);
  } else if (source.includes(previousCombinedRowsCall)) {
    source = source.replace(previousCombinedRowsCall, fieldPolicyCombinedRowsCall);
  } else if (
    !source.includes(fieldPolicyCombinedRowsCall)
  ) {
    throw new Error("n8n Task Center patch: direct row merge point was not found.");
  }

  const failedTicketsMarker =
    "      const odataFailedTickets = odataLookup?.failedTickets || [];";
  const recoveredDetailFailedTicketsPattern =
    /      const recoveredDetailTaskIdentities = new Set\(detailRows\.map\(ticketCaseIdentity\)\);\r?\n      const odataFailedTickets = \(odataLookup\?\.failedTickets \|\| \[\]\)\.filter\(\r?\n        \(failedTicket\) => !recoveredDetailTaskIdentities\.has\(ticketCaseIdentity\(failedTicket\)\)\r?\n      \);/;
  const directFailedTicketsBlock = [
    "      const odataFailedTickets = n8nFilterRecoveredFailedTickets(",
    "        odataLookup?.failedTickets || [],",
    "        [...detailRows, ...n8nDirectRows]",
    "      );",
  ].join(lineEnding);
  if (source.includes(failedTicketsMarker)) {
    source = source.replace(failedTicketsMarker, directFailedTicketsBlock);
  } else if (recoveredDetailFailedTicketsPattern.test(source)) {
    source = source.replace(recoveredDetailFailedTicketsPattern, directFailedTicketsBlock);
  } else if (!source.includes("const odataFailedTickets = n8nFilterRecoveredFailedTickets(")) {
    throw new Error("n8n Task Center patch: recovered failure filter point was not found.");
  }

  const combinedFailedTicketsMarker =
    "      const combinedFailedTickets = [...odataFailedTickets, ...detailFailedTickets];";
  const mergedCombinedFailedTicketsPattern =
    /      const successfulTicketIdentities = new Set\(combinedRows\.map\(ticketCaseIdentity\)\);\r?\n      const combinedFailedTickets = mergeTicketOwnerFailures\(\r?\n        odataFailedTickets,\r?\n        detailFailedTickets\r?\n      \)\.filter\(\(failedTicket\) => !successfulTicketIdentities\.has\(ticketCaseIdentity\(failedTicket\)\)\);/;
  const incompleteCombinedFailedTicketsBlock = [
    "      const combinedFailedTickets = n8nAppendProvideFeedbackFieldFailures(",
    "        [...odataFailedTickets, ...detailFailedTickets],",
    "        combinedRows,",
    "        odataLookup",
    "      );",
  ].join(lineEnding);
  const mergedIncompleteCombinedFailedTicketsBlock = [
    "      const successfulTicketIdentities = new Set(combinedRows.map(ticketCaseIdentity));",
    "      const combinedFailedTickets = n8nAppendProvideFeedbackFieldFailures(",
    "        mergeTicketOwnerFailures(",
    "          odataFailedTickets,",
    "          detailFailedTickets",
    "        ).filter((failedTicket) => !successfulTicketIdentities.has(ticketCaseIdentity(failedTicket))),",
    "        combinedRows,",
    "        odataLookup",
    "      );",
  ].join(lineEnding);
  const legacyIncompleteCombinedFailedTicketsBlock = [
    "      const combinedFailedTickets = n8nAppendProvideFeedbackFieldFailures(",
    "        [...odataFailedTickets, ...detailFailedTickets],",
    "        combinedRows",
    "      );",
  ].join(lineEnding);
  const legacyMergedIncompleteCombinedFailedTicketsBlock = [
    "      const successfulTicketIdentities = new Set(combinedRows.map(ticketCaseIdentity));",
    "      const combinedFailedTickets = n8nAppendProvideFeedbackFieldFailures(",
    "        mergeTicketOwnerFailures(",
    "          odataFailedTickets,",
    "          detailFailedTickets",
    "        ).filter((failedTicket) => !successfulTicketIdentities.has(ticketCaseIdentity(failedTicket))),",
    "        combinedRows",
    "      );",
  ].join(lineEnding);
  source = source
    .split(legacyIncompleteCombinedFailedTicketsBlock)
    .join(incompleteCombinedFailedTicketsBlock)
    .split(legacyMergedIncompleteCombinedFailedTicketsBlock)
    .join(mergedIncompleteCombinedFailedTicketsBlock);
  if (source.includes(combinedFailedTicketsMarker)) {
    source = source.replace(
      combinedFailedTicketsMarker,
      incompleteCombinedFailedTicketsBlock
    );
  } else if (mergedCombinedFailedTicketsPattern.test(source)) {
    source = source.replace(
      mergedCombinedFailedTicketsPattern,
      mergedIncompleteCombinedFailedTicketsBlock
    );
  } else if (!source.includes("const combinedFailedTickets = n8nAppendProvideFeedbackFieldFailures(")) {
    throw new Error("n8n Task Center patch: incomplete A failure merge point was not found.");
  }

  const enrichedCombinedRowsMarker =
    "        rows: enrichTicketOwnerRowsWithExcelLookups(combinedRows, excelLookups),";
  const legacyDirectCombinedRowsResult = [
    "        rows: n8nDirectTaskCollection?.tasks?.length",
    "          ? combinedRows",
    "          : enrichTicketOwnerRowsWithExcelLookups(combinedRows, excelLookups),",
  ].join(lineEnding);
  if (source.includes(legacyDirectCombinedRowsResult)) {
    source = source.replace(legacyDirectCombinedRowsResult, enrichedCombinedRowsMarker);
  } else if (!source.includes(enrichedCombinedRowsMarker)) {
    throw new Error("n8n Task Center patch: Excel enrichment result was not found.");
  }

  const requestRowsPattern =
    /    const requestRows = requestFirst\r?\n      \? extractCompleteRowsFromRequestRecords\(requestRecorder\.records, maxTicketCount\)\r?\n      : \[\];/;
  const directRequestRowsBlock = [
    "    const requestRows = requestFirst && !n8nDirectTaskCollection?.tasks?.length",
    "      ? extractCompleteRowsFromRequestRecords(requestRecorder.records, maxTicketCount)",
    "      : [];",
  ].join(lineEnding);
  if (requestRowsPattern.test(source)) {
    source = source.replace(requestRowsPattern, directRequestRowsBlock);
  } else if (!source.includes("const requestRows = requestFirst && !n8nDirectTaskCollection?.tasks?.length")) {
    throw new Error("n8n Task Center patch: request-row fallback insertion point was not found.");
  }

  const strictCoverageCalls = [
    "      assertHandleRequestCoverage(taskCenterTasks, combinedRows, combinedFailedTickets);",
    "      assertProceedWithRequestCoverage(taskCenterTasks, combinedRows, combinedFailedTickets);",
    "      assertUpdateSystemAndProceedWithRequestCoverage(taskCenterTasks, combinedRows, combinedFailedTickets);",
    "      assertProvideInformationCoverage(taskCenterTasks, combinedRows, combinedFailedTickets);",
  ];
  for (const strictCoverageCall of strictCoverageCalls) {
    source = source.split(strictCoverageCall).join("");
  }

  const browserFallbackMarker = "    const taskCenterUrl = page.url();";
  if (!source.includes("direct Task Center request returned no exportable rows")) {
    if (!source.includes(browserFallbackMarker)) {
      throw new Error("n8n Task Center patch: browser fallback return point was not found.");
    }
    const directEmptyResultBlock = [
      "    if (n8nDirectTaskCollection?.tasks?.length) {",
      "      const directFailedTickets = n8nFilterRecoveredFailedTickets(",
      "        odataLookup?.failedTickets || [],",
      "        []",
      "      );",
      "      requestDiagnostics = requestRecorder?.summarize?.() || summarizeTaskCenterRequestRecords([]);",
      "      return {",
      "        ok: true,",
      "        rowCount: 0,",
      "        failedTicketCount: directFailedTickets.length,",
      "        attemptedTicketCount: odataLookup?.attemptedTicketCount || 0,",
      "        selectedTaskTypes,",
      "        rows: [],",
      "        ticketResults: odataLookup?.ticketResults || [],",
      "        failedTickets: directFailedTickets,",
      "        requestFirst: requestDiagnostics,",
      "        odataLookup,",
      "        candidateCoverage,",
      "        excelLookup: null,",
      "        finalTaskCenterUrl: page.url(),",
      '        message: "direct Task Center request returned no exportable rows; skipped child-page fallback.",',
      "      };",
      "    }",
      "",
      browserFallbackMarker,
    ].join(lineEnding);
    source = source.replace(browserFallbackMarker, directEmptyResultBlock);
  }

  const helperMarker = "async function openN8nTaskCenterRoute";
  if (!source.includes(helperMarker)) {
    const helperInsertionMarker = "async function configureTicketOwnerTaskTypeFilter";
    const helperInsertionAt = source.indexOf(helperInsertionMarker);
    if (helperInsertionAt < 0) {
      throw new Error("n8n Task Center patch: direct request helper insertion point was not found.");
    }
    const helperBlock = [
      "async function openN8nTaskCenterRoute(page, timeoutMs) {",
      "  if (page.isClosed?.()) {",
      '    throw new Error("Target page was closed while opening Task Center.");',
      "  }",
      "  const targetUrl = buildTaskCenterUrl(page.url());",
      "  if (!targetUrl) {",
      "    await openTaskCenter(page, Math.min(20000, normalizeBrowserPageTimeoutMs(timeoutMs)));",
      "    return;",
      "  }",
      "  if (!page.url().includes(\"taskcenter-display\") || page.url() !== targetUrl) {",
      "    await page.goto(targetUrl, {",
      '      waitUntil: "domcontentloaded",',
      "      timeout: Math.min(20000, normalizeBrowserPageTimeoutMs(timeoutMs)),",
      "    });",
      "  }",
      "  await pageWait(page, 1500);",
      "}",
      "",
      "async function n8nWaitForTaskDefinitionRecords(requestRecorder, timeoutMs = 10000) {",
      "  const records = Array.isArray(requestRecorder?.records)",
      "    ? requestRecorder.records",
      "    : [];",
      "  const waitMs = Math.max(0, Math.min(10000, Number(timeoutMs) || 0));",
      "  const deadline = Date.now() + waitMs;",
      "  while (Date.now() <= deadline) {",
      "    if (records.some((item) => (",
      "      item?.json",
      "      && String(item?.url || \"\").includes(\"/taskDefinitions\")",
      "    ))) {",
      "      return records;",
      "    }",
      "    if (Date.now() >= deadline) {",
      "      break;",
      "    }",
      "    await new Promise((resolve) => setTimeout(resolve, 200));",
      "  }",
      "  return records;",
      "}",
      "",
      "async function collectN8nDirectTaskCenterTasks(page, options = {}) {",
      "  const maxTaskCount = normalizePositiveInteger(options.maxTaskCount, 200);",
      "  const requestTimeoutMs = Math.max(5000, Number(options.requestTimeoutMs) || 30000);",
      "  const definitionRecords = (Array.isArray(options.definitionRecords)",
      "    ? options.definitionRecords",
      "    : [])",
      "    .filter((item) => !String(item?.url || \"\").includes(N8N_DIRECT_TASKS_PATH));",
      "  const maxPages = Math.max(1, Math.ceil(maxTaskCount / N8N_DIRECT_TASK_PAGE_SIZE));",
      "  const rawTasks = [];",
      "  let firstResponseUrl = \"\";",
      "",
      "  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {",
      "    const skip = pageIndex * N8N_DIRECT_TASK_PAGE_SIZE;",
      "    const query = new URLSearchParams({",
      '      "$top": String(N8N_DIRECT_TASK_PAGE_SIZE),',
      '      "$skip": String(skip),',
      '      "$orderby": "createdAt desc,urn asc",',
      '      "$filter": "(status eq \'READY\' or status eq \'RESERVED\')",',
      "    });",
      "    const requestPath = `${N8N_DIRECT_TASKS_PATH}?${query.toString()}`;",
      "    const response = await page.evaluate(async ({ requestPath: path, requestTimeoutMs: timeout }) => {",
      "      const controller = new AbortController();",
      "      const timer = setTimeout(() => controller.abort(), timeout);",
      "      try {",
      "        const requestUrl = new URL(path, location.origin);",
      "        const result = await fetch(requestUrl.toString(), {",
      '          method: "GET",',
      '          credentials: "include",',
      '          headers: { Accept: "application/json" },',
      "          signal: controller.signal,",
      "        });",
      "        const text = await result.text();",
      "        let json = null;",
      "        try {",
      "          json = text ? JSON.parse(text) : null;",
      "        } catch (_error) {",
      "          json = null;",
      "        }",
      "        return {",
      "          ok: result.ok,",
      "          status: result.status,",
      "          url: result.url || requestUrl.toString(),",
      "          json,",
      "          textSnippet: text.slice(0, 500),",
      "        };",
      "      } finally {",
      "        clearTimeout(timer);",
      "      }",
      "    }, { requestPath, requestTimeoutMs });",
      "",
      "    if (!response?.ok) {",
      "      throw new Error(",
      "        `Task Center direct list request returned HTTP ${response?.status || 0}: ` +",
      "        `${normalizeText(response?.textSnippet).slice(0, 240)}`",
      "      );",
      "    }",
      "    const pageTasks = n8nNormalizeTaskCollection(response.json);",
      "    if (!firstResponseUrl) {",
      "      firstResponseUrl = response.url || new URL(requestPath, page.url()).toString();",
      "    }",
      "    rawTasks.push(...pageTasks);",
      "    if (pageTasks.length < N8N_DIRECT_TASK_PAGE_SIZE || rawTasks.length >= maxTaskCount) {",
      "      break;",
      "    }",
      "  }",
      "",
      "  const record = {",
      "    url: firstResponseUrl || new URL(N8N_DIRECT_TASKS_PATH, page.url()).toString(),",
      "    status: 200,",
      '    method: "GET",',
      '    contentType: "application/json",',
      '    bodyKind: "json",',
      '    bodySnippet: "",',
      "    json: { value: rawTasks.slice(0, maxTaskCount) },",
      '    error: "",',
      "  };",
      "  const allTasks = extractTaskCenterTasksFromRequestRecords([...definitionRecords, record])",
      "    .map(n8nNormalizeDirectTaskSummary);",
      "  const tasks = allTasks.filter((task) => isTicketOwnerCandidate(task));",
      "  if (!allTasks.length) {",
      '    throw new Error("Task Center direct list request returned no active tasks.");',
      "  }",
      "  return {",
      "    record,",
      "    tasks,",
      "    allTasks,",
      "    totalCount: allTasks.length,",
      "  };",
      "}",
      "",
      "function n8nNormalizeDirectTaskSummary(task = {}) {",
      "  const taskType = normalizeText(task.taskType);",
      "  const normalizedTaskType = taskType.toLowerCase();",
      "  const codes = task.customCodeValues || {};",
      "  const named = { ...(task.namedCustomAttributes || {}) };",
      "  const requestValue = n8nNonNullText(",
      '    named["Type Of Process"]',
      '    || named["Request Area"]',
      '    || named["Request Category"]',
      "    || codes.string2",
      "  );",
      "  const directFieldType = [",
      '    "provide feedback",',
      '    "proceed with request",',
      '    "update system and proceed with request",',
      "  ].includes(normalizedTaskType);",
      "  const requestAreaType = [",
      '    "review sub-ticket resolution",',
      '    "handle request",',
      '    "provide information",',
      "  ].includes(normalizedTaskType);",
      "",
      "  if (requestValue && directFieldType && !named[\"Type Of Process\"]) {",
      '    named["Type Of Process"] = requestValue;',
      "  }",
      "  if (requestValue && requestAreaType && !named[\"Request Area\"]) {",
      '    named["Request Area"] = requestValue;',
      "  }",
      "",
      "  const poNumbers = n8nCollectPurchaseOrderNumbers(named, codes);",
      '  const poNumber = poNumbers[0] || "";',
      "  if (poNumber && !named[\"S4 PO No\"]) {",
      '    named["S4 PO No"] = poNumber;',
      "  }",
      "",
      '  const workingNumber = n8nNonNullText(named["Working Number"])',
      "    || n8nFindWorkingNumber(codes);",
      "  if (workingNumber && !named[\"Working Number\"]) {",
      '    named["Working Number"] = workingNumber;',
      "  }",
      "",
      '  const factoryCode = n8nNonNullText(named["Factory Code"])',
      "    || (directFieldType && n8nIsFactoryCode(codes.string10)",
      "      ? n8nNonNullText(codes.string10)",
      '      : "");',
      "  if (factoryCode && !named[\"Factory Code\"]) {",
      '    named["Factory Code"] = factoryCode;',
      "  }",
      "",
      "  return {",
      "    ...task,",
      "    request: requestValue || task.request || \"\",",
      "    poNumber: poNumber || task.poNumber || \"\",",
      "    poNumbers: poNumbers.length ? poNumbers : (task.poNumbers || []),",
      "    workingNumber: workingNumber || task.workingNumber || \"\",",
      "    factoryCode: factoryCode || task.factoryCode || \"\",",
      "    namedCustomAttributes: named,",
      "  };",
      "}",
      "",
      "function n8nNonNullText(value) {",
      "  const text = normalizeText(value);",
      '  return text && text.toLowerCase() !== "null" ? text : "";',
      "}",
      "",
      "function n8nIsPurchaseOrderNumber(value) {",
      "  return /^\\d{10}$/.test(n8nNonNullText(value));",
      "}",
      "",
      "function n8nCollectPurchaseOrderNumbers(named = {}, codes = {}) {",
      "  const values = [",
      '    named["S4 PO No"],',
      '    named["S4 Market PO No"],',
      '    named["PO Number"],',
      "    codes.string7,",
      "  ].map(n8nNonNullText);",
      "  return [...new Set(values.filter(n8nIsPurchaseOrderNumber))];",
      "}",
      "",
      "function n8nFindWorkingNumber(codes = {}) {",
      "  return Object.values(codes)",
      "    .map(n8nNonNullText)",
      "    .find((value) => /^RC[A-Z0-9]{6,}$/i.test(value)) || \"\";",
      "}",
      "",
      "function n8nIsFactoryCode(value) {",
      "  const text = n8nNonNullText(value);",
      "  return /[a-z]/i.test(text) && /\\d/.test(text) && text.length <= 20;",
      "}",
      "",
      "function n8nNormalizeTaskCollection(payload) {",
      "  if (Array.isArray(payload)) return payload;",
      "  if (Array.isArray(payload?.value)) return payload.value;",
      "  if (Array.isArray(payload?.results)) return payload.results;",
      "  if (Array.isArray(payload?.d?.results)) return payload.d.results;",
      "  return [];",
      "}",
      "",
    ].join(lineEnding);
    source =
      source.slice(0, helperInsertionAt) +
      helperBlock +
      source.slice(helperInsertionAt);
  }

  const legacyAllTasksLine =
    "  const allTasks = extractTaskCenterTasksFromRequestRecords([record]);";
  const normalizedAllTasksLines = [
    "  const allTasks = extractTaskCenterTasksFromRequestRecords([record])",
    "    .map(n8nNormalizeDirectTaskSummary);",
  ].join(lineEnding);
  if (source.includes(legacyAllTasksLine)) {
    source = source.replace(legacyAllTasksLine, normalizedAllTasksLines);
  } else if (!source.includes(".map(n8nNormalizeDirectTaskSummary);")) {
    throw new Error("n8n Task Center patch: direct task normalization point was not found.");
  }

  if (!source.includes("function n8nNormalizeDirectTaskSummary")) {
    const normalizeCollectionMarker = "function n8nNormalizeTaskCollection(payload) {";
    const normalizeCollectionAt = source.indexOf(normalizeCollectionMarker);
    if (normalizeCollectionAt < 0) {
      throw new Error("n8n Task Center patch: task collection normalizer insertion point was not found.");
    }
    const directTaskNormalizerBlock = [
      "function n8nNormalizeDirectTaskSummary(task = {}) {",
      "  const taskType = normalizeText(task.taskType);",
      "  const normalizedTaskType = taskType.toLowerCase();",
      "  const codes = task.customCodeValues || {};",
      "  const named = { ...(task.namedCustomAttributes || {}) };",
      "  const requestValue = n8nNonNullText(codes.string2);",
      "  const directFieldType = [",
      '    "provide feedback",',
      '    "proceed with request",',
      '    "update system and proceed with request",',
      "  ].includes(normalizedTaskType);",
      "  const requestAreaType = [",
      '    "review sub-ticket resolution",',
      '    "handle request",',
      '    "provide information",',
      "  ].includes(normalizedTaskType);",
      "",
      "  if (requestValue && directFieldType && !named[\"Type Of Process\"]) {",
      '    named["Type Of Process"] = requestValue;',
      "  }",
      "  if (requestValue && requestAreaType && !named[\"Request Area\"]) {",
      '    named["Request Area"] = requestValue;',
      "  }",
      "",
      "  const poNumbers = n8nCollectPurchaseOrderNumbers(named, codes);",
      '  const poNumber = poNumbers[0] || "";',
      "  if (poNumber && !named[\"S4 PO No\"]) {",
      '    named["S4 PO No"] = poNumber;',
      "  }",
      "",
      "  const workingNumber = n8nFindWorkingNumber(codes);",
      "  if (workingNumber && !named[\"Working Number\"]) {",
      '    named["Working Number"] = workingNumber;',
      "  }",
      "",
      "  const factoryCode = directFieldType && n8nIsFactoryCode(codes.string10)",
      "    ? n8nNonNullText(codes.string10)",
      '    : "";',
      "  if (factoryCode && !named[\"Factory Code\"]) {",
      '    named["Factory Code"] = factoryCode;',
      "  }",
      "",
      "  return {",
      "    ...task,",
      "    request: requestValue || task.request || \"\",",
      "    poNumber: poNumber || task.poNumber || \"\",",
      "    poNumbers: poNumbers.length ? poNumbers : (task.poNumbers || []),",
      "    workingNumber: workingNumber || task.workingNumber || \"\",",
      "    factoryCode: factoryCode || task.factoryCode || \"\",",
      "    namedCustomAttributes: named,",
      "  };",
      "}",
      "",
      "function n8nNonNullText(value) {",
      "  const text = normalizeText(value);",
      '  return text && text.toLowerCase() !== "null" ? text : "";',
      "}",
      "",
      "function n8nIsPurchaseOrderNumber(value) {",
      "  return /^\\d{10}$/.test(n8nNonNullText(value));",
      "}",
      "",
      "function n8nCollectPurchaseOrderNumbers(named = {}, codes = {}) {",
      "  const values = [",
      '    named["S4 PO No"],',
      '    named["S4 Market PO No"],',
      '    named["PO Number"],',
      "    codes.string7,",
      "  ].map(n8nNonNullText);",
      "  return [...new Set(values.filter(n8nIsPurchaseOrderNumber))];",
      "}",
      "",
      "function n8nFindWorkingNumber(codes = {}) {",
      "  return Object.values(codes)",
      "    .map(n8nNonNullText)",
      "    .find((value) => /^RC[A-Z0-9]{6,}$/i.test(value)) || \"\";",
      "}",
      "",
      "function n8nIsFactoryCode(value) {",
      "  const text = n8nNonNullText(value);",
      "  return /[a-z]/i.test(text) && /\\d/.test(text) && text.length <= 20;",
      "}",
      "",
    ].join(lineEnding);
    source =
      source.slice(0, normalizeCollectionAt) +
      directTaskNormalizerBlock +
      source.slice(normalizeCollectionAt);
  }

  if (!source.includes("function n8nBuildDirectTaskRows")) {
    const directRowHelperMarker = "function n8nNormalizeTaskCollection(payload) {";
    const directRowHelperAt = source.indexOf(directRowHelperMarker);
    if (directRowHelperAt < 0) {
      throw new Error("n8n Task Center patch: direct row helper insertion point was not found.");
    }
    const directRowHelperBlock = [
      "function n8nBuildDirectTaskRows(tasks, maxTicketCount) {",
      "  const maxTasks = normalizePositiveInteger(maxTicketCount, 200);",
      "  const rows = [];",
      "  const selectedTasks = (Array.isArray(tasks) ? tasks : []).slice(0, maxTasks);",
      "  for (const task of selectedTasks) {",
      "    const named = task?.namedCustomAttributes || {};",
      "    const request = n8nNonNullText(",
      "      task?.request",
      '      || named["Type Of Process"]',
      '      || named["Request Area"]',
      '      || named["Request Category"]',
      "    );",
      "    const poItems = normalizeTicketPoItems(",
      "      task?.poItems,",
      "      task?.poNumbers,",
      "      {",
      "        poNumber: task?.poNumber,",
      "        workingNumber: task?.workingNumber,",
      "        factoryCode: task?.factoryCode || task?.factory,",
      "      }",
      "    );",
      "    const taskRows = resolveTicketOwnerRows(task, {",
      "      caseNumber: task?.caseNumber,",
      "      taskType: task?.taskType,",
      "      request,",
      "      poItems,",
      "      poNumber: poItems[0]?.poNumber || task?.poNumber || \"\",",
      "      workingNumber: task?.workingNumber || poItems[0]?.workingNumber || \"\",",
      "      factoryCode: task?.factoryCode || task?.factory || poItems[0]?.factoryCode || \"\",",
      "    });",
      "    for (const row of taskRows) {",
      "      if (",
      '        !normalizeText(row?.["Case Number"])',
      '        || !normalizeText(row?.["Task Type"])',
      '        || !normalizeText(row?.["PO Number"])',
      "      ) {",
      "        continue;",
      "      }",
      "      rows.push(row);",
      "    }",
      "  }",
      "  return mergeTicketOwnerRows(rows);",
      "}",
      "",
      "function n8nApplyTicketOwnerFieldPolicy(rows) {",
      "  return (Array.isArray(rows) ? rows : []).flatMap((row) => {",
      '    if (!normalizeText(row?.["Case Number"])',
      '      || !normalizeText(row?.["Task Type"])',
      '      || !normalizeText(row?.["PO Number"])) {',
      "      return [];",
      "    }",
      '    const taskType = normalizeComparable(row["Task Type"]);',
      "    const next = { ...row, Merch: \"\" };",
      '    if (taskType === "review main ticket resolution") {',
      '      next.Factory = "";',
      "    }",
      "    if ([",
      '      "review sub-ticket resolution",',
      '      "handle request",',
      '      "provide information",',
      "    ].includes(taskType)) {",
      '      next["Working Number"] = "";',
      '      next.Factory = "";',
      "    }",
      "    return [next];",
      "  });",
      "}",
      "",
      "function n8nDropResolvedEmptyPoRows(rows) {",
      "  const resolvedTaskKeys = new Set();",
      "  for (const row of Array.isArray(rows) ? rows : []) {",
      '    if (!normalizeText(row?.["PO Number"])) {',
      "      continue;",
      "    }",
      '    resolvedTaskKeys.add([row?.["Case Number"], row?.["Task Type"]]',
      "      .map((value) => normalizeComparable(value))",
      '      .join("|"));',
      "  }",
      "  return (Array.isArray(rows) ? rows : []).filter((row) => {",
      '    if (normalizeText(row?.["PO Number"])) {',
      "      return true;",
      "    }",
      '    const taskKey = [row?.["Case Number"], row?.["Task Type"]]',
      "      .map((value) => normalizeComparable(value))",
      '      .join("|");',
      "    return !resolvedTaskKeys.has(taskKey);",
      "  });",
      "}",
      "",
      "function n8nFilterRecoveredFailedTickets(failedTickets, directRows) {",
      "  const directRowKeys = new Set();",
      "  const directTaskKeys = new Set();",
      "  for (const row of Array.isArray(directRows) ? directRows : []) {",
      "    const taskKey = [row?.[\"Case Number\"], row?.[\"Task Type\"]]",
      "      .map((value) => normalizeComparable(value))",
      '      .join("|");',
      "    const rowKey = [taskKey, normalizeComparable(row?.[\"PO Number\"])]",
      '      .join("|");',
      "    directTaskKeys.add(taskKey);",
      "    directRowKeys.add(rowKey);",
      "  }",
      "  return (Array.isArray(failedTickets) ? failedTickets : []).filter((failure) => {",
      "    const taskKey = [failure?.caseNumber, failure?.taskType]",
      "      .map((value) => normalizeComparable(value))",
      '      .join("|");',
      "    const poNumber = normalizeComparable(failure?.poNumber);",
      "    if (poNumber) {",
      '      return !directRowKeys.has(`${taskKey}|${poNumber}`);',
      "    }",
      "    return !directTaskKeys.has(taskKey);",
      "  });",
      "}",
      "",
    ].join(lineEnding);
    source =
      source.slice(0, directRowHelperAt) +
      directRowHelperBlock +
      source.slice(directRowHelperAt);
  }

  if (!source.includes("function n8nApplyTicketOwnerFieldPolicy")) {
    const fieldPolicyMarker = "function n8nDropResolvedEmptyPoRows(rows) {";
    const fieldPolicyAt = source.indexOf(fieldPolicyMarker);
    if (fieldPolicyAt < 0) {
      throw new Error("n8n Task Center patch: field policy insertion point was not found.");
    }
    const fieldPolicyBlock = [
      "function n8nApplyTicketOwnerFieldPolicy(rows) {",
      "  return (Array.isArray(rows) ? rows : []).flatMap((row) => {",
      '    if (!normalizeText(row?.["Case Number"])',
      '      || !normalizeText(row?.["Task Type"])',
      '      || !normalizeText(row?.["PO Number"])) {',
      "      return [];",
      "    }",
      '    const taskType = normalizeComparable(row["Task Type"]);',
      "    const next = { ...row, Merch: \"\" };",
      '    if (taskType === "review main ticket resolution") {',
      '      next.Factory = "";',
      "    }",
      "    if ([",
      '      "review sub-ticket resolution",',
      '      "handle request",',
      '      "provide information",',
      "    ].includes(taskType)) {",
      '      next["Working Number"] = "";',
      '      next.Factory = "";',
      "    }",
      "    return [next];",
      "  });",
      "}",
      "",
      "",
    ].join(lineEnding);
    source =
      source.slice(0, fieldPolicyAt) +
      fieldPolicyBlock +
      source.slice(fieldPolicyAt);
  }

  const incompleteFailureMarker = "function n8nFilterRecoveredFailedTickets(failedTickets, directRows) {";
  const incompleteFailureBlock = [
      "function n8nAppendProvideFeedbackFieldFailures(failedTickets, rows, odataLookup = {}) {",
      "  const merged = [...(Array.isArray(failedTickets) ? failedTickets : [])];",
      "  const failureByRow = new Map();",
      "  const diagnosticByTicket = new Map();",
      "  for (const diagnostic of Array.isArray(odataLookup?.lookupDiagnostics)",
      "    ? odataLookup.lookupDiagnostics : []) {",
      "    const key = [diagnostic?.caseNumber, diagnostic?.taskType]",
      "      .map((value) => normalizeComparable(value))",
      '      .join("|");',
      "    if (key) {",
      "      diagnosticByTicket.set(key, diagnostic);",
      "    }",
      "  }",
      "  for (let index = 0; index < merged.length; index += 1) {",
      "    const failure = merged[index];",
      "    const key = [failure?.caseNumber, failure?.taskType, failure?.poNumber]",
      "      .map((value) => normalizeComparable(value))",
      '      .join("|");',
      "    if (key) {",
      "      failureByRow.set(key, index);",
      "    }",
      "  }",
      "  for (const row of Array.isArray(rows) ? rows : []) {",
      '    if (normalizeComparable(row?.["Task Type"]) !== "provide feedback") {',
      "      continue;",
      "    }",
      '    const ticketKey = [row?.["Case Number"], row?.["Task Type"]]',
      "      .map((value) => normalizeComparable(value))",
      '      .join("|");',
      "    const diagnostic = diagnosticByTicket.get(ticketKey);",
      "    const decisionAttempts = (Array.isArray(diagnostic?.attempts) ? diagnostic.attempts : [])",
      '      .filter((attempt) => normalizeComparable(attempt?.kind) === "decision-head");',
      "    const request = normalizeComparable(row?.Request);",
      '    const needsProvideFeedbackFields = request === "early/hold shipment"',
      '      || request === "transport mode change";',
      "    const extensionLookupFailed = needsProvideFeedbackFields",
      "      && !decisionAttempts.some((attempt) => attempt?.ok === true);",
      "    const missingFields = [\"Working Number\", \"Factory\"]",
      "      .filter((field) => !normalizeText(row?.[field]));",
      "    if (extensionLookupFailed) {",
      '      missingFields.push("Provide Feedback extension fields");',
      "    }",
      "    if (missingFields.length === 0) {",
      "      continue;",
      "    }",
      '    const key = [row?.["Case Number"], row?.["Task Type"], row?.["PO Number"]]',
      "      .map((value) => normalizeComparable(value))",
      '      .join("|");',
      "    const existingIndex = failureByRow.get(key);",
      "    if (existingIndex != null) {",
      "      const existing = merged[existingIndex] || {};",
      "      merged[existingIndex] = {",
      "        ...existing,",
      "        ok: false,",
      "        incomplete: true,",
      "        retryExhausted: true,",
      '        failureCode: extensionLookupFailed ? "PROVIDE_FEEDBACK_FIELDS_UNAVAILABLE" : existing.failureCode,',
      "        missingFields: Array.from(new Set([",
      "          ...(Array.isArray(existing.missingFields) ? existing.missingFields : []),",
      "          ...missingFields,",
      "        ])),",
      "      };",
      "      continue;",
      "    }",
      "    failureByRow.set(key, merged.length);",
      "    merged.push({",
      "      ok: false,",
      "      requestFirst: true,",
      "      incomplete: true,",
      "      retryExhausted: true,",
      '      failureCode: extensionLookupFailed ? "PROVIDE_FEEDBACK_FIELDS_UNAVAILABLE" : "PROVIDE_FEEDBACK_CORE_FIELDS_UNAVAILABLE",',
      '      caseNumber: normalizeText(row?.["Case Number"]),',
      '      taskType: normalizeText(row?.["Task Type"]),',
      "      request: normalizeText(row?.Request),",
      '      poNumber: normalizeText(row?.["PO Number"]),',
      "      missingFields,",
      '      message: `Provide Feedback OData lookup incomplete after retry: ${missingFields.join(", ")}`,',
      "    });",
      "  }",
      "  return merged;",
      "}",
      "",
      "",
    ].join(lineEnding);
  const existingIncompleteFailureAt = source.indexOf(
    "function n8nAppendProvideFeedbackFieldFailures"
  );
  const incompleteFailureAt = source.indexOf(incompleteFailureMarker);
  if (incompleteFailureAt < 0) {
    throw new Error("n8n Task Center patch: incomplete A failure insertion point was not found.");
  }
  if (existingIncompleteFailureAt >= 0) {
    source =
      source.slice(0, existingIncompleteFailureAt) +
      incompleteFailureBlock +
      source.slice(incompleteFailureAt);
  } else {
    source =
      source.slice(0, incompleteFailureAt) +
      incompleteFailureBlock +
      source.slice(incompleteFailureAt);
  }

  const poRequiredDirectTaskRowFilter = [
    "      if (",
    '        !normalizeText(row?.["Case Number"])',
    '        || !normalizeText(row?.["Task Type"])',
    '        || !normalizeText(row?.["PO Number"])',
    "      ) {",
  ].join(lineEnding);
  const missingPoTolerantDirectTaskRowFilter = [
    "      if (",
    '        !normalizeText(row?.["Case Number"])',
    '        || !normalizeText(row?.["Task Type"])',
    "      ) {",
  ].join(lineEnding);
  source = source
    .split(missingPoTolerantDirectTaskRowFilter)
    .join(poRequiredDirectTaskRowFilter);

  const strictDirectRowFilter = [
    "      if (",
    '        !normalizeText(row?.["Case Number"])',
    '        || !normalizeText(row?.["Task Type"])',
    "        || !normalizeText(row?.Request)",
    '        || !normalizeText(row?.["PO Number"])',
    "      ) {",
  ].join(lineEnding);
  const tolerantDirectRowFilter = [
    "      if (",
    '        !normalizeText(row?.["Case Number"])',
    '        || !normalizeText(row?.["Task Type"])',
    '        || !normalizeText(row?.["PO Number"])',
    "      ) {",
  ].join(lineEnding);
  source = source.split(strictDirectRowFilter).join(tolerantDirectRowFilter);

  const legacyDirectPoBlock = [
    "  const poNumber = directFieldType && n8nIsPurchaseOrderNumber(codes.string7)",
    "    ? n8nNonNullText(codes.string7)",
    '    : "";',
    "  if (poNumber && !named[\"S4 PO No\"]) {",
    '    named["S4 PO No"] = poNumber;',
    "  }",
  ].join(lineEnding);
  const currentDirectPoBlock = [
    "  const poNumbers = n8nCollectPurchaseOrderNumbers(named, codes);",
    '  const poNumber = poNumbers[0] || "";',
    "  if (poNumber && !named[\"S4 PO No\"]) {",
    '    named["S4 PO No"] = poNumber;',
    "  }",
    "",
    "  const workingNumber = n8nFindWorkingNumber(codes);",
    "  if (workingNumber && !named[\"Working Number\"]) {",
    '    named["Working Number"] = workingNumber;',
    "  }",
  ].join(lineEnding);
  source = source.split(legacyDirectPoBlock).join(currentDirectPoBlock);

  const legacyDirectReturn = [
    "    poNumbers: poNumber ? [poNumber] : (task.poNumbers || []),",
    "    factoryCode: factoryCode || task.factoryCode || \"\",",
  ].join(lineEnding);
  const currentDirectReturn = [
    "    poNumbers: poNumbers.length ? poNumbers : (task.poNumbers || []),",
    "    workingNumber: workingNumber || task.workingNumber || \"\",",
    "    factoryCode: factoryCode || task.factoryCode || \"\",",
  ].join(lineEnding);
  source = source.split(legacyDirectReturn).join(currentDirectReturn);

  const legacyFormatHelpers = [
    "function n8nIsPurchaseOrderNumber(value) {",
    "  return /^\\d{10}$/.test(n8nNonNullText(value));",
    "}",
    "",
    "function n8nIsFactoryCode(value) {",
  ].join(lineEnding);
  const currentFormatHelpers = [
    "function n8nIsPurchaseOrderNumber(value) {",
    "  return /^\\d{10}$/.test(n8nNonNullText(value));",
    "}",
    "",
    "function n8nCollectPurchaseOrderNumbers(named = {}, codes = {}) {",
    "  const values = [",
    '    named["S4 PO No"],',
    '    named["S4 Market PO No"],',
    '    named["PO Number"],',
    "    codes.string7,",
    "  ].map(n8nNonNullText);",
    "  return [...new Set(values.filter(n8nIsPurchaseOrderNumber))];",
    "}",
    "",
    "function n8nFindWorkingNumber(codes = {}) {",
    "  return Object.values(codes)",
    "    .map(n8nNonNullText)",
    "    .find((value) => /^RC[A-Z0-9]{6,}$/i.test(value)) || \"\";",
    "}",
    "",
    "function n8nIsFactoryCode(value) {",
  ].join(lineEnding);
  if (!source.includes("function n8nCollectPurchaseOrderNumbers")) {
    if (source.includes(legacyFormatHelpers)) {
      source = source.replace(legacyFormatHelpers, currentFormatHelpers);
    } else if (!source.includes("function n8nNormalizeDirectTaskSummary")) {
      throw new Error("n8n Task Center patch: PO/Working formatter upgrade point was not found.");
    }
  }
  const broadPoCollector = [
    "function n8nCollectPurchaseOrderNumbers(codes = {}) {",
    "  const preferred = n8nNonNullText(codes.string7);",
    "  const values = [preferred, ...Object.values(codes).map(n8nNonNullText)];",
    "  return [...new Set(values.filter(n8nIsPurchaseOrderNumber))];",
    "}",
  ].join(lineEnding);
  const strictPoCollector = [
    "function n8nCollectPurchaseOrderNumbers(codes = {}) {",
    "  const poNumber = n8nNonNullText(codes.string7);",
    "  return n8nIsPurchaseOrderNumber(poNumber) ? [poNumber] : [];",
    "}",
  ].join(lineEnding);
  const namedPoCollector = [
    "function n8nCollectPurchaseOrderNumbers(named = {}, codes = {}) {",
    "  const values = [",
    '    named["S4 PO No"],',
    '    named["S4 Market PO No"],',
    '    named["PO Number"],',
    "    codes.string7,",
    "  ].map(n8nNonNullText);",
    "  return [...new Set(values.filter(n8nIsPurchaseOrderNumber))];",
    "}",
  ].join(lineEnding);
  source = source
    .split(broadPoCollector).join(namedPoCollector)
    .split(strictPoCollector).join(namedPoCollector);

  source = source.split(
    "  const poNumbers = n8nCollectPurchaseOrderNumbers(codes);"
  ).join(
    "  const poNumbers = n8nCollectPurchaseOrderNumbers(named, codes);"
  );
  const earlyDirectRowsBlock = [
    "    const n8nDirectRows = n8nDirectTaskCollection?.tasks?.length",
    "      ? n8nBuildDirectTaskRows(n8nDirectTaskCollection.tasks, maxTicketCount)",
    "      : [];",
  ].join(lineEnding);
  const previouslyCanonicalDirectRowsBlock = [
    "    const n8nDirectRows = n8nDirectTaskCollection?.tasks?.length",
    "      ? n8nBuildDirectTaskRows(",
    "          taskCenterTasks.filter((task) => isTicketOwnerCandidate(task)),",
    "          maxTicketCount",
    "        )",
    "      : [];",
  ].join(lineEnding);
  source = source
    .split(earlyDirectRowsBlock).join(directCombinedRowsBlock.split(
      `    const combinedRows = n8nDropResolvedEmptyPoRows(`
    )[0].trimEnd())
    .split(previouslyCanonicalDirectRowsBlock).join(directCombinedRowsBlock.split(
      `    const combinedRows = n8nDropResolvedEmptyPoRows(`
    )[0].trimEnd());

  source = source
    .replace(
      "  const maxRows = normalizePositiveInteger(maxTicketCount, 200);",
      "  const maxTasks = normalizePositiveInteger(maxTicketCount, 200);"
    )
    .replace(
      "  for (const task of Array.isArray(tasks) ? tasks : []) {",
      [
        "  const selectedTasks = (Array.isArray(tasks) ? tasks : []).slice(0, maxTasks);",
        "  for (const task of selectedTasks) {",
      ].join(lineEnding)
    )
    .replace(
      [
        "      if (rows.length >= maxRows) {",
        "        return mergeTicketOwnerRows(rows).slice(0, maxRows);",
        "      }",
      ].join(lineEnding),
      ""
    )
    .replace(
      "  return mergeTicketOwnerRows(rows).slice(0, maxRows);",
      "  return mergeTicketOwnerRows(rows);"
    );

  const legacyDirectCollectionCall = [
    "        maxTaskCount: maxAttemptCount,",
    "        requestTimeoutMs: Math.min(45000, normalizeBrowserPageTimeoutMs(timeoutMs)),",
    "      });",
  ].join(lineEnding);
  const definitionAwareDirectCollectionCall = [
    "        maxTaskCount: maxAttemptCount,",
    "        requestTimeoutMs: Math.min(45000, normalizeBrowserPageTimeoutMs(timeoutMs)),",
    "        definitionRecords: await n8nWaitForTaskDefinitionRecords(",
    "          requestRecorder,",
    "          Math.min(10000, normalizeBrowserPageTimeoutMs(timeoutMs))",
    "        ),",
    "      });",
  ].join(lineEnding);
  source = source.split(legacyDirectCollectionCall).join(definitionAwareDirectCollectionCall);
  source = source.split(
    "        definitionRecords: requestRecorder?.records || [],"
  ).join([
    "        definitionRecords: await n8nWaitForTaskDefinitionRecords(",
    "          requestRecorder,",
    "          Math.min(10000, normalizeBrowserPageTimeoutMs(timeoutMs))",
    "        ),",
  ].join(lineEnding));

  if (!source.includes("async function n8nWaitForTaskDefinitionRecords(")) {
    const directCollectorMarker =
      "async function collectN8nDirectTaskCenterTasks(page, options = {}) {";
    const directCollectorAt = source.indexOf(directCollectorMarker);
    if (directCollectorAt < 0) {
      throw new Error("n8n Task Center patch: definition wait insertion point was not found.");
    }
    const definitionWaitHelper = [
      "async function n8nWaitForTaskDefinitionRecords(requestRecorder, timeoutMs = 10000) {",
      "  const records = Array.isArray(requestRecorder?.records)",
      "    ? requestRecorder.records",
      "    : [];",
      "  const waitMs = Math.max(0, Math.min(10000, Number(timeoutMs) || 0));",
      "  const deadline = Date.now() + waitMs;",
      "  while (Date.now() <= deadline) {",
      "    if (records.some((item) => (",
      "      item?.json",
      "      && String(item?.url || \"\").includes(\"/taskDefinitions\")",
      "    ))) {",
      "      return records;",
      "    }",
      "    if (Date.now() >= deadline) {",
      "      break;",
      "    }",
      "    await new Promise((resolve) => setTimeout(resolve, 200));",
      "  }",
      "  return records;",
      "}",
      "",
    ].join(lineEnding);
    source =
      source.slice(0, directCollectorAt) +
      definitionWaitHelper +
      source.slice(directCollectorAt);
  }

  const legacyDirectCollectorHeader = [
    "async function collectN8nDirectTaskCenterTasks(page, options = {}) {",
    "  const maxTaskCount = normalizePositiveInteger(options.maxTaskCount, 200);",
    "  const requestTimeoutMs = Math.max(5000, Number(options.requestTimeoutMs) || 30000);",
  ].join(lineEnding);
  const definitionAwareDirectCollectorHeader = [
    "async function collectN8nDirectTaskCenterTasks(page, options = {}) {",
    "  const maxTaskCount = normalizePositiveInteger(options.maxTaskCount, 200);",
    "  const requestTimeoutMs = Math.max(5000, Number(options.requestTimeoutMs) || 30000);",
    "  const definitionRecords = (Array.isArray(options.definitionRecords)",
    "    ? options.definitionRecords",
    "    : [])",
    "    .filter((item) => !String(item?.url || \"\").includes(N8N_DIRECT_TASKS_PATH));",
  ].join(lineEnding);
  if (!source.includes(
    "  const definitionRecords = (Array.isArray(options.definitionRecords)"
  )) {
    source = source
      .split(legacyDirectCollectorHeader)
      .join(definitionAwareDirectCollectorHeader);
  }
  source = source.split(
    "  const allTasks = extractTaskCenterTasksFromRequestRecords([record])"
  ).join(
    "  const allTasks = extractTaskCenterTasksFromRequestRecords([...definitionRecords, record])"
  );

  const legacyDirectRequestValue =
    "  const requestValue = n8nNonNullText(codes.string2);";
  const definitionAwareDirectRequestValue = [
    "  const requestValue = n8nNonNullText(",
    '    named["Type Of Process"]',
    '    || named["Request Area"]',
    '    || named["Request Category"]',
    "    || codes.string2",
    "  );",
  ].join(lineEnding);
  source = source.split(legacyDirectRequestValue).join(definitionAwareDirectRequestValue);

  source = source.split(
    "  const workingNumber = n8nFindWorkingNumber(codes);"
  ).join([
    "  const workingNumber = layout.allowWorking",
    '    ? (n8nNonNullText(named["Working Number"]) || n8nFindWorkingNumber(codes))',
    '    : "";',
  ].join(lineEnding));

  const legacyDirectFactoryValue = [
    "  const factoryCode = directFieldType && n8nIsFactoryCode(codes.string10)",
    "    ? n8nNonNullText(codes.string10)",
    '    : "";',
  ].join(lineEnding);
  const definitionAwareDirectFactoryValue = [
    '  const factoryCode = n8nNonNullText(named["Factory Code"])',
    "    || (directFieldType && n8nIsFactoryCode(codes.string10)",
    "      ? n8nNonNullText(codes.string10)",
    '      : "");',
  ].join(lineEnding);
  source = source.split(legacyDirectFactoryValue).join(definitionAwareDirectFactoryValue);

  const canonicalTaskSummaryHelpers = [
    "function n8nNormalizeDirectTaskSummary(task = {}) {",
    "  const taskType = normalizeText(task.taskType);",
    "  const normalizedTaskType = taskType.toLowerCase();",
    "  const codes = task.customCodeValues || {};",
    "  const named = { ...(task.namedCustomAttributes || {}) };",
    "  const layout = n8nResolveDirectTaskFieldLayout(normalizedTaskType, codes);",
    "  const requestValue = n8nNonNullText(",
    '    named["Type Of Process"]',
    '    || named["Request Area"]',
    '    || named["Request Category"]',
    '    || named["Task Of Process"]',
    "    || layout.request",
    "  );",
    "  const directFieldType = [",
    '    "provide feedback",',
    '    "proceed with request",',
    '    "update system and proceed with request",',
    "  ].includes(normalizedTaskType);",
    "  const requestAreaType = [",
    '    "review sub-ticket resolution",',
    '    "handle request",',
    '    "provide information",',
    "  ].includes(normalizedTaskType);",
    "",
    '  if (requestValue && directFieldType && !named["Type Of Process"]) {',
    '    named["Type Of Process"] = requestValue;',
    "  }",
    '  if (requestValue && requestAreaType && !named["Request Area"]) {',
    '    named["Request Area"] = requestValue;',
    "  }",
    "",
    "  const poNumbers = n8nCollectPurchaseOrderNumbers(named, layout.poValues);",
    '  const poNumber = poNumbers[0] || "";',
    '  if (poNumber && !named["S4 PO No"]) {',
    '    named["S4 PO No"] = poNumber;',
    "  }",
    "",
    '  const workingNumber = n8nNonNullText(named["Working Number"])',
    "    || n8nFindWorkingNumber(codes);",
    '  if (workingNumber && !named["Working Number"]) {',
    '    named["Working Number"] = workingNumber;',
    "  }",
    "",
    "  const factoryCode = layout.allowFactory",
    '    ? (n8nNonNullText(named["Factory Code"])',
    '      || (n8nIsFactoryCode(layout.factory) ? layout.factory : ""))',
    '    : "";',
    '  if (factoryCode && !named["Factory Code"]) {',
    '    named["Factory Code"] = factoryCode;',
    "  }",
    "",
    "  return {",
    "    ...task,",
    '    request: requestValue || task.request || "",',
    '    poNumber: poNumber || task.poNumber || "",',
    "    poNumbers: poNumbers.length ? poNumbers : (task.poNumbers || []),",
    '    workingNumber: workingNumber || task.workingNumber || "",',
    '    factoryCode: factoryCode || task.factoryCode || "",',
    "    namedCustomAttributes: named,",
    "  };",
    "}",
    "",
    "function n8nNonNullText(value) {",
    "  const text = normalizeText(value);",
    '  return text && text.toLowerCase() !== "null" ? text : "";',
    "}",
    "",
    "function n8nIsPurchaseOrderNumber(value) {",
    "  return /^\\d{10}$/.test(n8nNonNullText(value));",
    "}",
    "",
    "function n8nResolveDirectTaskFieldLayout(normalizedTaskType, codes = {}) {",
    '  if (normalizedTaskType === "provide feedback") {',
    "    return {",
    "      request: codes.string2,",
    "      poValues: [codes.string7, codes.string8],",
    "      factory: codes.string10,",
    "      allowWorking: true,",
    "      allowFactory: true,",
    "    };",
    "  }",
    '  if (normalizedTaskType === "review main ticket resolution") {',
    "    return {",
    '      request: "",',
    "      poValues: [],",
    '      factory: "",',
    "      allowWorking: true,",
    "      allowFactory: false,",
    "    };",
    "  }",
    "  if ([",
    '    "proceed with request",',
    '    "update system and proceed with request",',
    "  ].includes(normalizedTaskType)) {",
    "    return {",
    "      request: codes.string1,",
    "      poValues: [codes.string6, codes.string7],",
    "      factory: codes.string9,",
    "      allowWorking: true,",
    "      allowFactory: true,",
    "    };",
    "  }",
    "  if ([",
    '    "review sub-ticket resolution",',
    '    "handle request",',
    '    "provide information",',
    "  ].includes(normalizedTaskType)) {",
    "    return {",
    "      request: codes.string2,",
    "      poValues: [],",
    '      factory: "",',
    "      allowWorking: false,",
    "      allowFactory: false,",
    "    };",
    "  }",
    '  return { request: "", poValues: [], factory: "", allowWorking: false, allowFactory: false };',
    "}",
    "",
    "function n8nCollectPurchaseOrderNumbers(named = {}, explicitPoValues = []) {",
    "  const values = [",
    '    named["S4 PO No"],',
    '    named["S4 Market PO No"],',
    '    named["PO Number"],',
    "    ...explicitPoValues,",
    "  ].map(n8nNonNullText);",
    "  return [...new Set(values.filter(n8nIsPurchaseOrderNumber))];",
    "}",
    "",
    "function n8nFindWorkingNumber(codes = {}) {",
    "  return Object.values(codes)",
    "    .map(n8nNonNullText)",
    '    .find((value) => /^RC[A-Z0-9]{6,}$/i.test(value)) || "";',
    "}",
    "",
    "function n8nIsFactoryCode(value) {",
    "  const text = n8nNonNullText(value);",
    "  return /[a-z]/i.test(text) && /\\d/.test(text) && text.length <= 20;",
    "}",
    "",
  ].join(lineEnding);
  const taskSummaryHelpersPattern =
    /function n8nNormalizeDirectTaskSummary\(task = \{\}\) \{[\s\S]*?(?=function n8nBuildDirectTaskRows\(|function n8nNormalizeTaskCollection\(payload\) \{)/;
  if (!taskSummaryHelpersPattern.test(source)) {
    throw new Error("n8n Task Center patch: canonical task field routing point was not found.");
  }
  source = source.replace(taskSummaryHelpersPattern, canonicalTaskSummaryHelpers);

  source = source
    .split(
      "Math.max(1, Math.min(50, Math.ceil(maxTaskCount / N8N_DIRECT_TASK_PAGE_SIZE)))"
    )
    .join(
      "Math.max(1, Math.ceil(maxTaskCount / N8N_DIRECT_TASK_PAGE_SIZE))"
    )
    .split("Math.min(20000, normalizeBrowserPageTimeoutMs(timeoutMs))")
    .join("Math.min(300000, normalizeBrowserPageTimeoutMs(timeoutMs))")
    .split("Math.min(45000, normalizeBrowserPageTimeoutMs(timeoutMs))")
    .join("Math.min(300000, normalizeBrowserPageTimeoutMs(timeoutMs))")
    .split("Math.min(10000, normalizeBrowserPageTimeoutMs(timeoutMs))")
    .join("Math.min(300000, normalizeBrowserPageTimeoutMs(timeoutMs))")
    .split("async function n8nWaitForTaskDefinitionRecords(requestRecorder, timeoutMs = 10000)")
    .join("async function n8nWaitForTaskDefinitionRecords(requestRecorder, timeoutMs = 300000)")
    .split("Math.min(10000, Number(timeoutMs) || 0)")
    .join("Math.min(300000, Number(timeoutMs) || 0)");

  return source;
}

export function patchN8nODataSource(input) {
  let source = String(input || "").replace(/\r\n?/g, "\n");
  const lineEnding = "\n";
  source = patchLegacyEarlyHoldDecisionHeadFallback(source);

  const decisionHelperStartMarker =
    "async function lookupDecisionRequestItems(page, requestId, userTaskId, preferredPoNumber, attempts) {";
  const decisionHelperEndMarker = "async function lookupDecisionRequestComments(";
  const decisionHelperStart = source.indexOf(decisionHelperStartMarker);
  const decisionHelperEnd = decisionHelperStart >= 0
    ? source.indexOf(decisionHelperEndMarker, decisionHelperStart)
    : -1;
  if (decisionHelperStart < 0 || decisionHelperEnd < 0) {
    throw new Error("n8n OData patch: decision request helper boundaries were not found.");
  }
  const existingDecisionHelper = source.slice(decisionHelperStart, decisionHelperEnd);
  if (existingDecisionHelper.includes("N8N server split decision payload")) {
    const establishedDecisionHelper = [
      "async function lookupDecisionRequestItems(page, requestId, userTaskId, preferredPoNumber, attempts) {",
      "  const keyPath = `ProcessRequests_Head(guid'${escapeODataString(requestId)}')`;",
      "  const response = await odataGetPath(page, `${DECISIONS_SERVICE_BASE}${keyPath}`, {",
      "    \"$format\": \"json\",",
      "    \"$expand\": \"Items\",",
      "    userTaskId,",
      "  });",
      "  attempts.push(summarizeODataAttempt(\"decision-head\", \"ProcessRequests_Head\", requestId, response));",
      "  const head = firstODataResult(response);",
      "  const items = await collectLinkedODataCollection(",
      "    page,",
      "    head?.Items || head?.to_Items || response?.json?.d?.Items,",
      "    attempts,",
      "    {",
      "      phase: \"decision-head-items\",",
      "      entitySet: \"ProcessRequests_Head/Items\",",
      "      filter: requestId,",
      "    }",
      "  );",
      "  const expandedPoItems = normalizeTicketPoItems(",
      "    items,",
      "    {",
      "      poNumber: head?.POContractNumber,",
      "      workingNumber: head?.workingNumber,",
      "      factoryCode: head?.factoryCode || head?.FactoryCode,",
      "    }",
      "  );",
      "  const item = pickLookupItemByPo(expandedPoItems, preferredPoNumber)",
      "    || expandedPoItems[0]",
      "    || null;",
      "  const requestTypeCode = normalizeComparable(head?.requestTypeCode);",
      "  const commentItems = shouldLookupProvideFeedbackComments(requestTypeCode)",
      "    ? await lookupDecisionRequestComments(page, keyPath, requestId, head?.Comments, attempts)",
      "    : [];",
      "  const provideFeedbackFields = extractProvideFeedbackRequestFieldsFromPayload(",
      "    head,",
      "    items,",
      "    commentItems",
      "  );",
      "  return {",
      "    poNumber: item?.poNumber || \"\",",
      "    workingNumber: item?.workingNumber || \"\",",
      "    factoryCode: item?.factoryCode || \"\",",
      "    poItems: expandedPoItems,",
      "    source: item ? (items.length > 0 ? \"ProcessRequests_Head/Items\" : \"ProcessRequests_Head\") : \"\",",
      "    ...provideFeedbackFields,",
      "    provideFeedbackFields,",
      "  };",
      "}",
      "",
    ].join(lineEnding);
    source = source.slice(0, decisionHelperStart)
      + establishedDecisionHelper
      + source.slice(decisionHelperEnd);
  }

  const earlyHoldLookupMergeMarker = [
    "    resolvedRequestPoItems = normalizeTicketPoItems(requestLookup.poItems).length > 0;",
    "    poItems = normalizeTicketPoItems(poItems, requestLookup.poItems, requestLookup);",
  ].join(lineEnding);
  const legacyEarlyHoldSiblingFieldFillBlock = [
    earlyHoldLookupMergeMarker,
    "    if (includeEarlyHoldFields) {",
    "      const sharedFields = requestLookup.earlyHoldFields || requestLookup;",
    "      poItems = poItems.map((item) => ({",
    "        ...item,",
    '        originalMot: item.originalMot || sharedFields.originalMot || "",',
    '        podd: item.podd || sharedFields.podd || "",',
    '        requestReason: item.requestReason || sharedFields.requestReason || "",',
    '        requestedPodd: item.requestedPodd || sharedFields.requestedPodd || "",',
    '        customerComments: item.customerComments || sharedFields.customerComments || "",',
    "      }));",
    "    }",
  ].join(lineEnding);
  const provideFeedbackSiblingFieldFillBlock = [
    earlyHoldLookupMergeMarker,
    "    if (includeProvideFeedbackFields) {",
    "      const sharedFields = requestLookup.provideFeedbackFields || requestLookup;",
    "      poItems = poItems.map((item) => ({",
    "        ...item,",
    '        originalMot: item.originalMot || sharedFields.originalMot || "",',
    '        crd: item.crd || sharedFields.crd || "",',
    '        podd: item.podd || sharedFields.podd || "",',
    '        requestReason: item.requestReason || sharedFields.requestReason || "",',
    '        requestedMot: item.requestedMot || sharedFields.requestedMot || "",',
    '        requestedPodd: item.requestedPodd || sharedFields.requestedPodd || "",',
    '        customerComments: item.customerComments || sharedFields.customerComments || "",',
    "      }));",
    "    }",
  ].join(lineEnding);
  const siblingFieldFillBlock = source.includes("const includeProvideFeedbackFields")
    ? provideFeedbackSiblingFieldFillBlock
    : legacyEarlyHoldSiblingFieldFillBlock;
  if (!source.includes(siblingFieldFillBlock)) {
    if (!source.includes(earlyHoldLookupMergeMarker)) {
      throw new Error("n8n OData patch: Provide Feedback sibling field merge point was not found.");
    }
    source = source.replace(
      earlyHoldLookupMergeMarker,
      siblingFieldFillBlock
    );
  }

  const desktopConcurrencyBlock = [
    "const DEFAULT_REQUEST_LOOKUP_CONCURRENCY = 6;",
    "const MAX_REQUEST_LOOKUP_CONCURRENCY = 6;",
  ].join(lineEnding);
  const legacyN8nConcurrencyBlock = [
    "const DEFAULT_REQUEST_LOOKUP_CONCURRENCY = 10;",
    "const MAX_REQUEST_LOOKUP_CONCURRENCY = 10;",
  ].join(lineEnding);
  if (source.includes(legacyN8nConcurrencyBlock)) {
    source = source.replace(legacyN8nConcurrencyBlock, desktopConcurrencyBlock);
  } else if (!source.includes(desktopConcurrencyBlock)) {
    throw new Error("n8n OData patch: request concurrency constants were not found.");
  }

  const legacyTicketLookupCondition =
    "if (base.caseNumber && (!resolvedRequestPoItems || poItems.length <= 1)) {";
  const directTicketLookupCondition =
    "if (base.caseNumber && poItems.length === 0) {";
  const reviewMainTicketLookupCondition =
    "if (!isReviewMainTask && base.caseNumber && (!resolvedRequestPoItems || poItems.length <= 1)) {";
  const directReviewMainTicketLookupCondition =
    "if (!isReviewMainTask && base.caseNumber && poItems.length === 0) {";
  const resolvedRequestPoItemsLookupCondition = [
    "if (",
    "    !isReviewMainTask",
    "    && base.caseNumber",
    "    && !resolvedRequestPoItems",
    "  ) {",
  ].join(lineEnding);
  const directSourceFieldLookupCondition = [
    "const n8nNeedsDirectSourceFields = [",
    '  "proceed with request",',
    '  "update system and proceed with request",',
    "].includes(normalizeText(base.taskType).toLowerCase())",
    "  && !normalizeText(workingNumber);",
    "if (!isReviewMainTask && base.caseNumber && (",
    "  poItems.length === 0 || n8nNeedsDirectSourceFields",
    ")) {",
  ].join(lineEnding);
  const previousDirectSourceFieldLookupCondition = [
    "const n8nNeedsDirectSourceFields = [",
    '  "provide feedback",',
    '  "proceed with request",',
    '  "update system and proceed with request",',
    "].includes(normalizeText(base.taskType).toLowerCase())",
    "  && !normalizeText(workingNumber);",
    "if (!isReviewMainTask && base.caseNumber && (",
    "  poItems.length === 0 || n8nNeedsDirectSourceFields",
    ")) {",
  ].join(lineEnding);
  if (source.includes(reviewMainTicketLookupCondition)) {
    source = source.replace(
      reviewMainTicketLookupCondition,
      directSourceFieldLookupCondition
    );
  } else if (source.includes(previousDirectSourceFieldLookupCondition)) {
    source = source.replace(
      previousDirectSourceFieldLookupCondition,
      directSourceFieldLookupCondition
    );
  } else if (source.includes(directReviewMainTicketLookupCondition)) {
    source = source.replace(
      directReviewMainTicketLookupCondition,
      directSourceFieldLookupCondition
    );
  } else if (source.includes(resolvedRequestPoItemsLookupCondition)) {
    // The current shared module already limits the Case fallback to requests
    // whose authoritative request payload did not resolve any PO items.
  } else if (
    !source.includes("const n8nNeedsDirectSourceFields = [")
    && !source.includes(directTicketLookupCondition)
    && !source.includes(directReviewMainTicketLookupCondition)
    && !source.includes(resolvedRequestPoItemsLookupCondition)
  ) {
    if (!source.includes(legacyTicketLookupCondition)) {
      throw new Error("n8n OData patch: ticket lookup condition was not found.");
    }
    source = source.replace(
      legacyTicketLookupCondition,
      directTicketLookupCondition
    );
  }

  const sharedDetailPagePattern =
    /export function requiresTicketOwnerDetailPage\([^)]*\) \{[\s\S]*?\n\}(?=\n\n(?:async function lookupReviewSubRequestItems|export function isReviewMainTicketResolutionTask))/;
  const n8nRequestOnlyDetailPageHelper = [
    "export function requiresTicketOwnerDetailPage() {",
    "  // N8N server request-only mode: every supported Ticket type uses the",
    "  // authenticated Task Center and OData requests. Never open, claim, or",
    "  // scrape an individual child page in the scheduled server workflow.",
    "  return false;",
    "}",
  ].join(lineEnding);
  if (!source.includes("N8N server request-only mode") && sharedDetailPagePattern.test(source)) {
    source = source.replace(
      sharedDetailPagePattern,
      n8nRequestOnlyDetailPageHelper
    );
  }
  if (
    !/export function requiresTicketOwnerDetailPage\(\) \{[\s\S]*?N8N server request-only mode[\s\S]*?return false;[\s\S]*?\n\}/.test(source)
  ) {
    throw new Error("n8n OData patch: request-only detail routing helper was not found.");
  }

  const supportedTasksMarker =
    "  const supportedTasks = taskPlan.requestTasks.slice(0, maxTicketCount);";
  const appShellBootstrapCall = [
    supportedTasksMarker,
    "  // N8N server initializes the purchasing app's approuter once without",
    "  // opening any ticket detail page; all ticket data still uses requests.",
    "  await n8nEnsureODataAppShellSession(page, supportedTasks).catch((error) => {",
    "    console.warn(`[ticket-owner-statistics] OData app-shell bootstrap failed: ${error?.message || error}`);",
    "  });",
  ].join(lineEnding);
  if (!source.includes("await n8nEnsureODataAppShellSession(page, supportedTasks)")) {
    if (!source.includes(supportedTasksMarker)) {
      throw new Error("n8n OData patch: supported task boundary was not found.");
    }
    source = source.replace(supportedTasksMarker, appShellBootstrapCall);
  }

  const helperStartMarker =
    "async function lookupWorkingNumberByPo(page, poNumber, attempts) {";
  const helperEndMarker = "async function odataGetAllResults(";
  const helperStart = source.indexOf(helperStartMarker);
  const helperEnd = helperStart >= 0
    ? source.indexOf(helperEndMarker, helperStart)
    : -1;
  if (helperStart < 0 || helperEnd < 0) {
    throw new Error("n8n OData patch: PO lookup helper boundaries were not found.");
  }
  const existingHelper = source.slice(helperStart, helperEnd);
  if (!existingHelper.includes("N8N server exact PO lookup")) {
    const exactHelper = [
      "async function lookupWorkingNumberByPo(page, poNumber, attempts) {",
      "  // N8N server exact PO lookup: the authenticated SAP traces only use",
      "  // PurchaseOrdersExt + POContractNumber. Avoid the previous 30-query",
      "  // guess loop because it can outlive the SAP session on large runs.",
      "  const escapedPo = escapeODataString(poNumber);",
      "  const entitySet = \"PurchaseOrdersExt\";",
      "  const filter = `POContractNumber eq '${escapedPo}'`;",
      "  const select = \"POContractNumber,workingNumber,factoryCode\";",
      "",
      "  for (let attemptIndex = 0; attemptIndex < 3; attemptIndex += 1) {",
      "    const response = await odataGet(page, MAIN_SERVICE_BASE, entitySet, {",
      "      \"$filter\": filter,",
      "      \"$select\": select,",
      "      \"$top\": \"5\",",
      "    });",
      "    attempts.push(summarizeODataAttempt(",
      "      \"po-working-exact\",",
      "      entitySet,",
      "      `${filter};attempt=${attemptIndex + 1}`,",
      "      response",
      "    ));",
      "",
      "    const item = firstODataResult(response);",
      "    const workingNumber = normalizeODataValue(item?.workingNumber);",
      "    const factoryCode = pickFirstValue(item?.factoryCode, item?.FactoryCode);",
      "    if (workingNumber || factoryCode) {",
      "      return {",
      "        workingNumber,",
      "        factoryCode,",
      "        source: `${entitySet}:${filter}`,",
      "      };",
      "    }",
      "",
      "    const errorText = normalizeText(response?.error).toLowerCase();",
      "    const snippet = normalizeText(response?.textSnippet).toLowerCase();",
      "    const returnedLoginHtml = Boolean(response?.ok) && !response?.json && (",
      "      snippet.includes(\"<html\")",
      "      || snippet.includes(\"oauth/authorize\")",
      "      || snippet.includes(\"locationafterlogin\")",
      "      || snippet.includes(\"sign in\")",
      "    );",
      "    const transientFailure = Number(response?.status || 0) === 0 || (",
      "      errorText.includes(\"execution context was destroyed\")",
      "      || errorText.includes(\"target closed\")",
      "      || errorText.includes(\"aborted\")",
      "      || errorText.includes(\"timeout\")",
      "      || returnedLoginHtml",
      "    );",
      "    if (!transientFailure || attemptIndex >= 2) {",
      "      break;",
      "    }",
      "    await new Promise((resolve) => setTimeout(resolve, 500 * (attemptIndex + 1)));",
      "  }",
      "",
      "  return {",
      "    workingNumber: \"\",",
      "    factoryCode: \"\",",
      "    source: \"\",",
      "  };",
      "}",
      "",
    ].join(lineEnding);
    source = source.slice(0, helperStart) + exactHelper + source.slice(helperEnd);
  }

  const originalODataGetMarker = "async function odataGet(page, basePath, entitySet, params = {}) {";
  const legacyPatchedODataGetMarker = "async function n8nODataGetOnce(page, basePath, entitySet, params = {}) {";
  const patchedODataGetMarker = "async function n8nODataGetOnce(page, basePath, entitySet, params = {}, requestOrigin = \"\") {";
  if (!source.includes(patchedODataGetMarker)) {
    if (source.includes(legacyPatchedODataGetMarker)) {
      source = source.replace(legacyPatchedODataGetMarker, patchedODataGetMarker);
    } else if (source.includes(originalODataGetMarker)) {
      source = source.replace(originalODataGetMarker, patchedODataGetMarker);
    } else {
      throw new Error("n8n OData patch: request helper boundary was not found.");
    }
  }
  const odataGetHelperAt = source.indexOf(patchedODataGetMarker);
  const odataGetHelperEnd = odataGetHelperAt >= 0
    ? source.indexOf(`${lineEnding}}${lineEnding}`, odataGetHelperAt)
    : -1;
  if (odataGetHelperAt < 0 || odataGetHelperEnd < 0) {
    throw new Error("n8n OData patch: request helper body was not found.");
  }
  const odataGetHelper = source
    .slice(odataGetHelperAt, odataGetHelperEnd + lineEnding.length * 2 + 1)
    .replace(
      "return page.evaluate(async ({ path, query }) => {",
      "return page.evaluate(async ({ path, query, requestOrigin }) => {"
    )
    .replace(
      "return page.evaluate(async ({ path, query, requestTimeoutMs }) => {",
      "return page.evaluate(async ({ path, query, requestTimeoutMs, requestOrigin }) => {"
    )
    .replace(
      "new URL(path, window.location.origin)",
      "new URL(path, requestOrigin || window.location.origin)"
    )
    .replace("}, { path, query })", "}, { path, query, requestOrigin })")
    .replace(
      "}, { path, query, requestTimeoutMs: DEFAULT_ODATA_REQUEST_TIMEOUT_MS })",
      "}, { path, query, requestTimeoutMs: Math.max(1, Math.min(DEFAULT_ODATA_REQUEST_TIMEOUT_MS, n8nRemainingODataBudgetMs(page))), requestOrigin })"
    );
  source =
    source.slice(0, odataGetHelperAt) +
    odataGetHelper +
    source.slice(odataGetHelperEnd + lineEnding.length * 2 + 1);

  const originalODataGetPathMarker = "async function odataGetPath(page, path, params = {}) {";
  const legacyPatchedODataGetPathMarker = "async function n8nODataGetPathOnce(page, path, params = {}) {";
  const patchedODataGetPathMarker = "async function n8nODataGetPathOnce(page, path, params = {}, requestOrigin = \"\") {";
  if (!source.includes(patchedODataGetPathMarker)) {
    if (source.includes(legacyPatchedODataGetPathMarker)) {
      source = source.replace(legacyPatchedODataGetPathMarker, patchedODataGetPathMarker);
    } else if (source.includes(originalODataGetPathMarker)) {
      source = source.replace(originalODataGetPathMarker, patchedODataGetPathMarker);
    } else {
      throw new Error("n8n OData patch: path request helper boundary was not found.");
    }
  }
  const odataGetPathHelperAt = source.indexOf(patchedODataGetPathMarker);
  const odataGetPathHelperEnd = odataGetPathHelperAt >= 0
    ? source.indexOf(`${lineEnding}}${lineEnding}`, odataGetPathHelperAt)
    : -1;
  if (odataGetPathHelperAt < 0 || odataGetPathHelperEnd < 0) {
    throw new Error("n8n OData patch: path request helper body was not found.");
  }
  const odataGetPathHelper = source
    .slice(odataGetPathHelperAt, odataGetPathHelperEnd + lineEnding.length * 2 + 1)
    .replace(
      "return page.evaluate(async ({ path, query }) => {",
      "return page.evaluate(async ({ path, query, requestOrigin }) => {"
    )
    .replace(
      "return page.evaluate(async ({ path, query, requestTimeoutMs }) => {",
      "return page.evaluate(async ({ path, query, requestTimeoutMs, requestOrigin }) => {"
    )
    .replace(
      "new URL(path, window.location.origin)",
      "new URL(path, requestOrigin || window.location.origin)"
    )
    .replace("}, { path, query })", "}, { path, query, requestOrigin })")
    .replace(
      "}, { path, query, requestTimeoutMs: DEFAULT_ODATA_REQUEST_TIMEOUT_MS })",
      "}, { path, query, requestTimeoutMs: Math.max(1, Math.min(DEFAULT_ODATA_REQUEST_TIMEOUT_MS, n8nRemainingODataBudgetMs(page))), requestOrigin })"
    );
  source =
    source.slice(0, odataGetPathHelperAt) +
    odataGetPathHelper +
    source.slice(odataGetPathHelperEnd + lineEnding.length * 2 + 1);

  const odataGetOnceAt = source.indexOf(patchedODataGetMarker);
  const existingAppShellBootstrapAt = source.indexOf(
    "const n8nODataAppShellReadyContexts = new WeakSet();"
  );
  const existingAuthBootstrapAt = source.indexOf(
    "const n8nODataAuthBootstrapPromises = new WeakMap();"
  );
  const existingRetryAt = source.indexOf("function n8nIsTransientODataResponse(response) {");
  const retryBlockAt =
    existingAppShellBootstrapAt >= 0
      ? existingAppShellBootstrapAt
      : existingAuthBootstrapAt >= 0
      ? existingAuthBootstrapAt
      : existingRetryAt >= 0
        ? existingRetryAt
        : odataGetOnceAt;
  if (odataGetOnceAt < 0 || retryBlockAt < 0 || retryBlockAt > odataGetOnceAt) {
    throw new Error("n8n OData patch: retry helper insertion boundary was not found.");
  }
  const retryHelpers = [
    "const n8nODataAppShellReadyContexts = new WeakSet();",
    "const n8nODataAppShellPages = new WeakMap();",
    "const n8nODataAppShellUrls = new WeakMap();",
    "const n8nODataRequestOrigins = new WeakMap();",
    "const n8nODataAuthBootstrapPromises = new WeakMap();",
    "",
    "function n8nResolveODataAppShellUrl(page, tasks = []) {",
    "  const context = page?.context?.();",
    "  const storedUrl = context ? n8nODataAppShellUrls.get(context) : \"\";",
    "  if (storedUrl) {",
    "    return storedUrl;",
    "  }",
    "  const uiLink = tasks",
    "    .map((task) => normalizeText(task?.uiLink))",
    "    .find((value) => value.includes(\"WorkflowTask-DisplayMyInbox\"));",
    "  if (!uiLink) {",
    "    return \"\";",
    "  }",
    "  const pageUrl = typeof page?.url === \"function\" ? page.url() : \"\";",
    "  const baseUrl = n8nResolveODataRequestOrigin(page) || pageUrl;",
    "  let url;",
    "  try {",
    "    url = new URL(uiLink, baseUrl);",
    "  } catch {",
    "    return \"\";",
    "  }",
    "  const detailAt = url.hash.indexOf(\"&/detail_deep/\");",
    "  if (detailAt >= 0) {",
    "    url.hash = `${url.hash.slice(0, detailAt)}&/`;",
    "  }",
    "  const appShellUrl = url.toString();",
    "  if (context) {",
    "    n8nODataAppShellUrls.set(context, appShellUrl);",
    "    n8nODataRequestOrigins.set(context, url.origin);",
    "  }",
    "  return appShellUrl;",
    "}",
    "",
    "function n8nResolveODataRequestPage(page) {",
    "  const context = page?.context?.();",
    "  const appShellPage = context ? n8nODataAppShellPages.get(context) : null;",
    "  if (!appShellPage) {",
    "    return page;",
    "  }",
    "  if (typeof appShellPage.isClosed === \"function\" && appShellPage.isClosed()) {",
    "    n8nODataAppShellPages.delete(context);",
    "    n8nODataAppShellReadyContexts.delete(context);",
    "    return page;",
    "  }",
    "  return appShellPage;",
    "}",
    "",
    "function n8nResolveODataRequestOrigin(page) {",
    "  const context = page?.context?.();",
    "  const storedOrigin = context ? n8nODataRequestOrigins.get(context) : \"\";",
    "  if (storedOrigin) {",
    "    return storedOrigin;",
    "  }",
    "  const pageUrl = typeof page?.url === \"function\" ? page.url() : \"\";",
    "  try {",
    "    const url = new URL(pageUrl);",
    "    const origin = /^https?:$/.test(url.protocol) ? url.origin : \"\";",
    "    if (origin && context) {",
    "      n8nODataRequestOrigins.set(context, origin);",
    "    }",
    "    return origin;",
    "  } catch {",
    "    return \"\";",
    "  }",
    "}",
    "",
    "async function n8nResetODataAppShellSession(page) {",
    "  const context = page?.context?.();",
    "  if (!context) {",
    "    return;",
    "  }",
    "  const stalePage = n8nODataAppShellPages.get(context);",
    "  n8nODataAppShellReadyContexts.delete(context);",
    "  n8nODataAppShellPages.delete(context);",
    "  // Keep n8nODataRequestOrigins and n8nODataAppShellUrls: both are",
    "  // stable recovery anchors and must survive a stale App Shell page.",
    "  if (stalePage && stalePage !== page && typeof stalePage.close === \"function\") {",
    "    await stalePage.close().catch(() => {});",
    "  }",
    "}",
    "",
    "async function n8nEnsureODataAppShellSession(page, tasks = []) {",
    "  const context = page?.context?.();",
    "  if (!context || typeof context.newPage !== \"function\") {",
    "    throw new Error(\"Playwright browser context is unavailable\");",
    "  }",
    "  if (n8nODataAppShellReadyContexts.has(context)) {",
    "    const readyPage = n8nODataAppShellPages.get(context);",
    "    if (readyPage && !(typeof readyPage.isClosed === \"function\" && readyPage.isClosed())) {",
    "      return readyPage;",
    "    }",
    "    n8nODataAppShellReadyContexts.delete(context);",
    "    n8nODataAppShellPages.delete(context);",
    "  }",
    "  const appShellUrl = n8nResolveODataAppShellUrl(page, tasks);",
    "  if (!appShellUrl) {",
    "    return false;",
    "  }",
    "  const appShellOrigin = new URL(appShellUrl).origin;",
    "  n8nODataAppShellUrls.set(context, appShellUrl);",
    "  n8nODataRequestOrigins.set(context, appShellOrigin);",
    "  const inFlight = n8nODataAuthBootstrapPromises.get(context);",
    "  if (inFlight) {",
    "    return inFlight;",
    "  }",
    "  const bootstrap = (async () => {",
    "    const bootstrapPage = await context.newPage();",
    "    let keepOpen = false;",
    "    try {",
    "      // N8N server OData app-shell bootstrap: remove detail_deep so no",
    "      // ticket object page is opened. This only establishes approuter SSO.",
    "      await bootstrapPage.goto(appShellUrl, {",
    "        waitUntil: \"domcontentloaded\",",
    "        timeout: 300000,",
    "      });",
    "      await bootstrapPage.waitForFunction(() => {",
    "        const href = String(location.href || \"\").toLowerCase();",
    "        const body = String(document.body?.innerText || \"\").toLowerCase();",
    "        return document.readyState !== \"loading\"",
    "          && !href.includes(\"oauth/authorize\")",
    "          && !body.includes(\"enter password\");",
    "      }, null, { timeout: 300000 });",
    "      if (typeof bootstrapPage.waitForTimeout === \"function\") {",
    "        await bootstrapPage.waitForTimeout(3000);",
    "      }",
    "      const probe = await bootstrapPage.evaluate(async (path) => {",
    "        const url = new URL(`${path}ProcessRequest_SubTicket`, location.origin);",
    "        url.searchParams.set(\"$format\", \"json\");",
    "        url.searchParams.set(\"$top\", \"1\");",
    "        const response = await fetch(url.toString(), {",
    "          method: \"GET\",",
    "          credentials: \"include\",",
    "          headers: { accept: \"application/json\" },",
    "        });",
    "        const contentType = String(response.headers.get(\"content-type\") || \"\").toLowerCase();",
    "        return { ok: response.ok, status: response.status, contentType };",
    "      }, MAIN_SERVICE_BASE);",
    "      if (!probe?.ok || !String(probe?.contentType || \"\").includes(\"json\")) {",
    "        throw new Error(`purchasing app OData probe returned HTTP ${probe?.status || 0}`);",
    "      }",
    "      n8nODataAppShellReadyContexts.add(context);",
    "      n8nODataAppShellPages.set(context, bootstrapPage);",
    "      n8nODataRequestOrigins.set(context, appShellOrigin);",
    "      keepOpen = true;",
    "      return bootstrapPage;",
    "    } finally {",
    "      if (!keepOpen) {",
    "        await bootstrapPage.close().catch(() => {});",
    "      }",
    "    }",
    "  })();",
    "  n8nODataAuthBootstrapPromises.set(context, bootstrap);",
    "  try {",
    "    return await bootstrap;",
    "  } finally {",
    "    if (n8nODataAuthBootstrapPromises.get(context) === bootstrap) {",
    "      n8nODataAuthBootstrapPromises.delete(context);",
    "    }",
    "  }",
    "}",
    "",
    "function n8nIsODataAuthHtml(response) {",
    "  if (response?.json) {",
    "    return false;",
    "  }",
    "  const snippet = String(response?.textSnippet || \"\").toLowerCase();",
    "  return snippet.includes(\"<html\") && (",
    "    snippet.includes(\"oauth/authorize\")",
    "    || snippet.includes(\"locationafterlogin\")",
    "    || snippet.includes(\"authentication.\")",
    "  );",
    "}",
    "",
    "function n8nMarkODataAuthRedirect(response, bootstrapError = \"\") {",
    "  return {",
    "    ...response,",
    "    ok: false,",
    "    error: bootstrapError",
    "      ? `OData authentication bootstrap failed: ${bootstrapError}`",
    "      : \"OData authentication redirect HTML returned\",",
    "  };",
    "}",
    "",
    "function n8nIsTransientODataResponse(response) {",
    "  const status = Number(response?.status || 0);",
    "  return n8nIsODataAuthHtml(response)",
    "    || status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;",
    "}",
    "",
    "function n8nRemainingODataBudgetMs(page) {",
    "  const remainingMs = Number(page?.__tosTicketOwnerLookupRemainingMs);",
    "  return Number.isFinite(remainingMs)",
    "    ? Math.max(0, Math.floor(remainingMs))",
    "    : 120000;",
    "}",
    "",
    "const n8nODataContextCircuitBreakers = new WeakMap();",
    "",
    "function n8nODataServiceKey(path) {",
    "  const normalized = String(path || \"\").trim();",
    "  const match = normalized.match(/^\\/([^/]+)/);",
    "  return match?.[1] || normalized || \"default\";",
    "}",
    "",
    "function n8nIsODataContextCircuitOpen(page, path) {",
    "  const context = page?.context?.();",
    "  const unavailable = context ? n8nODataContextCircuitBreakers.get(context) : null;",
    "  return Boolean(unavailable?.has(n8nODataServiceKey(path)));",
    "}",
    "",
    "function n8nOpenODataContextCircuit(page, path) {",
    "  const context = page?.context?.();",
    "  if (!context) {",
    "    return;",
    "  }",
    "  const unavailable = n8nODataContextCircuitBreakers.get(context) || new Set();",
    "  unavailable.add(n8nODataServiceKey(path));",
    "  n8nODataContextCircuitBreakers.set(context, unavailable);",
    "}",
    "",
    "function n8nResolveBudgetedODataRequestPage(page, timeoutCapMs = 30000) {",
    "  const requestPage = n8nResolveODataRequestPage(page);",
    "  const remainingMs = n8nRemainingODataBudgetMs(page);",
    "  const boundedTimeoutMs = Math.max(1, Math.min(",
    "    remainingMs,",
    "    Math.max(1, Number(timeoutCapMs) || 30000)",
    "  ));",
    "  return createTicketOwnerLookupDeadlinePage(requestPage || page, {",
    "    timeoutMs: boundedTimeoutMs,",
    "    taskLabel: \"current ticket\",",
    "  });",
    "}",
    "",
    "function n8nODataRequestError(error, channel) {",
    "  return {",
    "    ok: false,",
    "    status: 0,",
    "    error: `${channel}: ${error?.message || String(error)}`,",
    "    textSnippet: \"\",",
    "    channel,",
    "  };",
    "}",
    "",
    "async function n8nWaitBeforeODataRetry(page, attemptIndex) {",
    "  // N8N server transient OData retry: SAP intermittently returns 503",
    "  // during large scheduled runs. Retry the same authenticated request",
    "  // before treating an available field as genuinely absent.",
    "  const remainingMs = n8nRemainingODataBudgetMs(page);",
    "  const delayMs = Math.min(2000, 750 * (2 ** attemptIndex), Math.max(0, remainingMs - 1));",
    "  if (delayMs <= 0) {",
    "    return;",
    "  }",
    "  await new Promise((resolve) => setTimeout(resolve, delayMs));",
    "}",
    "",
    "async function n8nODataRequestViaContext(page, path, query = {}, requestOrigin = \"\", options = {}) {",
    "  const context = page?.context?.();",
    "  const request = context?.request;",
    "  const force = options?.force === true;",
    "  const channel = String(options?.channel || \"context-request\");",
    "  if (!request || typeof request.get !== \"function\" || (!force && n8nIsODataContextCircuitOpen(page, path))) {",
    "    return null;",
    "  }",
    "  const origin = requestOrigin || n8nResolveODataRequestOrigin(page);",
    "  if (!origin) {",
    "    return null;",
    "  }",
    "  const remainingMs = n8nRemainingODataBudgetMs(page);",
    "  if (remainingMs <= 0) {",
    "    return n8nODataRequestError(new Error(\"ticket lookup budget exhausted\"), channel);",
    "  }",
    "  const url = new URL(path, origin);",
    "  for (const [key, value] of Object.entries(query)) {",
    "    if (value != null && String(value) !== \"\") {",
    "      url.searchParams.set(key, String(value));",
    "    }",
    "  }",
    "  try {",
    "    const response = await request.get(url.toString(), {",
    "      failOnStatusCode: false,",
    "      timeout: Math.max(1, Math.min(",
    "        Math.max(1, Number(options?.timeoutMs) || 15000),",
    "        remainingMs",
    "      )),",
    "      headers: { accept: \"application/json\" },",
    "    });",
    "    const text = await response.text();",
    "    let json = null;",
    "    try {",
    "      json = JSON.parse(text);",
    "    } catch {}",
    "    return {",
    "      ok: response.ok(),",
    "      status: response.status(),",
    "      json,",
    "      textSnippet: text.slice(0, 2000),",
    "      error: \"\",",
    "      channel,",
    "    };",
    "  } catch (error) {",
    "    return n8nODataRequestError(error, channel);",
    "  }",
    "}",
    "",
    "async function n8nEnsureODataServiceSession(page, path, query = {}) {",
    "  const context = page?.context?.();",
    "  if (!context || typeof context.newPage !== \"function\") {",
    "    throw new Error(\"Playwright browser context is unavailable\");",
    "  }",
    "  const inFlight = n8nODataAuthBootstrapPromises.get(context);",
    "  if (inFlight) {",
    "    return inFlight;",
    "  }",
    "  const stableOrigin = n8nODataRequestOrigins.get(context)",
    "    || n8nResolveODataRequestOrigin(page);",
    "  if (!stableOrigin) {",
    "    throw new Error(\"Stable SAP Origin is unavailable for OData reauthentication\");",
    "  }",
    "  const url = new URL(path, stableOrigin);",
    "  for (const [key, value] of Object.entries(query)) {",
    "    if (value != null && String(value) !== \"\") {",
    "      url.searchParams.set(key, String(value));",
    "    }",
    "  }",
    "  const appShellUrl = n8nODataAppShellUrls.get(context) || \"\";",
    "  const bootstrap = (async () => {",
    "    await n8nResetODataAppShellSession(page);",
    "    const bootstrapPage = await context.newPage();",
    "    let keepOpen = false;",
    "    try {",
    "      // N8N server OData auth bootstrap: discard the stale retained App",
    "      // Shell, reopen the saved app route to re-establish SSO, then probe",
    "      // the original request against the saved SAP Origin.",
    "      // No task child page is opened.",
    "      await bootstrapPage.goto(appShellUrl || url.toString(), {",
    "        waitUntil: \"domcontentloaded\",",
    "        timeout: 300000,",
    "      });",
    "      await bootstrapPage.waitForFunction((expectedOrigin) => {",
    "        const contentType = String(document.contentType || \"\").toLowerCase();",
    "        const text = String(document.body?.innerText || \"\").trim();",
    "        const href = String(location.href || \"\").toLowerCase();",
    "        const jsonPage = contentType.includes(\"json\")",
    "          || text.startsWith(\"{\") || text.startsWith(\"[\");",
    "        return jsonPage || (",
    "          location.origin === expectedOrigin",
    "          && !href.includes(\"oauth/authorize\")",
    "          && !text.toLowerCase().includes(\"enter password\")",
    "        );",
    "      }, stableOrigin, { timeout: 300000 });",
    "      if (typeof bootstrapPage.waitForTimeout === \"function\") {",
    "        await bootstrapPage.waitForTimeout(3000);",
    "      }",
    "      const probe = await bootstrapPage.evaluate(async (requestUrl) => {",
    "        const response = await fetch(requestUrl, {",
    "          method: \"GET\",",
    "          credentials: \"include\",",
    "          headers: { accept: \"application/json\" },",
    "        });",
    "        const contentType = String(response.headers.get(\"content-type\") || \"\").toLowerCase();",
    "        const text = await response.text();",
    "        const trimmed = text.trim();",
    "        return {",
    "          ok: response.ok,",
    "          status: response.status,",
    "          json: contentType.includes(\"json\") || trimmed.startsWith(\"{\") || trimmed.startsWith(\"[\"),",
    "        };",
    "      }, url.toString());",
    "      if (!probe?.ok || !probe?.json) {",
    "        throw new Error(`SAP OData reauthentication probe returned HTTP ${probe?.status || 0}`);",
    "      }",
    "      n8nODataAppShellReadyContexts.add(context);",
    "      n8nODataAppShellPages.set(context, bootstrapPage);",
    "      n8nODataRequestOrigins.set(context, stableOrigin);",
    "      if (appShellUrl) {",
    "        n8nODataAppShellUrls.set(context, appShellUrl);",
    "      }",
    "      keepOpen = true;",
    "    } finally {",
    "      if (!keepOpen) {",
    "        await bootstrapPage.close().catch(() => {});",
    "      }",
    "    }",
    "  })();",
    "  n8nODataAuthBootstrapPromises.set(context, bootstrap);",
    "  try {",
    "    await bootstrap;",
    "  } finally {",
    "    if (n8nODataAuthBootstrapPromises.get(context) === bootstrap) {",
    "      n8nODataAuthBootstrapPromises.delete(context);",
    "    }",
    "  }",
    "}",
    "",
    "async function n8nRunODataWithRetry(page, path, query, requestViaContext, requestViaPage, options = {}) {",
    "  if (options?.pageOnly === true) {",
    "    // N8N server Make Decisions compatibility: the established Microsoft",
    "    // Login / SAP BTP flow calls this service exactly once from the current",
    "    // authenticated Task Center page. Do not create ghost context requests",
    "    // or move the fetch into a separately bootstrapped App Shell page.",
    "    try {",
    "      return await requestViaPage({",
    "        timeoutMs: n8nRemainingODataBudgetMs(page),",
    "        useCallerPage: true,",
    "      });",
    "    } catch (error) {",
    "      return n8nODataRequestError(error, \"task-center-page-fetch\");",
    "    }",
    "  }",
    "  // Use the Playwright request context only as a bounded fast probe.",
    "  // Its transport can hang independently of the authenticated browser",
    "  // page, so transient failures immediately fall back to in-page fetch.",
    "  let response = null;",
    "  try {",
    "    response = await requestViaContext();",
    "  } catch (error) {",
    "    response = n8nODataRequestError(error, \"context-request\");",
    "  }",
    "  if (response?.channel === \"context-request\" && (",
    "    Number(response?.status || 0) === 0 || n8nIsODataAuthHtml(response)",
    "  )) {",
    "    n8nOpenODataContextCircuit(page, path);",
    "  }",
    "  if (response && !n8nIsTransientODataResponse(response)) {",
    "    return response;",
    "  }",
    "  if (n8nRemainingODataBudgetMs(page) <= 0) {",
    "    return n8nODataRequestError(new Error(\"ticket lookup budget exhausted\"), \"page-fetch\");",
    "  }",
    "  try {",
    "    // Reserve most of the shared budget for a final context retry. The",
    "    // browser channel is still useful when Playwright's request transport",
    "    // is unhealthy, but it must not consume the entire ticket deadline.",
    "    response = await requestViaPage({ timeoutMs: 30000 });",
    "  } catch (error) {",
    "    response = n8nODataRequestError(error, \"page-fetch\");",
    "  }",
    "  if (!n8nIsTransientODataResponse(response)) {",
    "    return response;",
    "  }",
    "  await n8nWaitBeforeODataRetry(page, 0);",
    "  const remainingMs = n8nRemainingODataBudgetMs(page);",
    "  if (remainingMs <= 0) {",
    "    return n8nIsODataAuthHtml(response)",
    "      ? n8nMarkODataAuthRedirect(response)",
    "      : response;",
    "  }",
    "  try {",
    "    const retryResponse = await requestViaContext({",
    "      force: true,",
    "      timeoutMs: remainingMs,",
    "      channel: \"context-retry\",",
    "    });",
    "    if (retryResponse) {",
    "      response = retryResponse;",
    "    }",
    "  } catch (error) {",
    "    response = n8nODataRequestError(error, \"context-retry\");",
    "  }",
    "  return n8nIsODataAuthHtml(response)",
    "    ? n8nMarkODataAuthRedirect(response)",
    "    : response;",
    "}",
    "",
    "async function odataGet(page, basePath, entitySet, params = {}) {",
    "  const path = `${basePath}${entitySet}`;",
    "  const query = { \"$format\": \"json\", ...params };",
    "  n8nResolveODataRequestOrigin(page);",
    "  return n8nRunODataWithRetry(",
    "    page,",
    "    path,",
    "    query,",
    "    async (requestOptions = {}) => n8nODataRequestViaContext(",
    "      page,",
    "      path,",
    "      query,",
    "      n8nResolveODataRequestOrigin(page),",
    "      requestOptions",
    "    ),",
    "    async (requestOptions = {}) => {",
    "      const requestOrigin = n8nResolveODataRequestOrigin(page);",
    "      const requestPage = n8nResolveBudgetedODataRequestPage(page, requestOptions.timeoutMs);",
    "      const pageResponse = await n8nODataGetOnce(",
    "        requestPage,",
    "        basePath,",
    "        entitySet,",
    "        params,",
    "        requestOrigin",
    "      );",
    "      return {",
    "        ...pageResponse,",
    "        channel: requestOptions.useCallerPage ? \"task-center-page-fetch\" : \"page-fetch\",",
    "      };",
    "    }",
    "  );",
    "}",
    "",
  ].join(lineEnding);
  source =
    source.slice(0, retryBlockAt) +
    retryHelpers +
    source.slice(odataGetOnceAt);

  const sharedImportantAttemptPattern =
    'if (/workflow|request|url|link|custom|step|context|application|task/i.test(key)) {';
  const sharedEarlyHoldImportantAttemptPattern =
    'if (/workflow|request|url|link|custom|step|context|application|task|comment|transport|mot|podd/i.test(key)) {';
  const n8nImportantAttemptPattern =
    'if (/workflow|request|url|link|custom|step|context|application|task|item|mode|transport|podd|delivery|reason|comment|outcome/i.test(key)) {';
  if (source.includes(sharedImportantAttemptPattern)) {
    source = source.replace(sharedImportantAttemptPattern, n8nImportantAttemptPattern);
  } else if (source.includes(sharedEarlyHoldImportantAttemptPattern)) {
    source = source.replace(sharedEarlyHoldImportantAttemptPattern, n8nImportantAttemptPattern);
  } else if (!source.includes(n8nImportantAttemptPattern)) {
    throw new Error("n8n OData patch: important response value matcher was not found.");
  }

  const odataGetPathOnceAt = source.indexOf(patchedODataGetPathMarker);
  const existingPathWrapperAt = source.indexOf(originalODataGetPathMarker);
  const pathWrapperAt = existingPathWrapperAt >= 0 ? existingPathWrapperAt : odataGetPathOnceAt;
  if (odataGetPathOnceAt < 0 || pathWrapperAt < 0 || pathWrapperAt > odataGetPathOnceAt) {
    throw new Error("n8n OData patch: path retry helper insertion boundary was not found.");
  }
  const retryPathHelper = [
    "async function odataGetPath(page, path, params = {}) {",
    "  const query = { \"$format\": \"json\", ...params };",
    "  const useTaskCenterPageOnly = String(path || \"\").startsWith(DECISIONS_SERVICE_BASE);",
    "  n8nResolveODataRequestOrigin(page);",
    "  return n8nRunODataWithRetry(",
    "    page,",
    "    path,",
    "    query,",
    "    async (requestOptions = {}) => n8nODataRequestViaContext(",
    "      page,",
    "      path,",
    "      query,",
    "      n8nResolveODataRequestOrigin(page),",
    "      requestOptions",
    "    ),",
    "    async (requestOptions = {}) => {",
    "      const requestOrigin = n8nResolveODataRequestOrigin(page);",
    "      const requestPage = requestOptions.useCallerPage",
    "        ? createTicketOwnerLookupDeadlinePage(page, {",
    "          timeoutMs: Math.max(1, Math.min(",
    "            n8nRemainingODataBudgetMs(page),",
    "            Math.max(1, Number(requestOptions.timeoutMs) || 120000)",
    "          )),",
    "          taskLabel: \"current ticket\",",
    "        })",
    "        : n8nResolveBudgetedODataRequestPage(page, requestOptions.timeoutMs);",
    "      const pageResponse = await n8nODataGetPathOnce(",
    "        requestPage,",
    "        path,",
    "        params,",
    "        requestOrigin",
    "      );",
    "      return {",
    "        ...pageResponse,",
    "        channel: requestOptions.useCallerPage ? \"task-center-page-fetch\" : \"page-fetch\",",
    "      };",
    "    },",
    "    { pageOnly: useTaskCenterPageOnly }",
    "  );",
    "}",
    "",
  ].join(lineEnding);
  source =
    source.slice(0, pathWrapperAt) +
    retryPathHelper +
    source.slice(odataGetPathOnceAt);

  const summarizeAttemptAt = source.indexOf("function summarizeODataAttempt(");
  const summarizeAttemptEnd = summarizeAttemptAt >= 0
    ? source.indexOf(`${lineEnding}}${lineEnding}`, summarizeAttemptAt)
    : -1;
  if (summarizeAttemptAt < 0 || summarizeAttemptEnd < 0) {
    throw new Error("n8n OData patch: attempt summarizer boundary was not found.");
  }
  const summarizeAttemptSource = source.slice(
    summarizeAttemptAt,
    summarizeAttemptEnd + lineEnding.length * 2 + 1
  );
  if (!summarizeAttemptSource.includes('channel: response?.channel || ""')) {
    const summarizedWithChannel = summarizeAttemptSource.replace(
      '    error: response?.error || "",',
      '    error: response?.error || "",' + lineEnding +
        '    channel: response?.channel || "",'
    );
    if (summarizedWithChannel === summarizeAttemptSource) {
      throw new Error("n8n OData patch: attempt error field was not found.");
    }
    source = source.slice(0, summarizeAttemptAt) +
      summarizedWithChannel +
      source.slice(summarizeAttemptEnd + lineEnding.length * 2 + 1);
  }

  return source;
}

export function patchLegacyEarlyHoldDecisionHeadFallback(input) {
  const source = String(input || "");
  const commentsExpansionOnly400Fallback =
    "if (includeEarlyHoldFields && !response?.ok && Number(response?.status || 0) === 400) {";
  const anyFailedCommentsExpansionFallback =
    "if (includeEarlyHoldFields && !response?.ok) {";
  return source
    .split(commentsExpansionOnly400Fallback)
    .join(anyFailedCommentsExpansionFallback);
}

async function main() {
  const target = process.argv[2] || DEFAULT_TARGET;
  const before = await readFile(target, "utf8");
  const after = patchTaskCenterSource(before);
  if (after !== before) {
    await writeFile(target, after, "utf8");
  }

  const odataTarget = path.join(path.dirname(target), "odata-lookups.mjs");
  const odataBefore = await readFile(odataTarget, "utf8");
  const odataAfter = patchN8nODataSource(odataBefore);
  if (odataAfter !== odataBefore) {
    await writeFile(odataTarget, odataAfter, "utf8");
  }
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryPath && entryPath === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}
