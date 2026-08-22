export type HomeActivityStatus = 'success' | 'failed' | 'running' | 'pending'
export type HomeActivitySource = 'automation' | 'local'
export type HomeDateRangeDays = 7 | 30 | 90
export type HomeSourceFilter = 'all' | HomeActivitySource
export type HomeStatusFilter = 'all' | 'success' | 'attention'

export interface HomeAnalyticsActivity {
  id: string
  moduleId: string
  source: HomeActivitySource
  sourceLabel: string
  personId: string
  personLabel: string
  moduleLabel: string
  path: string
  status: HomeActivityStatus
  statusLabel: string
  message: string
  createdAt: string
  durationMs?: number | null
}

export interface HomeActivityFilters {
  rangeDays: HomeDateRangeDays
  source: HomeSourceFilter
  status: HomeStatusFilter
  personId: string
  moduleId?: string
}

export interface HomeActivitySummary {
  total: number
  success: number
  failed: number
  running: number
  pending: number
  successRate: number | null
  activePeople: number
  activeModules: number
}

export interface HomeTrendBucket {
  key: string
  label: string
  total: number
  success: number
  failed: number
  attention: number
}

export type HomeModuleHealth = 'healthy' | 'attention' | 'pending' | 'idle'

export interface HomeModulePerformanceRow {
  moduleId: string
  moduleLabel: string
  personLabel: string
  path: string
  total: number
  success: number
  failed: number
  running: number
  pending: number
  successRate: number | null
  averageDurationMs: number | null
  lastCreatedAt: string
  health: HomeModuleHealth
}

export interface HomePersonDefinition {
  id: string
  name: string
  initial: string
  path: string
  availableModules: number
}

export interface HomePersonPerformanceRow extends HomePersonDefinition {
  total: number
  success: number
  failed: number
  running: number
  pending: number
  successRate: number | null
  activeDays: number
  averageDurationMs: number | null
  latest?: HomeAnalyticsActivity
  modulesTouched: string[]
}

export interface HomeCoverageSummary {
  configured: number
  active: number
  healthy: number
  attention: number
  inactive: number
}

export type HomeRecommendationKind = 'empty' | 'failure' | 'healthy' | 'pending' | 'coverage' | 'baseline'

export interface HomeRecommendationInsight {
  key: string
  kind: HomeRecommendationKind
  count?: number
  moduleLabel?: string
  path?: string
}

const dayMilliseconds = 24 * 60 * 60 * 1000
const beijingTimeZone = 'Asia/Shanghai'

export function filterHomeActivities(
  activities: readonly HomeAnalyticsActivity[],
  filters: HomeActivityFilters,
  now = new Date(),
): HomeAnalyticsActivity[] {
  const endTimestamp = now.getTime()
  const startTimestamp = filters.rangeDays === 30
    ? getBeijingMonthStartTimestamp(now)
    : endTimestamp - filters.rangeDays * dayMilliseconds

  return activities.filter((activity) => {
    const timestamp = toHomeTimestamp(activity.createdAt)
    if (timestamp < startTimestamp || timestamp > endTimestamp) return false
    if (filters.source !== 'all' && activity.source !== filters.source) return false
    if (filters.personId !== 'all' && activity.personId !== filters.personId) return false
    if (filters.moduleId && filters.moduleId !== 'all' && activity.moduleId !== filters.moduleId) return false
    if (filters.status === 'success' && activity.status !== 'success') return false
    if (filters.status === 'attention' && activity.status === 'success') return false
    return true
  })
}

export function summarizeHomeActivities(
  activities: readonly HomeAnalyticsActivity[],
): HomeActivitySummary {
  const success = activities.filter((activity) => activity.status === 'success').length
  const failed = activities.filter((activity) => activity.status === 'failed').length
  const running = activities.filter((activity) => activity.status === 'running').length
  const pending = activities.filter((activity) => activity.status === 'pending').length
  const completed = success + failed

  return {
    total: activities.length,
    success,
    failed,
    running,
    pending,
    successRate: completed > 0 ? success / completed : null,
    activePeople: new Set(
      activities
        .map((activity) => activity.personId)
        .filter((personId) => personId && personId !== 'general-tools'),
    ).size,
    activeModules: new Set(activities.map((activity) => activity.moduleId).filter(Boolean)).size,
  }
}

