import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { mkdtemp, readdir, readFile, rm, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { chromium } from "../../../playwright-console/node_modules/playwright/index.mjs";

import { renderPreparedInspectionReportGroups } from "./tradebeyond-workflow.mjs";

function resolveChromeExecutable() {
  const candidates = [
    process.env.TOS_CHROME_EXECUTABLE,
    process.platform === "win32" && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe")
      : "",
    process.platform === "win32" && process.env.PROGRAMFILES
      ? path.join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe")
      : "",
    process.platform === "win32" && process.env["PROGRAMFILES(X86)"]
      ? path.join(process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe")
      : "",
    process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : "",
    process.platform === "linux" ? "/usr/bin/google-chrome" : "",
    process.platform === "linux" ? "/usr/bin/google-chrome-stable" : "",
    process.platform === "linux" ? "/opt/google/chrome/chrome" : "",
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

const chromeExecutable = resolveChromeExecutable();

test(
  "real Chrome isolates Preview load errors, keeps six workers, and recovers after a crash",
  { skip: chromeExecutable ? false : "Google Chrome integration prerequisite is not installed." },
  async () => {
  const reportCount = Math.max(
    30,
    Math.floor(Number(process.env.TOS_IRAD_STRESS_REPORT_COUNT) || 30),
  );
  const downloadDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-irad-browser-recovery-"));
  let activePreviewRequests = 0;
  let maximumActivePreviewRequests = 0;
  let previewRequestCount = 0;
  const previewAttemptsByReport = new Map();
  let firstBrowser = null;
  let crashTriggered = false;
  let deletedCompletedPdfOnce = false;
  let deletedCompletedReportNo = "";
  let versionZeroPreviewWasVersionless = false;
  const transientLoadErrorReportNo = "QCR-9000000002";
  const permanentLoadErrorReportNo = "QCR-9000000003";
  const missingDetailButtonReportNo = "QCR-9000000004";
  const versionZeroReportNo = "QCR-9000000005";
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/document/quality/inspectReport/")) {
      const detailSegments = request.url.split("/");
      const detailReportNo = decodeURIComponent(detailSegments.at(-2) || "");
      const detailVersion = decodeURIComponent(detailSegments.at(-1) || "2");
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (detailReportNo === missingDetailButtonReportNo) {
        response.end("<!doctype html><html><body><app-root>Legacy inspection report detail</app-root></body></html>");
        return;
      }
      const previewHref = detailVersion === "0"
        ? `/document-review/quality/inspectReport/${detailReportNo}`
        : `/document-review/quality/inspectReport/${detailReportNo}/${detailVersion}`;
      response.end(`<!doctype html><html><body><app-root>
        Inspection Report detail
        <button onclick="location.href='${previewHref}'">Preview Report</button>
      </app-root></body></html>`);
      return;
    }
    if (!request.url?.startsWith("/document-review/quality/inspectReport/")) {
      response.writeHead(404).end("not found");
      return;
    }
    activePreviewRequests += 1;
    previewRequestCount += 1;
    maximumActivePreviewRequests = Math.max(maximumActivePreviewRequests, activePreviewRequests);
    const segments = request.url.split("/");
    const inspectReportIndex = segments.indexOf("inspectReport");
    const reportNo = decodeURIComponent(segments[inspectReportIndex + 1] || "");
    const previewVersion = decodeURIComponent(segments[inspectReportIndex + 2] || "");
    if (reportNo === versionZeroReportNo && previewVersion === "") {
      versionZeroPreviewWasVersionless = true;
    }
    const poNumber = reportNo.replace(/^QCR-/, "");
    const reportAttempt = (previewAttemptsByReport.get(reportNo) || 0) + 1;
    previewAttemptsByReport.set(reportNo, reportAttempt);
    if (!crashTriggered && previewRequestCount >= 8 && firstBrowser) {
      crashTriggered = true;
      setTimeout(() => firstBrowser.close().catch(() => undefined), 10);
    }
    setTimeout(() => {
      activePreviewRequests -= 1;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (
        reportNo === permanentLoadErrorReportNo
        || (reportNo === transientLoadErrorReportNo && reportAttempt === 1)
      ) {
        response.end("<!doctype html><html><body><app-root>Error loading inspection report</app-root></body></html>");
        return;
      }
      response.end(`<!doctype html><html><body>
        <app-review-report><main class="section-container"><app-dynamic-report>
          <h1>Inspection Report ${reportNo}</h1><p>PO ${poNumber}</p>
          <button onclick="window.print()">Print</button>
        </app-dynamic-report></main></app-review-report>
      </body></html>`);
    }, 3000);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const groupResults = Array.from({ length: reportCount }, (_, index) => {
    const poNumber = String(9000000000 + index);
    return {
      no: poNumber,
      ok: true,
      poNumber,
      fileResults: [],
      pendingReports: [{
        detailPreflightRecovered: `QCR-${poNumber}` === missingDetailButtonReportNo,
        reportNo: `QCR-${poNumber}`,
        version: `QCR-${poNumber}` === versionZeroReportNo ? 0 : 2,
      }],
    };
  });
  const activeRun = { progress: {}, runId: "browser-recovery-test" };
  const checkpointedGroups = new Set();
  let browserSessionCount = 0;

  try {
    await renderPreparedInspectionReportGroups({
      activeRun,
      authorization: {
        headers: { Authorization: "Bearer browser-recovery-test-token" },
        persistentProfileDir: "",
      },
      baseUrl,
      config: {
        inspectionReportBrowserRestartAttempts: 3,
        inspectionReportBrowserRestartDelayMs: 0,
        inspectionReportBrowserSessionReportLimit: 24,
        inspectionReportFailedQueueMaxAttempts: 2,
        inspectionReportFailedQueueRetryDelayMs: 0,
        inspectionReportPreviewTimeoutMs: 10_000,
        inspectionReportWorkerRecycleReportLimit: 4,
      },
      createBrowserSession: async ({ contextOptions }) => {
        const browser = await chromium.launch({ executablePath: chromeExecutable, headless: true });
        browserSessionCount += 1;
        if (browserSessionCount === 1) firstBrowser = browser;
        const context = await browser.newContext(contextOptions);
        return {
          browser,
          context,
          page: await context.newPage(),
          async close() {
            await browser.close();
          },
        };
      },
      downloadDirectory,
      groupResults,
      onGroupFinished: async (groupResult) => {
        checkpointedGroups.add(groupResult.no);
        if (!deletedCompletedPdfOnce && groupResult.ok && groupResult.fileResults?.[0]?.filePath) {
          deletedCompletedPdfOnce = true;
          deletedCompletedReportNo = groupResult.fileResults[0].reportNo;
          await unlink(groupResult.fileResults[0].filePath);
        }
      },
      workerCount: 6,
    });

    const files = (await readdir(downloadDirectory)).filter((name) => name.endsWith(".pdf"));
    assert.equal(crashTriggered, true);
    assert.equal(deletedCompletedPdfOnce, true);
    assert.ok(previewAttemptsByReport.get(deletedCompletedReportNo) >= 2);
    assert.ok(previewAttemptsByReport.get(missingDetailButtonReportNo) >= 1);
    assert.ok(previewAttemptsByReport.get(versionZeroReportNo) >= 1);
    assert.equal(versionZeroPreviewWasVersionless, true);
    assert.equal(activeRun.progress.browserRestartCount, 1);
    assert.ok(browserSessionCount >= 3);
    assert.equal(maximumActivePreviewRequests, 6);
    assert.equal(files.length, reportCount - 1);
    assert.ok(previewAttemptsByReport.get(transientLoadErrorReportNo) >= 2);
    assert.ok(previewAttemptsByReport.get(permanentLoadErrorReportNo) >= 2);
    const permanentlyFailedGroup = groupResults.find(
      (group) => group.permanentFailedReportResults?.some(
        (report) => report.reportNo === permanentLoadErrorReportNo,
      ),
    );
    assert.equal(
      groupResults
        .filter((group) => group !== permanentlyFailedGroup)
        .every((group) => group.ok && !group.pendingReports),
      true,
    );
    assert.equal(permanentlyFailedGroup?.ok, false);
    assert.equal(permanentlyFailedGroup?.renderExhausted, true);
    assert.equal(permanentlyFailedGroup?.retryPending, false);
    assert.equal(checkpointedGroups.size, reportCount);
    for (const fileName of files) {
      const header = (await readFile(path.join(downloadDirectory, fileName))).subarray(0, 5).toString("ascii");
      assert.equal(header, "%PDF-");
    }
  } finally {
    await firstBrowser?.close().catch(() => undefined);
    await new Promise((resolve) => server.close(resolve));
    await rm(downloadDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  },
);
