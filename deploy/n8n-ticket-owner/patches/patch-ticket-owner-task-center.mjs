import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const DEFAULT_TARGET = "/opt/tos/tms-electron-app/automation-apps/microsoft-login-n8n-demo/modules/ticket-owner-statistics/task-center-page.mjs";

export function patchTaskCenterSource(input) {
  let source = String(input || "");
  const lineEnding = source.includes("\r\n") ? "\r\n" : "\n";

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
      "async function collectN8nDirectTaskCenterTasks(page, options = {}) {",
      "  const maxTaskCount = normalizePositiveInteger(options.maxTaskCount, 200);",
      "  const requestTimeoutMs = Math.max(5000, Number(options.requestTimeoutMs) || 30000);",
      "  const maxPages = Math.max(1, Math.min(50, Math.ceil(maxTaskCount / N8N_DIRECT_TASK_PAGE_SIZE)));",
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
      "  const allTasks = extractTaskCenterTasksFromRequestRecords([record])",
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
      "  const poNumber = directFieldType && n8nIsPurchaseOrderNumber(codes.string7)",
      "    ? n8nNonNullText(codes.string7)",
      '    : "";',
      "  if (poNumber && !named[\"S4 PO No\"]) {",
      '    named["S4 PO No"] = poNumber;',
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
      "    poNumbers: poNumber ? [poNumber] : (task.poNumbers || []),",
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
      "  const poNumber = directFieldType && n8nIsPurchaseOrderNumber(codes.string7)",
      "    ? n8nNonNullText(codes.string7)",
      '    : "";',
      "  if (poNumber && !named[\"S4 PO No\"]) {",
      '    named["S4 PO No"] = poNumber;',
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
      "    poNumbers: poNumber ? [poNumber] : (task.poNumbers || []),",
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

  return source;
}

async function main() {
  const target = process.argv[2] || DEFAULT_TARGET;
  const before = await readFile(target, "utf8");
  const after = patchTaskCenterSource(before);
  if (after !== before) {
    await writeFile(target, after, "utf8");
  }
}

const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryPath && entryPath === path.resolve(fileURLToPath(import.meta.url))) {
  await main();
}
