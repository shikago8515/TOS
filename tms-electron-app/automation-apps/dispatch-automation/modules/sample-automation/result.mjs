export function buildSampleCompletedRun(activeRun, request, result) {
  return {
    runId: activeRun.runId,
    startedAt: activeRun.startedAt,
    finishedAt: result.generatedAt,
    ok: result.ok,
    finalUrl: result.finalUrl,
    inputFileName: request.inputFileName,
    inputMode: request.inputMode,
    totalPoCount: result.totalPoCount,
    completedPoCount: result.completedPoCount,
    failedPoCount: result.failedPoCount,
    previewPdfDownloadRootDirectory: result.previewPdfDownloadRootDirectory || "",
    previewPdfDownloadDirectory: result.previewPdfDownloadDirectory || "",
    previewPdfDownloadedCount: result.previewPdfDownloadedCount || 0,
    previewPdfDownloadFailedCount: result.previewPdfDownloadFailedCount || 0,
    previewPdfDownloadSkippedCount: result.previewPdfDownloadSkippedCount || 0,
    previewPdfSavedPaths: result.previewPdfSavedPaths || [],
  };
}
