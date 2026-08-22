import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { buildHourlyIncidentBuckets, todayInBeijing } from '../runMonitorModel'
import type { IncidentHourBucket } from '../runMonitorTypes'
import type { RunObserverConnectionState } from '../runMonitorTypes'
import { useRunMonitorIncidents } from './useRunMonitorIncidents'
import { useRunMonitorKnowledge } from './useRunMonitorKnowledge'
import { useRunMonitorRuns } from './useRunMonitorRuns'
import { useRunMonitorStream } from './useRunMonitorStream'
import { useBusinessFailureAnalysis } from './useBusinessFailureAnalysis'
import { useBusinessFollowUp } from './useBusinessFollowUp'

export function useRunMonitor() {
  const route = useRoute()
  const selectedDate = ref(todayInBeijing())
  const activeView = ref<'runs' | 'analysis' | 'business' | 'incidents' | 'knowledge'>('analysis')
  const connectionState = ref<RunObserverConnectionState>('connecting')
  const runs = useRunMonitorRuns(selectedDate, connectionState)
  const incidents = useRunMonitorIncidents(selectedDate, runs.sourceOptions)
  const knowledge = useRunMonitorKnowledge()
  const analysis = useBusinessFailureAnalysis()
  const business = useBusinessFollowUp()
  const incidentHourlyBuckets = computed<IncidentHourBucket[]>(() => {
    if (runs.dailySummaryAvailable.value && runs.incidentHourlyBuckets.value.length === 24) {
      return runs.incidentHourlyBuckets.value
    }
    return buildHourlyIncidentBuckets(incidents.incidents.value, selectedDate.value)
  })
  const streamSource = computed(() => (
    activeView.value === 'analysis' || activeView.value === 'business'
      ? ''
      : activeView.value === 'incidents'
      ? incidents.appliedFilters.sourceSystem
      : runs.appliedFilters.sourceSystem
  ))

  useRunMonitorStream({
    sourceSystem: streamSource,
    connectionState,
    refresh: refreshSilently,
    refreshSelected: refreshSelectedSilently,
  })

  function refreshSilently(): void {
    void runs.load({ silent: true })
    void incidents.load({ silent: true })
    if (activeView.value === 'analysis') void analysis.load({ silent: true })
    if (activeView.value === 'business') void business.load({ silent: true })
    if (activeView.value === 'knowledge') void knowledge.load({ silent: true })
  }

  function refreshSelectedSilently(): void {
    if (runs.drawerOpen.value && runs.selectedRun.value) void runs.loadDetail(true)
    if (incidents.drawerOpen.value && incidents.selectedIncident.value) void incidents.loadDetail(true)
    if (analysis.drawerOpen.value && analysis.selectedJob.value) void analysis.loadDetail(true)
    if (business.drawerOpen.value && business.selectedRun.value) void business.loadDetail(true)
  }

  function refreshAll(): void {
    void runs.load()
    void incidents.load()
    if (activeView.value === 'analysis') void analysis.load()
    if (activeView.value === 'business') void business.load()
    if (activeView.value === 'knowledge') void knowledge.load()
    refreshSelectedSilently()
  }

  watch(selectedDate, () => {
    runs.page.value = 1
    incidents.page.value = 1
    void runs.load()
    void incidents.load()
  })
  watch(activeView, (view) => {
    if (view === 'knowledge' && knowledge.items.value.length === 0) void knowledge.load()
    if (view === 'analysis' && analysis.items.value.length === 0) void analysis.load()
    if (view === 'business' && business.items.value.length === 0) void business.load()
  })
  watch(runs.drawerOpen, (open) => { if (!open) runs.closeDetail() })
  watch(incidents.drawerOpen, (open) => { if (!open) incidents.closeDetail() })
  watch(knowledge.drawerOpen, (open) => { if (!open) knowledge.closeDetail() })
  watch(analysis.drawerOpen, (open) => { if (!open) analysis.closeDetail() })
  watch(business.drawerOpen, (open) => { if (!open) business.closeDetail() })
  watch(
    () => [String(route.query.view || ''), String(route.query.jobId || '')],
    ([view, jobId]) => {
      if (view === 'analysis') activeView.value = 'analysis'
      if (jobId) void analysis.openById(jobId)
    },
    { immediate: true },
  )

  onMounted(() => {
    void Promise.all([runs.load(), incidents.load(), analysis.load(), business.load()])
  })
  onBeforeUnmount(() => { runs.dispose(); incidents.dispose(); knowledge.dispose(); analysis.dispose(); business.dispose() })

  return {
    selectedDate,
    activeView,
    connectionState,
    incidentHourlyBuckets,
    runs,
    incidents,
    knowledge,
    analysis,
    business,
    refreshAll,
  }
}
