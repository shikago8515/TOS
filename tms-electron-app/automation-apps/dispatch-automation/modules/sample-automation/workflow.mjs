import { buildSampleCompletedRun } from "./result.mjs";

export async function runSampleModuleWorkflow(request, deps) {
  const activeRun = deps.registerActiveRun({
    action: "run-dispatch-automation-file",
    automationId: request.automationId,
    browser: "chromium",
    headless: request.headless,
    inputFileName: request.inputFileName,
    inputMode: request.inputMode,
    previewPdfDownloadRootDirectory: request.previewPdfDownloadRootDirectory,
    previewPdfDownloadDirectory: request.previewPdfDownloadDirectory,
    totalPoCount: request.poRows.length,
  });

  try {
    const result = await deps.runSampleAutomationFile(
      request.credentials,
      request.poRows,
      request.inputFileName,
      activeRun.runId,
      {
        headless: request.headless,
        downloadPreviewPdf: request.downloadPreviewPdf,
        previewPdfDownloadRootDirectory: request.previewPdfDownloadRootDirectory,
        previewPdfDownloadDirectory: request.previewPdfDownloadDirectory,
      },
    );
    result.inputMode = request.inputMode;
    result.automationId = request.automationId;
    result.artifacts = await deps.persistSampleRunArtifacts(result, request.poRows, activeRun.runId);
    deps.recordCompletedRun(buildSampleCompletedRun(activeRun, request, result));
    return result;
  } finally {
    deps.unregisterActiveRun(activeRun.runId);
  }
}
