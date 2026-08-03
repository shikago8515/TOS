import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { chromium } from "../../../playwright-console/node_modules/playwright/index.mjs";

import { renderPreparedInspectionReportGroups } from "./tradebeyond-workflow.mjs";

test("real Chrome keeps six workers, restarts after a crash, and finishes the remaining PDFs", async () => {
  const reportCount = Math.max(
    30,
    Math.floor(Number(process.env.TOS_IRAD_STRESS_REPORT_COUNT) || 30),
  );
  const downloadDirectory = await mkdtemp(path.join(os.tmpdir(), "tos-irad-browser-recovery-"));
  let activePreviewRequests = 0;
  let maximumActivePreviewRequests = 0;
  let previewRequestCount = 0;
  let firstBrowser = null;
  let crashTriggered = false;
  const server = createServer((request, response) => {
    if (!request.url?.startsWith("/document-review/quality/inspectReport/")) {
      response.writeHead(404).end("not found");
      return;
    }
    activePreviewRequests += 1;
    previewRequestCount += 1;
    maximumActivePreviewRequests = Math.max(maximumActivePreviewRequests, activePreviewRequests);
    const segments = request.url.split("/");
    const reportNo = decodeURIComponent(segments.at(-2) || "");
    const poNumber = reportNo.replace(/^QCR-/, "");
    if (!crashTriggered && previewRequestCount >= 8 && firstBrowser) {
      crashTriggered = true;
      setTimeout(() => firstBrowser.close().catch(() => undefined), 10);
    }
    setTimeout(() => {
      activePreviewRequests -= 1;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html><body>
        <app-review-report><main class="section-container"><app-dynamic-report>
          <h1>Inspection Report ${reportNo}</h1><p>PO ${poNumber}</p>
          <button onclick="window.print()">Print</button>
        </app-dynamic-report></main></app-review-report>
      </body></html>`);
    }, 120);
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
      pendingReports: [{ reportNo: `QCR-${poNumber}`, version: 2 }],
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
        const browser = await chromium.launch({ channel: "chrome", headless: true });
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
      },
      workerCount: 6,
    });

    const files = (await readdir(downloadDirectory)).filter((name) => name.endsWith(".pdf"));
    assert.equal(crashTriggered, true);
    assert.equal(activeRun.progress.browserRestartCount, 1);
    assert.ok(browserSessionCount >= 3);
    assert.equal(maximumActivePreviewRequests, 6);
    assert.equal(files.length, reportCount);
    assert.equal(groupResults.every((group) => group.ok && !group.pendingReports), true);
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
});
