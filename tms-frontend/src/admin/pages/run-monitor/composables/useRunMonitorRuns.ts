import { computed, reactive, ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'

import {
  askRunObserverAssistant,
  fetchRunObserverDaily,
  fetchRunObserverDetail,
  fetchRunObserverRuns,
  retryRunObserverAnalysis,
} from '../../../api/runObserverApi'
import { buildBeijingDayRange, buildHourlyRunBuckets, todayInBeijing } from '../runMonitorModel'
import { fetchCompleteRunTimeline, mergeRunTimeline } from '../runTimelineLoader'
import type {
  RunMonitorFilters,
  RunObserverAnalysis,
  RunObserverConnectionState,
  RunObserverDailySummary,
  RunObserverDetailResponse,
  RunObserverRun,
  RunObserverStatus,
  IncidentHourBucket,
  RunHourBucket,
} from '../runMonitorTypes'

const issueStatuses = new Set<RunObserverStatus>(['failed', 'partial', 'interrupted', 'canceled'])

export function useRunMonitorRuns(selectedDate: Ref<string>, connectionState: Ref<RunObserverConnectionState>) {
  const { t } = useI18n()
  const filterDraft = reactive<RunMonitorFilters>(emptyFilters())
  const appliedFilters = reactive<RunMonitorFilters>(emptyFilters())
  const runs = ref<RunObserverRun[]>([])
  const timelineRuns = ref<RunObserverRun[]>([])
  const dailySummary = ref<RunObserverDailySummary | null>(null)
  const dailySummaryAvailable = ref(false)
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(20)
  const loading = ref(false)
  const loadError = ref('')
  const drawerOpen = ref(false)
  const selectedRun = ref<RunObserverRun | null>(null)
  const selectedDetail = ref<RunObserverDetailResponse | null>(null)
  const detailLoading = ref(false)
  const detailError = ref('')
  const analysisRetrying = ref(false)
  const assistantSending = ref(false)
  const assistantError = ref('')

  const hourlyBuckets = computed<RunHourBucket[]>(() => {
    const hourly = dailySummaryAvailable.value
      ? dailySummary.value?.activity.runs.hourly
      : undefined
    return hourly?.length === 24
      ? hourly.map((bucket) => ({ ...bucket, tone: bucketTone(bucket) }))
      : buildHourlyRunBuckets(timelineRuns.value, selectedDate.value)
  })
  const incidentHourlyBuckets = computed<IncidentHourBucket[]>(() => (
    dailySummaryAvailable.value && dailySummary.value?.activity.incidents.hourly.length === 24
      ? dailySummary.value.activity.incidents.hourly
      : []
  ))
  const sourceOptions = computed(() => Array.from(new Set(
    [...timelineRuns.value, ...runs.value].map((run) => run.sourceSystem).filter(Boolean),
  )).sort((left, right) => left.localeCompare(right)))
  const liveRunCount = computed(() => dailySummary.value?.metrics.counts.running
    ?? timelineRuns.value.filter((run) => run.status === 'running').length)
  const issueCount = computed(() => {
    const counts = dailySummary.value?.metrics.counts
    return counts
      ? [...issueStatuses].reduce((sum, status) => sum + (counts[status] || 0), 0)
      : timelineRuns.value.filter((run) => issueStatuses.has(run.status)).length
  })
  const successRate = computed(() => {
    const value = dailySummary.value?.metrics.successRate
    if (typeof value === 'number' && Number.isFinite(value)) return value <= 1 ? value * 100 : value
    if (timelineRuns.value.length === 0) return 0
    return timelineRuns.value.filter((run) => run.status === 'success').length / timelineRuns.value.length * 100
  })

  let loadSequence = 0
  let detailSequence = 0

  async function load(options: { silent?: boolean } = {}): Promise<void> {
    const requestId = ++loadSequence
    if (!options.silent) loading.value = true
    loadError.value = ''
    const { dateFrom, dateTo } = buildBeijingDayRange(selectedDate.value)
    const [tableResult, timelineResult, dailyResult] = await Promise.allSettled([
      fetchRunObserverRuns({ page: page.value, pageSize: pageSize.value, ...appliedFilters, dateFrom, dateTo }),
      loadTimeline({ sourceSystem: appliedFilters.sourceSystem, dateFrom, dateTo }, requestId, options.silent === true),
      fetchRunObserverDaily(selectedDate.value, appliedFilters.sourceSystem, selectedDate.value === todayInBeijing()),
    ])
    if (requestId !== loadSequence) return
    let successCount = 0
    if (tableResult.status === 'fulfilled') {
      runs.value = tableResult.value.items
      total.value = tableResult.value.total
      successCount += 1
    } else if (!options.silent) {
      runs.value = []
      total.value = 0
    }
    if (timelineResult.status === 'fulfilled') { timelineRuns.value = timelineResult.value; successCount += 1 }
    else if (!options.silent) timelineRuns.value = []
    if (dailyResult.status === 'fulfilled') {
      dailySummary.value = dailyResult.value
      dailySummaryAvailable.value = dailyResult.value.schemaVersion !== '1.0'
      successCount += 1
    } else {
      dailySummaryAvailable.value = false
      if (!options.silent) dailySummary.value = null
    }
    if (successCount < 3) {
      loadError.value = describeLoadFailure(
        [tableResult, timelineResult, dailyResult],
        t('runMonitor.loadFailed'),
      )
    }
    if (successCount === 0 && connectionState.value !== 'connected') connectionState.value = 'unavailable'
    loading.value = false
  }

  async function loadTimeline(
    query: { sourceSystem: string; dateFrom: string; dateTo: string },
    requestId: number,
    silent: boolean,
  ): Promise<RunObserverRun[]> {
    if (silent && timelineRuns.value.length > 0) {
      const latest = await fetchRunObserverRuns({ ...query, page: 1, pageSize: 100 })
      return mergeRunTimeline(timelineRuns.value, latest.items)
    }
    return fetchCompleteRunTimeline(fetchRunObserverRuns, query, () => requestId === loadSequence)
  }

  function applyFilters(): void {
    Object.assign(appliedFilters, normalizeFilters(filterDraft))
    page.value = 1
    void load()
  }

  function resetFilters(): void {
    Object.assign(filterDraft, emptyFilters())
    Object.assign(appliedFilters, emptyFilters())
    page.value = 1
    void load()
  }

  function changePage(nextPage: number): void { page.value = nextPage; void load() }
  function changePageSize(nextSize: number): void { pageSize.value = nextSize; page.value = 1; void load() }

  async function openDetail(run: RunObserverRun): Promise<void> {
    selectedRun.value = run
    selectedDetail.value = null
    detailError.value = ''
    assistantError.value = ''
    drawerOpen.value = true
    await loadDetail()
  }

  async function loadDetail(silent = false): Promise<void> {
    const run = selectedRun.value
    if (!run) return
    const requestId = ++detailSequence
    if (!silent) detailLoading.value = true
    detailError.value = ''
    try {
      const detail = await fetchRunObserverDetail(run)
      if (requestId === detailSequence && sameRun(run, selectedRun.value)) selectedDetail.value = detail
    } catch {
      if (requestId === detailSequence) detailError.value = t('runMonitor.detailLoadFailed')
    } finally {
      if (requestId === detailSequence) detailLoading.value = false
    }
  }

  async function retryAnalysis(): Promise<void> {
    const run = selectedRun.value
    if (!run || analysisRetrying.value) return
    analysisRetrying.value = true
    try {
      appendAnalysis(await retryRunObserverAnalysis(run))
      ElMessage.success(t('runMonitor.retryAccepted'))
      await loadDetail(true)
    } catch {
      ElMessage.error(t('runMonitor.analysisRetryFailed'))
    } finally {
      analysisRetrying.value = false
    }
  }

  async function askAssistant(question: string): Promise<void> {
    const run = selectedRun.value
    if (!run || assistantSending.value) return
    assistantSending.value = true
    assistantError.value = ''
    try {
      const response = await askRunObserverAssistant(run, question)
      const analysis = toInteractiveAnalysis(response, question, 'run-assistant')
      if (sameRun(run, selectedRun.value)) appendAnalysis(analysis)
      await loadDetail(true)
      if (sameRun(run, selectedRun.value)) appendAnalysis(analysis)
    } catch {
      assistantError.value = t('runMonitor.assistantFailed')
    } finally {
      assistantSending.value = false
    }
  }

  function appendAnalysis(analysis: RunObserverAnalysis): void {
    if (!selectedDetail.value) return
    selectedDetail.value = { ...selectedDetail.value, analyses: mergeAnalysis(selectedDetail.value.analyses, analysis) }
  }

  function closeDetail(): void { detailSequence += 1; assistantError.value = ''; detailError.value = '' }
  function dispose(): void { loadSequence += 1; detailSequence += 1 }

  return {
    filterDraft, appliedFilters, runs, total, page, pageSize, loading, loadError,
    hourlyBuckets, incidentHourlyBuckets, dailySummaryAvailable, sourceOptions, liveRunCount, issueCount, successRate,
    drawerOpen, selectedRun, selectedDetail, detailLoading, detailError, analysisRetrying,
    assistantSending, assistantError, load, applyFilters, resetFilters,
    changePage, changePageSize, openDetail, loadDetail, retryAnalysis,
    askAssistant, closeDetail, dispose,
  }
}

function bucketTone(
  bucket: Pick<RunHourBucket, 'running' | 'success' | 'issues'>,
): RunHourBucket['tone'] {
  const populatedKinds = [bucket.running, bucket.success, bucket.issues].filter((count) => count > 0).length
  if (populatedKinds > 1) return 'mixed'
  if (bucket.issues > 0) return 'issue'
  if (bucket.running > 0) return 'running'
  if (bucket.success > 0) return 'success'
  return 'idle'
}

function emptyFilters(): RunMonitorFilters { return { sourceSystem: '', status: '', moduleId: '', keyword: '' } }
function normalizeFilters(filters: RunMonitorFilters): RunMonitorFilters {
  return { sourceSystem: filters.sourceSystem.trim(), status: filters.status, moduleId: filters.moduleId.trim(), keyword: filters.keyword.trim() }
}
export function describeLoadFailure(
  results: PromiseSettledResult<unknown>[],
  fallback: string,
): string {
  const detail = results.find((result) => result.status === 'rejected')
  const message = detail?.status === 'rejected' && detail.reason instanceof Error
    ? detail.reason.message.trim()
    : ''
  return message && !fallback.includes(message) ? `${fallback} ${message}` : fallback
}
function mergeAnalysis(items: RunObserverAnalysis[], analysis: RunObserverAnalysis): RunObserverAnalysis[] {
  return [...items.filter((item) => !analysis.analysisId || item.analysisId !== analysis.analysisId), analysis]
}
export function toInteractiveAnalysis(
  response: { analysisId: string; message: string; answer: string; evidenceReferences: string[]; createdAt: string },
  question: string,
  provider: string,
  fingerprint = '',
): RunObserverAnalysis {
  return { analysisId: response.analysisId || `interactive-${Date.now()}`, provider, severity: 'info', category: 'interactive', confidence: null, fingerprint, summary: response.answer || response.message, suggestions: [], safeToRetry: null, evidence: [], evidenceReferences: response.evidenceReferences, question, answer: response.answer || response.message, createdAt: response.createdAt }
}
function sameRun(left: Pick<RunObserverRun, 'canonicalRunKey' | 'sourceSystem' | 'environment' | 'runId'>, right: Pick<RunObserverRun, 'canonicalRunKey' | 'sourceSystem' | 'environment' | 'runId'> | null): boolean {
  if (!right) return false
  if (left.canonicalRunKey && right.canonicalRunKey) return left.canonicalRunKey === right.canonicalRunKey
  return left.sourceSystem === right.sourceSystem && left.environment === right.environment && left.runId === right.runId
}
