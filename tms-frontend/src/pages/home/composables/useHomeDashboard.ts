import { computed, onActivated, onMounted, ref, watch, type Component } from 'vue'
import {
  CircleCheckFilled,
  Clock,
  DataAnalysis,
  TrendCharts,
} from '@element-plus/icons-vue'

import {
  fetchHomeDashboard,
  type HomeDashboardResponse,
} from '../homeDashboardApi'
import {
  formatHomeDuration,
  formatHomeRate,
  parseHomeDate,
  toBeijingDateKey,
  type HomeActivityStatus,
  type HomeAnalyticsActivity,
  type HomeCoverageSummary,
  type HomeDateRangeDays,
  type HomeModuleHealth,
  type HomeModulePerformanceRow,
  type HomePersonPerformanceRow,
  type HomeRecommendationInsight,
  type HomeTrendBucket,
} from '../homeAnalytics'
import { useHomeCopy } from '../homeCopy'
import { getHomePersonLabel, homePeople, resolveFriendlyActivityModuleLabel } from '../homeModel'
import {
  homeValueBaselineAsOf,
  summarizeHomeValueBaseline,
} from '../homeValueBaseline'

export type ActivityStatus = HomeActivityStatus
export type DashboardActivity = HomeAnalyticsActivity
export type PersonDashboardRow = HomePersonPerformanceRow
export type HomeTone = 'primary' | 'success' | 'danger' | 'warning' | 'info'

export const homeDashboardTimeZone = 'Asia/Shanghai'

export interface RecentArtifact {
  id: string
  fileName: string
  moduleLabel: string
  path: string
  createdAt: string
}

export interface HomeMetricTile {
  key: string
  label: string
  value: string
  detail: string
  unit?: string
  tone: HomeTone
  icon: Component
  isPrimary?: boolean
  isBaseline?: boolean
}

export interface HomeServiceStatusRow {
  key: string
  title: string
  detail: string
  status: string
  tone: HomeTone
  tagType: 'primary' | 'success' | 'warning' | 'info'
  icon: Component
}

export interface HomeValueDetailRow {
  id: string
  moduleLabel: string
  personLabel: string
  path: string
  monthlyManualHours: number
  monthlyAutomatedHours: number
  monthlySavedHours: number
  baselineConfigured: boolean
  total: number
  successRate: number | null
  averageDurationMs: number | null
  health: HomeModuleHealth
}

const emptySummary = {
  total: 0,
  success: 0,
  failed: 0,
  running: 0,
  pending: 0,
  successRate: null,
  activePeople: 0,
  activeModules: 0,
}

const emptyCoverage: HomeCoverageSummary = {
  configured: 0,
  active: 0,
  healthy: 0,
  attention: 0,
  inactive: 0,
}

