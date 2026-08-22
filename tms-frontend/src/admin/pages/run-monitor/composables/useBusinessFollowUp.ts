import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'

import {
  fetchRunObserverDetail,
  fetchRunObserverRuns,
  updateRunBusinessFollowUp,
} from '../../../api/runObserverApi'
import type {
  RunBusinessStatus,
  RunObserverDetailResponse,
  RunObserverRun,
} from '../runMonitorTypes'

export type BusinessFollowUpFilter = '' | 'pending' | 'acknowledged' | 'resolved'

export function useBusinessFollowUp() {
  const items = ref<RunObserverRun[]>([])
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(20)
  const loading = ref(false)
  const error = ref('')
  const moduleFilter = ref('')
  const statusFilter = ref<BusinessFollowUpFilter>('')
  const appliedModule = ref('')
  const appliedStatus = ref<BusinessFollowUpFilter>('')
  const counts = ref({ pending: 0, acknowledged: 0, resolved: 0 })
  const drawerOpen = ref(false)
  const selectedRun = ref<RunObserverRun | null>(null)
  const selectedDetail = ref<RunObserverDetailResponse | null>(null)
  const detailLoading = ref(false)
  const actionLoading = ref(false)
  const detailError = ref('')

  const moduleOptions = computed(() => Array.from(new Set(
    items.value.map((run) => run.moduleId).filter(Boolean),
  )).sort((left, right) => left.localeCompare(right)))
  const affectedCount = computed(() => items.value.reduce(
    (sum, run) => sum + Math.max(0, run.missingCount || 0),
    0,
  ))

  let loadSequence = 0
  let detailSequence = 0

  async function load(options: { silent?: boolean } = {}): Promise<void> {
    const requestId = ++loadSequence
    if (!options.silent) loading.value = true
    error.value = ''
    try {
      const baseQuery = { outcomeCategory: 'business_incomplete' as const }
      const [list, pending, acknowledged, resolved] = await Promise.all([
        fetchRunObserverRuns({
          ...baseQuery,
          page: page.value,
          pageSize: pageSize.value,
          moduleId: appliedModule.value,
          businessStatus: appliedStatus.value,
        }),
        fetchRunObserverRuns({ ...baseQuery, page: 1, pageSize: 1, businessStatus: 'pending' }),
        fetchRunObserverRuns({ ...baseQuery, page: 1, pageSize: 1, businessStatus: 'acknowledged' }),
        fetchRunObserverRuns({ ...baseQuery, page: 1, pageSize: 1, businessStatus: 'resolved' }),
      ])
      if (requestId !== loadSequence) return
      items.value = list.items
      total.value = list.total
      counts.value = {
        pending: pending.total,
        acknowledged: acknowledged.total,
        resolved: resolved.total,
      }
    } catch (reason) {
      if (requestId !== loadSequence) return
      if (!options.silent) {
        items.value = []
        total.value = 0
      }
      error.value = reason instanceof Error && reason.message
        ? `业务问题读取失败：${reason.message}`
        : '业务问题读取失败'
    } finally {
      if (requestId === loadSequence) loading.value = false
    }
  }

  function search(): void {
    appliedModule.value = moduleFilter.value.trim()
    appliedStatus.value = statusFilter.value
    page.value = 1
    void load()
  }

  function reset(): void {
    moduleFilter.value = ''
    statusFilter.value = ''
    appliedModule.value = ''
    appliedStatus.value = ''
    page.value = 1
    void load()
  }

  function changePage(nextPage: number): void { page.value = nextPage; void load() }
  function changePageSize(nextSize: number): void { pageSize.value = nextSize; page.value = 1; void load() }

  async function open(run: RunObserverRun): Promise<void> {
    selectedRun.value = run
    selectedDetail.value = null
    detailError.value = ''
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
      if (requestId === detailSequence) {
        selectedDetail.value = detail
        selectedRun.value = detail.run
      }
    } catch (reason) {
      if (requestId === detailSequence) {
        detailError.value = reason instanceof Error && reason.message
          ? `详情读取失败：${reason.message}`
          : '详情读取失败'
      }
    } finally {
      if (requestId === detailSequence) detailLoading.value = false
    }
  }

  async function updateStatus(
    status: Exclude<RunBusinessStatus, 'not_applicable'>,
    note: string,
  ): Promise<void> {
    const run = selectedRun.value
    if (!run || actionLoading.value) return
    actionLoading.value = true
    try {
      selectedRun.value = await updateRunBusinessFollowUp(run, status, note.trim())
      ElMessage.success(status === 'acknowledged' ? '已标记为已了解' : status === 'resolved' ? '已标记为已处理' : '已重新打开')
      await Promise.all([loadDetail(true), load({ silent: true })])
    } catch (reason) {
      ElMessage.error(reason instanceof Error && reason.message ? reason.message : '状态更新失败')
    } finally {
      actionLoading.value = false
    }
  }

  function closeDetail(): void { detailSequence += 1; detailError.value = '' }
  function dispose(): void { loadSequence += 1; detailSequence += 1 }

  return {
    items, total, page, pageSize, loading, error, moduleFilter, statusFilter,
    counts, moduleOptions, affectedCount, drawerOpen, selectedRun, selectedDetail,
    detailLoading, detailError, actionLoading, load, search, reset, changePage,
    changePageSize, open, loadDetail, updateStatus, closeDetail, dispose,
  }
}
