import { computed, onBeforeUnmount, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import { readErrorMessage } from '../../../../shared/api/backendClient'
import {
  fetchSourceInvestigationDetail,
  fetchSourceInvestigations,
  retrySourceInvestigation,
  reviewSourceInvestigation,
} from '../sourceInvestigationApi'
import type {
  SourceInvestigationDetail,
  SourceInvestigationJob,
  SourceInvestigationQuery,
} from '../sourceInvestigationTypes'

export type BusinessAnalysisWorkState = '' | 'queued' | 'leased' | 'pending' | 'failed'

export function useBusinessFailureAnalysis() {
  const loading = ref(false)
  const actionLoading = ref(false)
  const error = ref('')
  const items = ref<SourceInvestigationJob[]>([])
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(20)
  const moduleFilter = ref('')
  const workState = ref<BusinessAnalysisWorkState>('')
  const drawerOpen = ref(false)
  const selectedJobId = ref('')
  const detail = ref<SourceInvestigationDetail | null>(null)
  let timer: ReturnType<typeof setTimeout> | null = null
  let requestSequence = 0

  const selectedJob = computed(() => detail.value?.job
    || items.value.find((item) => item.jobId === selectedJobId.value)
    || null)
  const moduleOptions = computed(() => Array.from(new Set(
    items.value.map((item) => item.module).filter(Boolean),
  )).sort())

  async function load(options: { silent?: boolean } = {}): Promise<void> {
    const requestId = ++requestSequence
    if (!options.silent) loading.value = true
    error.value = ''
    try {
      const list = await fetchSourceInvestigations(listQuery())
      if (requestId !== requestSequence) return
      items.value = list.items
      total.value = list.total
      if (drawerOpen.value && selectedJobId.value) await loadDetail(true)
    } catch (reason) {
      if (requestId === requestSequence) {
        const message = readErrorMessage(reason, '')
        error.value = message ? `技术分析记录读取失败：${message}` : '技术分析记录读取失败。'
      }
    } finally {
      if (requestId === requestSequence) loading.value = false
      schedule()
    }
  }

  function listQuery(): SourceInvestigationQuery {
    const query: SourceInvestigationQuery = {
      page: page.value,
      pageSize: pageSize.value,
      subjectKind: 'run',
      module: moduleFilter.value.trim(),
    }
    if (workState.value === 'pending') {
      query.status = 'completed'
      query.reviewStatus = 'pending'
    } else if (workState.value) {
      query.status = workState.value
    }
    return query
  }

  async function open(job: SourceInvestigationJob): Promise<void> {
    selectedJobId.value = job.jobId
    detail.value = null
    drawerOpen.value = true
    await loadDetail()
  }

  async function openById(jobId: string): Promise<void> {
    if (!jobId || selectedJobId.value === jobId && drawerOpen.value) return
    selectedJobId.value = jobId
    detail.value = null
    drawerOpen.value = true
    await loadDetail()
  }

  async function loadDetail(silent = false): Promise<void> {
    if (!selectedJobId.value) return
    if (!silent) loading.value = true
    try {
      detail.value = await fetchSourceInvestigationDetail(selectedJobId.value)
    } catch {
      ElMessage.error('分析详情读取失败。')
    } finally {
      if (!silent) loading.value = false
    }
  }

  async function review(decision: 'approve_change' | 'dismiss'): Promise<void> {
    if (!selectedJobId.value || selectedJob.value?.reviewStatus !== 'pending') return
    if (decision === 'approve_change') {
      try {
        await ElMessageBox.confirm(
          '批准后，LuenThai Agent 将在你的电脑上进入第二阶段，只能修改本次只读复核明确列出的源码文件并运行白名单验证。不会执行 Git、删除、上传或部署；如需修改其他文件，必须重新复核并再次批准。是否继续？',
          '确认授权本机修改源码',
          {
            type: 'warning',
            confirmButtonText: '批准本机修改与验证',
            cancelButtonText: '暂不批准',
            distinguishCancelAndClose: true,
          },
        )
      } catch {
        return
      }
    }
    actionLoading.value = true
    try {
      await reviewSourceInvestigation(selectedJobId.value, decision)
      ElMessage.success(decision === 'approve_change' ? '已批准，等待 LuenThai Agent 在本机执行修改与验证。' : '已归档，无需修改。')
      await load()
    } catch {
      ElMessage.error('评审操作失败。')
    } finally {
      actionLoading.value = false
    }
  }

  async function retry(): Promise<void> {
    if (!selectedJobId.value || selectedJob.value?.status !== 'failed') return
    actionLoading.value = true
    try {
      await retrySourceInvestigation(selectedJobId.value)
      ElMessage.success('已重新排队。')
      await load()
    } catch {
      ElMessage.error('重新排队失败。')
    } finally {
      actionLoading.value = false
    }
  }

  function search(): void { page.value = 1; void load() }
  function reset(): void { moduleFilter.value = ''; workState.value = ''; page.value = 1; void load() }
  function changePage(value: number): void { page.value = value; void load() }
  function changePageSize(value: number): void { pageSize.value = value; page.value = 1; void load() }
  function closeDetail(): void { selectedJobId.value = ''; detail.value = null }
  function schedule(): void {
    clearTimer()
    const hasActiveJob = items.value.some((item) => item.status === 'queued' || item.status === 'leased')
    if (hasActiveJob) timer = setTimeout(() => { void load({ silent: true }) }, 5_000)
  }
  function clearTimer(): void { if (timer) clearTimeout(timer); timer = null }
  function dispose(): void { clearTimer(); requestSequence += 1 }

  onBeforeUnmount(dispose)

  return {
    loading, actionLoading, error, items, total, page, pageSize,
    moduleFilter, moduleOptions, workState, drawerOpen,
    selectedJob, detail, load, open, openById, loadDetail, review, retry,
    search, reset, changePage, changePageSize, closeDetail, dispose,
  }
}