export function useHomeDashboard() {
  const { isEnglish, t } = useHomeCopy()
  const loading = ref(false)
  const loadError = ref('')
  const dashboard = ref<HomeDashboardResponse | null>(null)
  const lastUpdated = ref<Date | null>(null)
  const hasLoadedOnce = ref(false)
  const rangeDays = ref<HomeDateRangeDays>(30)
  const personFilter = ref('all')
  const moduleFilter = ref('all')
  let requestSequence = 0

  onMounted(() => {
    void loadDashboardData()
  })

  onActivated(() => {
    if (hasLoadedOnce.value) void loadDashboardData()
  })

  watch([rangeDays, personFilter, moduleFilter], () => {
    if (hasLoadedOnce.value) void loadDashboardData()
  })

  const todayLabel = computed(() =>
    new Intl.DateTimeFormat(isEnglish.value ? 'en-US' : 'zh-CN', {
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      timeZone: homeDashboardTimeZone,
    }).format(new Date()),
  )

  const lastUpdatedLabel = computed(() => {
    if (!lastUpdated.value) return t('notRefreshed')
    return new Intl.DateTimeFormat(isEnglish.value ? 'en-US' : 'zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: homeDashboardTimeZone,
    }).format(lastUpdated.value)
  })

  const rangeLabel = computed(() => {
    if (rangeDays.value === 7) return t('recent7Days')
    if (rangeDays.value === 90) return t('recent90Days')
    return t('currentMonth')
  })

  const activitySummary = computed(() => dashboard.value?.summary || emptySummary)
  const coverageSummary = computed<HomeCoverageSummary>(() => dashboard.value?.coverage || emptyCoverage)

  const allActivities = computed<DashboardActivity[]>(() =>
    (dashboard.value?.exportActivities || []).map((activity) => ({
      id: activity.id,
      moduleId: activity.moduleId,
      source: activity.source,
      sourceLabel: activity.source === 'automation' ? t('browserAutomation') : t('excelProcessing'),
      personId: activity.personId,
      personLabel: isEnglish.value ? activity.personNameEn : activity.personName,
      moduleLabel: resolveFriendlyActivityModuleLabel(
        activity.moduleId,
        isEnglish.value ? activity.moduleNameEn : activity.moduleName,
        isEnglish.value,
      ),
      path: activity.path,
      status: activity.status,
      statusLabel: activityStatusLabel(activity.status),
      message: '',
      createdAt: activity.createdAt,
      durationMs: activity.durationMs,
    })),
  )

  const trendBuckets = computed<HomeTrendBucket[]>(() =>
    (dashboard.value?.trendBuckets || []).map((bucket) => ({
      key: bucket.key,
      label: formatTrendLabel(bucket.bucketStart, isEnglish.value),
      total: bucket.total,
      success: bucket.success,
      failed: bucket.failed,
      attention: bucket.attention,
    })),
  )

  const modulePerformanceRows = computed<HomeModulePerformanceRow[]>(() =>
    (dashboard.value?.modules || []).map((module) => ({
      moduleId: module.moduleId,
      moduleLabel: isEnglish.value ? module.moduleNameEn : module.moduleName,
      personLabel: isEnglish.value ? module.personNameEn : module.personName,
      path: module.path,
      total: module.total,
      success: module.success,
      failed: module.failed,
      running: module.running,
      pending: module.pending,
      successRate: module.successRate,
      averageDurationMs: module.averageDurationMs,
      lastCreatedAt: module.lastCreatedAt,
      health: module.health,
    })),
  )

  const moduleRankingRows = computed(() => modulePerformanceRows.value.slice(0, 4))
  const valueBaselineSummary = computed(() => summarizeHomeValueBaseline({
    personId: personFilter.value,
    moduleId: moduleFilter.value,
  }))
  const valueContributionRows = computed(() => [...valueBaselineSummary.value.projects]
    .filter((project) => project.monthlyManualHours > project.monthlyAutomatedHours)
    .sort((left, right) => (
      (right.monthlyManualHours - right.monthlyAutomatedHours)
      - (left.monthlyManualHours - left.monthlyAutomatedHours)
    ))
    .slice(0, 4))
  const detailTableRows = computed<HomeValueDetailRow[]>(() => valueBaselineSummary.value.projects
    .map((project) => {
      const performance = project.moduleId
        ? modulePerformanceRows.value.find((row) => row.moduleId === project.moduleId)
        : undefined
      const owner = project.personId
        ? homePeople.find((person) => person.id === project.personId)
        : undefined
      const monthlySavedHours = Math.max(project.monthlyManualHours - project.monthlyAutomatedHours, 0)

      return {
        id: project.id,
        moduleLabel: isEnglish.value ? project.labelEn : project.label,
        personLabel: owner ? getHomePersonLabel(owner, isEnglish.value) : t('generalTools'),
        path: project.path,
        monthlyManualHours: project.monthlyManualHours,
        monthlyAutomatedHours: project.monthlyAutomatedHours,
        monthlySavedHours,
        baselineConfigured: monthlySavedHours > 0,
        total: performance?.total || 0,
        successRate: performance?.successRate ?? null,
        averageDurationMs: performance?.averageDurationMs ?? null,
        health: performance?.health || 'idle',
      }
    })
    .sort((left, right) => right.monthlySavedHours - left.monthlySavedHours))

  const personRows = computed<PersonDashboardRow[]>(() =>
    (dashboard.value?.people || []).map((person) => {
      const personActivities = allActivities.value.filter((activity) => activity.personId === person.id)
      const modulesTouched = Array.from(new Set(personActivities.map((activity) => activity.moduleLabel).filter(Boolean)))

      return {
        id: person.id,
        name: isEnglish.value ? person.nameEn : person.name,
        initial: person.initial,
        path: person.path,
        availableModules: person.availableModules,
        total: person.total,
        success: person.success,
        failed: person.failed,
        running: person.running,
        pending: person.pending,
        successRate: person.successRate,
        activeDays: person.activeDays,
        averageDurationMs: person.averageDurationMs,
        latest: personActivities[0],
        modulesTouched,
      }
    }),
  )

  const moduleOptions = computed(() =>
    (dashboard.value?.moduleOptions || []).map((module) => ({
      value: module.id,
      label: isEnglish.value ? module.nameEn : module.name,
    })),
  )

  const recommendationInsights = computed<HomeRecommendationInsight[]>(() =>
    (dashboard.value?.recommendations || []).map((insight) => ({
      key: insight.key,
      kind: insight.kind,
      ...(typeof insight.count === 'number' ? { count: insight.count } : {}),
      ...(insight.moduleName
        ? { moduleLabel: isEnglish.value ? insight.moduleNameEn || insight.moduleName : insight.moduleName }
        : {}),
      ...(insight.path ? { path: insight.path } : {}),
    })),
  )

  const metricTiles = computed<HomeMetricTile[]>(() => [
    {
      key: 'saved-hours',
      label: t('kpiSavedHours'),
      value: valueBaselineSummary.value.available
        ? formatHomeHours(valueBaselineSummary.value.monthlySavedHours, isEnglish.value)
        : '--',
      unit: t('hoursUnit'),
      detail: valueBaselineSummary.value.totalProjects > 0
        ? t('baselineConfiguredDetail', {
          configured: valueBaselineSummary.value.configuredProjects,
          total: valueBaselineSummary.value.totalProjects,
        })
        : t('baselineUnavailableHint'),
      tone: 'primary',
      icon: Clock,
      isPrimary: true,
    },
    {
      key: 'annual-saved-hours',
      label: t('kpiAnnualSavedHours'),
      value: valueBaselineSummary.value.available
        ? formatHomeHours(valueBaselineSummary.value.annualSavedHours, isEnglish.value)
        : '--',
      unit: t('hoursPerYearUnit'),
      detail: t('kpiAnnualSavedHoursDetail'),
      tone: 'primary',
      icon: TrendCharts,
    },
    {
      key: 'baseline-coverage',
      label: t('kpiBaselineCoverage'),
      value: formatHomeRate(valueBaselineSummary.value.coverageRate),
      detail: t('kpiBaselineCoverageDetail', {
        configured: valueBaselineSummary.value.configuredProjects,
        total: valueBaselineSummary.value.totalProjects,
      }),
      tone: 'warning',
      icon: Clock,
    },
    {
      key: 'coverage',
      label: t('kpiCoverageRate'),
      value: coverageSummary.value.configured > 0
        ? formatHomeRate(coverageSummary.value.active / coverageSummary.value.configured)
        : '--',
      detail: t('kpiCoverageDetail', {
        active: coverageSummary.value.active,
        total: coverageSummary.value.configured,
      }),
      tone: 'info',
      icon: DataAnalysis,
    },
    {
      key: 'success-rate',
      label: t('kpiSuccessRate'),
      value: formatHomeRate(activitySummary.value.successRate),
      detail: t('kpiSuccessRateDetail'),
      tone: 'success',
      icon: CircleCheckFilled,
    },
  ])

  async function loadDashboardData(): Promise<void> {
    const sequence = ++requestSequence
    loading.value = true
    loadError.value = ''
    try {
      const response = await fetchHomeDashboard({
        rangeDays: rangeDays.value,
        ...(personFilter.value !== 'all' ? { personId: personFilter.value } : {}),
        ...(moduleFilter.value !== 'all' ? { moduleId: moduleFilter.value } : {}),
      })
      if (sequence !== requestSequence) return
      dashboard.value = response
      lastUpdated.value = parseHomeDate(response.generatedAt) || new Date()
    } catch (error) {
      if (sequence !== requestSequence) return
      loadError.value = readErrorMessage(error, t('automationLoadError'))
    } finally {
      if (sequence === requestSequence) {
        hasLoadedOnce.value = true
        loading.value = false
      }
    }
  }

  function exportDashboardReport(): void {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return
    const header = [
      t('reportCreatedAt'),
      t('owner'),
      t('module'),
      t('source'),
      t('status'),
      t('averageDuration'),
    ]
    const rows = allActivities.value.map((activity) => [
      activity.createdAt,
      activity.personLabel,
      activity.moduleLabel,
      activity.sourceLabel,
      activity.statusLabel,
      formatHomeDuration(activity.durationMs ?? null, isEnglish.value),
    ])
    const csv = `\uFEFF${[header, ...rows]
      .map((row) => row.map(escapeHomeCsvCell).join(','))
      .join('\r\n')}`
    const href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = href
    anchor.download = `TOS-automation-overview-${toBeijingDateKey(new Date())}.csv`
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(href)
  }

  function activityStatusLabel(status: ActivityStatus): string {
    if (status === 'success') return t('successful')
    if (status === 'failed') return t('failed')
    if (status === 'running') return t('running')
    return t('pending')
  }

  return {
    loading,
    loadError,
    todayLabel,
    lastUpdatedLabel,
    rangeLabel,
    rangeDays,
    personFilter,
    moduleFilter,
    moduleOptions,
    metricTiles,
    activitySummary,
    allActivities,
    filteredActivities: allActivities,
    trendBuckets,
    moduleRankingRows,
    detailTableRows,
    personRows,
    activePeopleCount: computed(() => activitySummary.value.activePeople),
    coverageSummary,
    valueBaselineSummary,
    valueContributionRows,
    valueBaselineAsOf: homeValueBaselineAsOf,
    recommendationInsights,
    loadDashboardData,
    exportDashboardReport,
    formatActivityTime,
    formatHomeDuration,
    formatHomeHours,
    formatHomeRate,
    statusTagType,
  }
}

