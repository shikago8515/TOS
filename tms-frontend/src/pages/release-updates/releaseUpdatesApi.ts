import { requestBackendJson } from '../../shared/api/backendClient'
import { fallbackAppVersion } from '../../shared/version/appVersion'
import bundledReleaseHistory from '../../shared/version/releaseHistory.json'
import bundledReleaseNotes from '../../shared/version/releaseNotes.json'

export type ReleaseUpdateCategory = 'added' | 'improved' | 'fixed' | string
export type ReleaseUpdatesSource = 'backend' | 'cache' | 'bundled'

export interface ReleaseUpdateRecord {
  id: number
  recordKey: string
  version: string
  releaseDate: string
  category: ReleaseUpdateCategory
  pageName: string
  pagePath: string
  title: string
  description: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface ReleaseUpdatesResponse {
  ok: boolean
  source: ReleaseUpdatesSource
  version: string
  records: ReleaseUpdateRecord[]
  total: number
}

const releaseUpdatesCacheKey = 'tos.releaseUpdates.cache.v1'
const releaseUpdatesRequestTimeoutMs = 6000

interface BundledReleaseHistoryRecord {
  recordKey: string
  version: string
  releaseDate: string
  category: ReleaseUpdateCategory
  pageName: string
  pagePath: string
  title: string
  description: string
}

interface BundledReleaseNotes {
  version?: string
  date?: string
  added?: string[]
  improved?: string[]
  fixed?: string[]
}

export async function fetchReleaseUpdates(limit = 120): Promise<ReleaseUpdatesResponse> {
  const safeLimit = Math.max(1, Math.min(limit, 300))
  const path = `/api/release-updates?limit=${safeLimit}`

  try {
    const payload = await requestBackendJson<ReleaseUpdatesResponse>({
      path,
      timeoutMs: releaseUpdatesRequestTimeoutMs,
    })
    const normalized = normalizeReleaseUpdatesPayload(payload, 'backend')
    writeReleaseUpdatesCache(normalized)
    return normalized
  } catch (error) {
    if (isRecoverableReleaseUpdatesError(error)) {
      return readCachedReleaseUpdates(safeLimit)
    }

    throw error
  }
}

export function readCachedReleaseUpdates(limit = 120): ReleaseUpdatesResponse {
  const safeLimit = Math.max(1, Math.min(limit, 300))
  const cachedPayload = readReleaseUpdatesCache()
  if (cachedPayload) {
    return sliceReleaseUpdatesPayload(cachedPayload, safeLimit, 'cache')
  }

  return buildBundledReleaseUpdates(safeLimit)
}

export function readBundledReleaseUpdates(limit = 120): ReleaseUpdatesResponse {
  const safeLimit = Math.max(1, Math.min(limit, 300))
  return buildBundledReleaseUpdates(safeLimit)
}

function normalizeReleaseUpdatesPayload(
  payload: Partial<ReleaseUpdatesResponse>,
  source: ReleaseUpdatesSource,
): ReleaseUpdatesResponse {
  const records = Array.isArray(payload.records) ? payload.records : []
  return {
    ok: Boolean(payload.ok),
    source,
    version: String(payload.version || ''),
    records,
    total: normalizeTotal(payload.total, records.length),
  }
}

function buildBundledReleaseUpdates(limit: number): ReleaseUpdatesResponse {
  const records = buildBundledReleaseHistoryRecords()
    .slice(0, limit)
    .map((record) => buildBundledRecord(record))

  return {
    ok: true,
    source: 'bundled',
    version: fallbackAppVersion,
    records,
    total: records.length,
  }
}

function buildBundledReleaseHistoryRecords(): BundledReleaseHistoryRecord[] {
  const history = bundledReleaseHistory as BundledReleaseHistoryRecord[]
  const currentRecord = buildCurrentReleaseHistoryRecord(bundledReleaseNotes as BundledReleaseNotes)
  if (!currentRecord) {
    return history
  }

  const currentVersion = normalizeVersion(currentRecord.version)
  const hasCurrentVersion = history.some((record) => normalizeVersion(record.version) === currentVersion)
  if (hasCurrentVersion) {
    return history
  }

  return [currentRecord, ...history]
}

function buildCurrentReleaseHistoryRecord(
  releaseNotes: BundledReleaseNotes,
): BundledReleaseHistoryRecord | undefined {
  const version = String(releaseNotes.version || fallbackAppVersion).trim()
  const releaseNoteItem = selectReleaseNoteItem(releaseNotes)
  if (!version || !releaseNoteItem) {
    return undefined
  }

  return {
    recordKey: `builtin-${version}-${releaseNoteItem.category}-current-release-notes`,
    version,
    releaseDate: String(releaseNotes.date || '').trim(),
    category: releaseNoteItem.category,
    pageName: '版本更新',
    pagePath: '/release-updates',
    title: releaseNoteItem.title,
    description: `当前版本更新：${releaseNoteItem.title}`,
  }
}

function selectReleaseNoteItem(
  releaseNotes: BundledReleaseNotes,
): { category: ReleaseUpdateCategory, title: string } | undefined {
  const categoryEntries: Array<[ReleaseUpdateCategory, string[] | undefined]> = [
    ['added', releaseNotes.added],
    ['improved', releaseNotes.improved],
    ['fixed', releaseNotes.fixed],
  ]

  for (const [category, items] of categoryEntries) {
    const title = items?.map((item) => item.trim()).find(Boolean)
    if (title) {
      return { category, title }
    }
  }

  return undefined
}

function buildBundledRecord(record: BundledReleaseHistoryRecord): ReleaseUpdateRecord {
  return {
    id: 0,
    recordKey: String(record.recordKey || ''),
    version: String(record.version || ''),
    releaseDate: String(record.releaseDate || ''),
    category: record.category || 'improved',
    pageName: String(record.pageName || '本地版本说明'),
    pagePath: String(record.pagePath || ''),
    title: String(record.title || ''),
    description: String(record.description || ''),
    createdBy: 'bundled',
    createdAt: '',
    updatedAt: '',
  }
}

function normalizeVersion(version: string | undefined): string {
  return (version ?? '').trim().replace(/^v/i, '')
}

function readReleaseUpdatesCache(): ReleaseUpdatesResponse | undefined {
  const storage = getLocalStorage()
  if (!storage) {
    return undefined
  }

  try {
    const rawValue = storage.getItem(releaseUpdatesCacheKey)
    if (!rawValue) {
      return undefined
    }

    const payload = JSON.parse(rawValue) as Partial<ReleaseUpdatesResponse>
    if (!Array.isArray(payload.records) || payload.records.length === 0) {
      return undefined
    }

    return normalizeReleaseUpdatesPayload(payload, 'cache')
  } catch (_error) {
    storage.removeItem(releaseUpdatesCacheKey)
    return undefined
  }
}

function writeReleaseUpdatesCache(payload: ReleaseUpdatesResponse): void {
  const storage = getLocalStorage()
  if (!storage || payload.records.length === 0) {
    return
  }

  try {
    storage.setItem(
      releaseUpdatesCacheKey,
      JSON.stringify({
        ok: true,
        source: 'backend',
        version: payload.version,
        records: payload.records,
        total: normalizeTotal(payload.total, payload.records.length),
      }),
    )
  } catch (_error) {
    // Local cache is an optimization only.
  }
}

function sliceReleaseUpdatesPayload(
  payload: ReleaseUpdatesResponse,
  limit: number,
  source: ReleaseUpdatesSource,
): ReleaseUpdatesResponse {
  const records = payload.records.slice(0, limit)
  return {
    ok: true,
    source,
    version: payload.version || fallbackAppVersion,
    records,
    total: normalizeTotal(payload.total, payload.records.length),
  }
}

function normalizeTotal(value: unknown, fallback: number): number {
  const total = Number(value)
  if (Number.isFinite(total) && total >= fallback) {
    return total
  }
  return fallback
}

function getLocalStorage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch (_error) {
    return undefined
  }
}

function isRecoverableReleaseUpdatesError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }

  return (
    error.message.includes('无法连接 TOS 后端服务')
    || error.message.includes('无法连接后端服务')
    || error.message === 'Failed to fetch'
    || error.message.includes('缺少此接口')
  )
}