export function buildHomeTrendBuckets(
  activities: readonly HomeAnalyticsActivity[],
  rangeDays: HomeDateRangeDays,
  isEnglish: boolean,
  now = new Date(),
): HomeTrendBucket[] {
  const endTimestamp = now.getTime()
  const startTimestamp = rangeDays === 30
    ? getBeijingMonthStartTimestamp(now)
    : endTimestamp - rangeDays * dayMilliseconds
  const rangeMilliseconds = Math.max(endTimestamp - startTimestamp, dayMilliseconds)
  const bucketCount = Math.min(Math.max(Math.ceil(rangeMilliseconds / dayMilliseconds), 1), 12)
  const bucketMilliseconds = rangeMilliseconds / bucketCount
  const dateFormatter = new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'zh-CN', {
    month: '2-digit',
    day: '2-digit',
    timeZone: beijingTimeZone,
  })
  const buckets: HomeTrendBucket[] = Array.from({ length: bucketCount }, (_, index) => {
    const bucketStart = new Date(startTimestamp + index * bucketMilliseconds)
    return {
      key: bucketStart.toISOString(),
      label: dateFormatter.format(bucketStart),
      total: 0,
      success: 0,
      failed: 0,
      attention: 0,
    }
  })

  for (const activity of activities) {
    const timestamp = toHomeTimestamp(activity.createdAt)
    if (timestamp < startTimestamp || timestamp > endTimestamp) continue
    const rawIndex = Math.floor((timestamp - startTimestamp) / bucketMilliseconds)
    const bucket = buckets[Math.min(Math.max(rawIndex, 0), bucketCount - 1)]
    if (!bucket) continue
    bucket.total += 1
    if (activity.status === 'success') bucket.success += 1
    if (activity.status === 'failed') bucket.failed += 1
    if (activity.status !== 'success') bucket.attention += 1
  }

  return buckets
}

export function buildHomeModulePerformance(
  activities: readonly HomeAnalyticsActivity[],
): HomeModulePerformanceRow[] {
  const grouped = new Map<string, HomeAnalyticsActivity[]>()

  for (const activity of activities) {
    const key = activity.moduleId || activity.moduleLabel
    const records = grouped.get(key)
    if (records) records.push(activity)
    else grouped.set(key, [activity])
  }

  return [...grouped.entries()]
    .map(([moduleId, records]) => {
      const ordered = [...records].sort(
        (left, right) => toHomeTimestamp(right.createdAt) - toHomeTimestamp(left.createdAt),
      )
      const latest = ordered[0]
      const success = records.filter((record) => record.status === 'success').length
      const failed = records.filter((record) => record.status === 'failed').length
      const running = records.filter((record) => record.status === 'running').length
      const pending = records.filter((record) => record.status === 'pending').length
      const completed = success + failed
      const durations = records
        .map((record) => record.durationMs)
        .filter((duration): duration is number => typeof duration === 'number' && Number.isFinite(duration) && duration >= 0)

      return {
        moduleId,
        moduleLabel: latest?.moduleLabel || moduleId,
        personLabel: latest?.personLabel || '',
        path: latest?.path || '/',
        total: records.length,
        success,
        failed,
        running,
        pending,
        successRate: completed > 0 ? success / completed : null,
        averageDurationMs: durations.length
          ? durations.reduce((sum, duration) => sum + duration, 0) / durations.length
          : null,
        lastCreatedAt: latest?.createdAt || '',
        health: resolveModuleHealth({ success, failed, running, pending }),
      }
    })
    .sort((left, right) =>
      right.total - left.total
      || right.failed - left.failed
      || toHomeTimestamp(right.lastCreatedAt) - toHomeTimestamp(left.lastCreatedAt),
    )
}

export function buildHomePersonPerformance(
  activities: readonly HomeAnalyticsActivity[],
  people: readonly HomePersonDefinition[],
): HomePersonPerformanceRow[] {
  return people.map((person) => {
    const records = activities
      .filter((activity) => activity.personId === person.id)
      .sort((left, right) => toHomeTimestamp(right.createdAt) - toHomeTimestamp(left.createdAt))
    const success = records.filter((record) => record.status === 'success').length
    const failed = records.filter((record) => record.status === 'failed').length
    const running = records.filter((record) => record.status === 'running').length
    const pending = records.filter((record) => record.status === 'pending').length
    const completed = success + failed
    const durations = records
      .map((record) => record.durationMs)
      .filter((duration): duration is number => typeof duration === 'number' && Number.isFinite(duration) && duration >= 0)

    return {
      ...person,
      total: records.length,
      success,
      failed,
      running,
      pending,
      successRate: completed > 0 ? success / completed : null,
      activeDays: new Set(
        records
          .map((record) => toBeijingDateKey(parseHomeDate(record.createdAt)))
          .filter(Boolean),
      ).size,
      averageDurationMs: durations.length
        ? durations.reduce((sum, duration) => sum + duration, 0) / durations.length
        : null,
      latest: records[0],
      modulesTouched: Array.from(new Set(records.map((record) => record.moduleLabel))).slice(0, 3),
    }
  })
}