export function formatHomeHours(value: number, isEnglish = false): string {
  return new Intl.NumberFormat(isEnglish ? 'en-US' : 'zh-CN', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 1,
    maximumFractionDigits: 1,
  }).format(value)
}

function formatTrendLabel(value: string, isEnglish: boolean): string {
  const date = parseHomeDate(value)
  if (!date) return '--'
  return new Intl.DateTimeFormat(isEnglish ? 'en-US' : 'zh-CN', {
    month: '2-digit',
    day: '2-digit',
    timeZone: homeDashboardTimeZone,
  }).format(date)
}

function readErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function statusTagType(status: ActivityStatus): 'success' | 'danger' | 'warning' | 'info' {
  if (status === 'success') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'running') return 'warning'
  return 'info'
}

export function formatActivityTime(
  value?: string,
  isEnglish = false,
  emptyLabel = '--',
  now = new Date(),
): string {
  const date = parseHomeDate(value)
  if (!date) return emptyLabel
  const locale = isEnglish ? 'en-US' : 'zh-CN'
  if (isBeijingToday(date.toISOString(), now)) {
    return new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: homeDashboardTimeZone,
    }).format(date)
  }
  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: homeDashboardTimeZone,
  }).format(date)
}

export function isBeijingToday(value?: string, now = new Date()): boolean {
  return toBeijingDateKey(parseHomeDate(value)) === toBeijingDateKey(now)
}

export function escapeHomeCsvCell(value: string): string {
  const safeValue = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${safeValue.replaceAll('"', '""')}"`
}
