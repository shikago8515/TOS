import type { OcRevisionResponse } from './ocTypes'

export const OC_REVISION_POLL_INTERVAL_MS = 10_000

export interface MarkedOcRevision {
  revision: number
  updatedAt: string
}

export function markOcRevision(response: OcRevisionResponse): MarkedOcRevision {
  return {
    revision: response.revision,
    updatedAt: response.updated_at,
  }
}

export function shouldReloadOcData(
  markedRevision: MarkedOcRevision | null,
  serverRevision: OcRevisionResponse,
  hasDirtyBuffer: boolean,
): boolean {
  if (markedRevision === null || hasDirtyBuffer) return false
  return markedRevision.revision !== serverRevision.revision
}
