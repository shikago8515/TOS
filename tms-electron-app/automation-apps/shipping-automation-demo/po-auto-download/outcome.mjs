export function summarizePoAutoDownloadOutcome(activeRows, downloadResults) {
  const activeCount = Array.isArray(activeRows) ? activeRows.length : 0;
  const completedResults = Array.isArray(downloadResults) ? downloadResults : [];
  const downloadedPoCount = completedResults.filter((item) => item?.ok).length;
  const failedPoCount = Math.max(0, activeCount - downloadedPoCount);

  return {
    activeCount,
    downloadedPoCount,
    failedPoCount,
    ok: failedPoCount === 0,
    statusCode: failedPoCount === 0 ? 200 : 207,
  };
}
