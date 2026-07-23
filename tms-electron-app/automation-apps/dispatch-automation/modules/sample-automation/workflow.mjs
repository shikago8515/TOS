import { buildSampleCompletedRun } from "./result.mjs";
import { runSampleAutomationCoreWorkflow } from "./core-workflow.mjs";
import { createSampleCheckpointClient } from "./checkpoint.mjs";

export async function runSampleModuleWorkflow(request, deps) {
  const activeRun = deps.registerActiveRun({
    action: "run-sample-automation-file",
    automationId: request.automationId,
    browser: "chromium",
    headless: request.headless,
    inputFileName: request.inputFileName,
    inputMode: request.inputMode,
    previewPdfDownloadRootDirectory: request.previewPdfDownloadRootDirectory,
    previewPdfDownloadDirectory: request.previewPdfDownloadDirectory,
    totalPoCount: request.poRows.length,
  });
  const checkpoint = createSampleCheckpointClient(request.checkpoint, deps);

  try {
    await checkpoint.start();
    const result = await runSampleAutomationCoreWorkflow({
      ...request,
      runId: activeRun.runId,
    }, {
      ...deps,
      persistSamplePoCheckpoint: (itemResult) => checkpoint.writeItem(itemResult),
    });
    result.inputMode = request.inputMode;
    result.automationId = request.automationId;
    result.artifacts = await deps.persistRunArtifacts(result, request.poRows, activeRun.runId);
    await checkpoint.finalize(result);
    deps.recordCompletedRun(buildSampleCompletedRun(activeRun, request, result));
    return result;
  } catch (error) {
    await checkpoint.interrupt(error instanceof Error ? error.message : String(error || ""));
    throw error;
  } finally {
    deps.unregisterActiveRun(activeRun.runId);
  }
}
