import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import type { RunObserverConnectionState } from '../runMonitorTypes'
import type { MonitorLane } from '../runMonitorWorkbenchModel'
import { useBusinessFailureAnalysis } from './useBusinessFailureAnalysis'
import { useBusinessFollowUp } from './useBusinessFollowUp'
import { useRunMonitorStream } from './useRunMonitorStream'

export function useRunMonitorWorkbench() {
  const route = useRoute()
  const activeLane = ref<MonitorLane>('business')
  const connectionState = ref<RunObserverConnectionState>('connecting')
  const analysis = useBusinessFailureAnalysis()
  const business = useBusinessFollowUp()
  const streamSource = computed(() => '')

  useRunMonitorStream({
    sourceSystem: streamSource,
    connectionState,
    refresh: refreshSilently,
    refreshSelected: refreshSelectedSilently,
  })

  function refreshSilently(): void {
    if (activeLane.value === 'source') void analysis.load({ silent: true })
    else void business.load({ silent: true })
  }

  function refreshSelectedSilently(): void {
    if (activeLane.value === 'source' && analysis.selectedJob.value) void analysis.loadDetail(true)
    if (activeLane.value === 'business' && business.selectedRun.value) void business.loadDetail(true)
  }

  async function refreshAll(): Promise<void> {
    await (activeLane.value === 'source' ? analysis.load() : business.load())
    refreshSelectedSilently()
  }

  function selectLane(lane: MonitorLane): void {
    activeLane.value = lane
    void ensureSelection(lane)
  }

  async function ensureSelection(lane: MonitorLane): Promise<void> {
    if (lane === 'source') {
      if (!analysis.items.value.length && !analysis.loading.value) await analysis.load()
      if (!analysis.selectedJob.value && analysis.items.value[0]) await analysis.open(analysis.items.value[0])
      return
    }
    if (!business.items.value.length && !business.loading.value) await business.load()
    if (!business.selectedRun.value && business.items.value[0]) await business.open(business.items.value[0])
  }

  watch(
    () => [String(route.query.view || ''), String(route.query.jobId || '')],
    ([view, jobId]) => {
      if (view === 'analysis' || jobId) activeLane.value = 'source'
      if (jobId) void analysis.openById(jobId)
    },
    { immediate: true },
  )

  watch(
    () => analysis.items.value.map((item) => item.jobId).join('|'),
    () => { if (activeLane.value === 'source') void ensureSelection('source') },
  )
  watch(
    () => business.items.value.map((item) => item.canonicalRunKey || item.runId).join('|'),
    () => { if (activeLane.value === 'business') void ensureSelection('business') },
  )

  onMounted(async () => {
    await Promise.all([analysis.load(), business.load()])
    await ensureSelection(activeLane.value)
  })
  onBeforeUnmount(() => {
    analysis.dispose()
    business.dispose()
  })

  return {
    activeLane,
    connectionState,
    analysis,
    business,
    refreshAll,
    selectLane,
  }
}