export function buildHomeCoverageSummary(
  moduleRows: readonly HomeModulePerformanceRow[],
  configuredModuleIds: readonly string[],
): HomeCoverageSummary {
  const configuredIds = new Set(configuredModuleIds.filter(Boolean))
  const inCatalog = moduleRows.filter((row) => configuredIds.has(row.moduleId))
  const healthy = inCatalog.filter((row) => row.health === 'healthy').length
  const attention = inCatalog.filter((row) => row.health === 'attention' || row.health === 'pending').length

  return {
    configured: configuredIds.size,
    active: inCatalog.length,
    healthy,
    attention,
    inactive: Math.max(configuredIds.size - inCatalog.length, 0),
  }
}

export function buildHomeRecommendationInsights(
  summary: HomeActivitySummary,
  moduleRows: readonly HomeModulePerformanceRow[],
  coverage: HomeCoverageSummary,
): HomeRecommendationInsight[] {
  const insights: HomeRecommendationInsight[] = []
  const failedModule = [...moduleRows]
    .filter((row) => row.failed > 0)
    .sort((left, right) => right.failed - left.failed || right.total - left.total)[0]

  if (summary.total === 0) {
    insights.push({ key: 'empty', kind: 'empty' })
  } else if (failedModule) {
    insights.push({
      key: `failure-${failedModule.moduleId}`,
      kind: 'failure',
      count: failedModule.failed,
      moduleLabel: failedModule.moduleLabel,
      path: failedModule.path,
    })
  } else {
    insights.push({ key: 'healthy', kind: 'healthy', count: summary.success })
  }

  const pendingCount = summary.running + summary.pending
  if (pendingCount > 0) {
    insights.push({ key: 'pending', kind: 'pending', count: pendingCount, path: '/download-center?view=activities' })
  } else {
    insights.push({ key: 'coverage', kind: 'coverage', count: coverage.inactive })
  }

  insights.push({ key: 'baseline', kind: 'baseline' })
  return insights
}

export function parseHomeDate(value?: string): Date | null {
  if (!value) return null
  const normalized = value.trim().replace(' ', 'T')
  const hasExplicitTimeZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
  const date = new Date(hasExplicitTimeZone ? normalized : `${normalized}Z`)
  return Number.isNaN(date.getTime()) ? null : date
}

export function toHomeTimestamp(value?: string): number {
  return parseHomeDate(value)?.getTime() || 0
}

export function toBeijingDateKey(date: Date | null): string {
  if (!date) return ''
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: beijingTimeZone,
  }).formatToParts(date)
  const values = new Map(parts.map((part) => [part.type, part.value]))
  return `${values.get('year') || ''}-${values.get('month') || ''}-${values.get('day') || ''}`
}

export function getBeijingMonthStartTimestamp(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    timeZone: beijingTimeZone,
  }).formatToParts(date)
  const values = new Map(parts.map((part) => [part.type, part.value]))
  const year = values.get('year') || '1970'
  const month = values.get('month') || '01'
  return Date.parse(`${year}-${month}-01T00:00:00+08:00`)
}

export function formatHomeRate(rate: number | null): string {
  return rate === null ? '--' : `${(rate * 100).toFixed(rate >= 0.995 ? 0 : 1)}%`
}

export function formatHomeDuration(durationMs: number | null, isEnglish: boolean): string {
  if (durationMs === null) return '--'
  if (durationMs < 60_000) return `${Math.max(Math.round(durationMs / 1000), 0)}s`
  const minutes = durationMs / 60_000
  return `${minutes >= 10 ? Math.round(minutes) : minutes.toFixed(1)} ${isEnglish ? 'min' : '分钟'}`
}

function resolveModuleHealth(counts: Pick<HomeModulePerformanceRow, 'success' | 'failed' | 'running' | 'pending'>): HomeModuleHealth {
  if (counts.failed > 0) return 'attention'
  if (counts.running > 0 || counts.pending > 0) return 'pending'
  if (counts.success > 0) return 'healthy'
  return 'idle'
}
