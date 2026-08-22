import { computed, reactive, ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'

import {
  fetchRunObserverIncidentDetail,
  fetchRunObserverIncidents,
  reanalyzeRunObserverIncident,
} from '../../../api/runObserverApi'
import { buildBeijingDayRange } from '../runMonitorModel'
import type {
  RunIncidentFilters,
  RunObserverAnalysis,
  RunObserverIncident,
  RunObserverIncidentDetailResponse,
} from '../runMonitorTypes'

export function useRunMonitorIncidents(selectedDate: Ref<string>, runSources: Ref<string[]>) {
  const { t } = useI18n()
  const filterDraft = reactive<RunIncidentFilters>(emptyFilters())
  const appliedFilters = reactive<RunIncidentFilters>(emptyFilters())
  const incidents = ref<RunObserverIncident[]>([])
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(20)
  const loading = ref(false)
  const loaded = ref(false)
  const error = ref('')
  const drawerOpen = ref(false)
  const selectedIncident = ref<RunObserverIncident | null>(null)
  const selectedDetail = ref<RunObserverIncidentDetailResponse | null>(null)
  const detailLoading = ref(false)
  const detailError = ref('')
  const reanalyzing = ref(false)
  const sourceOptions = computed(() => Array.from(new Set(
    [...incidents.value.map((incident) => incident.sourceSystem), ...runSources.value].filter(Boolean),
  )).sort((left, right) => left.localeCompare(right)))

  let loadSequence = 0
  let detailSequence = 0

  async function load(options: { silent?: boolean } = {}): Promise<void> {
    const requestId = ++loadSequence
    if (!options.silent) loading.value = true
    error.value = ''
    const { dateFrom, dateTo } = buildBeijingDayRange(selectedDate.value)
    try {
      const response = await fetchRunObserverIncidents({ page: page.value, pageSize: pageSize.value, ...appliedFilters, dateFrom, dateTo })
      if (requestId !== loadSequence) return
      incidents.value = response.items
      total.value = response.total
    } catch {
      if (requestId === loadSequence) error.value = t('runMonitor.incidentsUnavailable')
    } finally {
      if (requestId === loadSequence) {
        loaded.value = true
        loading.value = false
      }
    }
  }

  function applyFilters(): void { Object.assign(appliedFilters, normalizeFilters(filterDraft)); page.value = 1; void load() }
  function resetFilters(): void { Object.assign(filterDraft, emptyFilters()); Object.assign(appliedFilters, emptyFilters()); page.value = 1; void load() }
  function changePage(nextPage: number): void { page.value = nextPage; void load() }
  function changePageSize(nextSize: number): void { pageSize.value = nextSize; page.value = 1; void load() }

  async function openDetail(incident: RunObserverIncident): Promise<void> {
    selectedIncident.value = incident
    selectedDetail.value = null
    detailError.value = ''
    drawerOpen.value = true
    await loadDetail()
  }

  async function loadDetail(silent = false): Promise<void> {
    const incident = selectedIncident.value
    if (!incident) return
    const requestId = ++detailSequence
    if (!silent) detailLoading.value = true
    detailError.value = ''
    try {
      const detail = await fetchRunObserverIncidentDetail(incident.incidentId)
      if (requestId === detailSequence && selectedIncident.value?.incidentId === incident.incidentId) selectedDetail.value = detail
    } catch {
      if (requestId === detailSequence) detailError.value = t('runMonitor.incidentDetailFailed')
    } finally {
      if (requestId === detailSequence) detailLoading.value = false
    }
  }

  async function reanalyze(): Promise<void> {
    const incident = selectedIncident.value
    if (!incident || reanalyzing.value) return
    reanalyzing.value = true
    try {
      appendAnalysis(await reanalyzeRunObserverIncident(incident.incidentId))
      ElMessage.success(t('runMonitor.retryAccepted'))
      await loadDetail(true)
    } catch {
      ElMessage.error(t('runMonitor.analysisRetryFailed'))
    } finally {
      reanalyzing.value = false
    }
  }

  function appendAnalysis(analysis: RunObserverAnalysis): void {
    if (!selectedDetail.value) return
    selectedDetail.value = {
      ...selectedDetail.value,
      analyses: [...selectedDetail.value.analyses.filter((item) => !analysis.analysisId || item.analysisId !== analysis.analysisId), analysis],
    }
  }

  function closeDetail(): void { detailSequence += 1; detailError.value = '' }
  function dispose(): void { loadSequence += 1; detailSequence += 1 }

  return {
    filterDraft, appliedFilters, incidents, total, page, pageSize, loading, loaded, error,
    sourceOptions, drawerOpen, selectedIncident, selectedDetail, detailLoading, detailError,
    reanalyzing, load, applyFilters, resetFilters,
    changePage, changePageSize, openDetail, loadDetail, reanalyze,
    closeDetail, dispose,
  }
}

function emptyFilters(): RunIncidentFilters { return { sourceSystem: '', status: '', severity: '', component: '', keyword: '' } }
function normalizeFilters(filters: RunIncidentFilters): RunIncidentFilters {
  return { sourceSystem: filters.sourceSystem.trim(), status: filters.status, severity: filters.severity, component: filters.component.trim(), keyword: filters.keyword.trim() }
}
