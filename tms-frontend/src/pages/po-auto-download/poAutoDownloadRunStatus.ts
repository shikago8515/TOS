export type PoAutoDownloadRunStatus = 'success' | 'partial' | 'failed'

export interface PoAutoDownloadRunOutcome {
  executorOk: boolean
  downloaded: number
  failed: number
}

export function resolvePoAutoDownloadRunStatus(
  outcome: PoAutoDownloadRunOutcome,
): PoAutoDownloadRunStatus {
  const downloaded = normalizeOutcomeCount(outcome.downloaded)
  const failed = normalizeOutcomeCount(outcome.failed)

  if (downloaded > 0 && (failed > 0 || !outcome.executorOk)) return 'partial'
  if (outcome.executorOk && failed === 0) return 'success'
  return 'failed'
}

function normalizeOutcomeCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}
