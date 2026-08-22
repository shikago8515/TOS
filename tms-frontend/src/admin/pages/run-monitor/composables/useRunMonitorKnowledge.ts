import { reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'

import {
  fetchKnowledgeDetail,
  fetchKnowledgeItems,
  invalidateKnowledge,
  promoteKnowledge,
  reviewKnowledge,
  verifyKnowledge,
} from '../../../api/knowledgeApi'
import { useAuthStore } from '../../../../app/stores/authStore'
import type {
  KnowledgeActionInput,
  KnowledgeDetailResponse,
  KnowledgeFilters,
  KnowledgeItem,
} from '../knowledgeTypes'

export function useRunMonitorKnowledge() {
  const { t } = useI18n()
  const authStore = useAuthStore()
  const filterDraft = reactive<KnowledgeFilters>(emptyFilters(authStore.user?.tenantId || ''))
  const appliedFilters = reactive<KnowledgeFilters>(emptyFilters(authStore.user?.tenantId || ''))
  const items = ref<KnowledgeItem[]>([])
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(20)
  const loading = ref(false)
  const error = ref('')
  const drawerOpen = ref(false)
  const selectedItem = ref<KnowledgeItem | null>(null)
  const selectedDetail = ref<KnowledgeDetailResponse | null>(null)
  const detailLoading = ref(false)
  const detailError = ref('')
  const actionLoading = ref(false)

  let loadSequence = 0
  let detailSequence = 0

  async function load(options: { silent?: boolean } = {}): Promise<void> {
    const requestId = ++loadSequence
    if (!options.silent) loading.value = true
    error.value = ''
    try {
      const response = await fetchKnowledgeItems(appliedFilters, page.value, pageSize.value)
      if (requestId !== loadSequence) return
      items.value = response.items
      total.value = response.total
    } catch (caught) {
      if (requestId === loadSequence) error.value = readError(caught, t('runMonitor.knowledgeUnavailable'))
    } finally {
      if (requestId === loadSequence) loading.value = false
    }
  }

  function applyFilters(): void {
    Object.assign(appliedFilters, normalizeFilters(filterDraft))
    page.value = 1
    void load()
  }

  function resetFilters(): void {
    const next = emptyFilters(authStore.user?.tenantId || '')
    Object.assign(filterDraft, next)
    Object.assign(appliedFilters, next)
    page.value = 1
    void load()
  }

  function changePage(nextPage: number): void {
    page.value = nextPage
    void load()
  }

  function changePageSize(nextSize: number): void {
    pageSize.value = nextSize
    page.value = 1
    void load()
  }

  async function openDetail(item: KnowledgeItem): Promise<void> {
    selectedItem.value = item
    selectedDetail.value = null
    detailError.value = ''
    drawerOpen.value = true
    await loadDetail()
  }

  async function loadDetail(silent = false): Promise<void> {
    const item = selectedItem.value
    if (!item) return
    const requestId = ++detailSequence
    if (!silent) detailLoading.value = true
    detailError.value = ''
    try {
      const detail = await fetchKnowledgeDetail(item)
      if (requestId !== detailSequence || selectedItem.value?.itemId !== item.itemId) return
      selectedDetail.value = detail
      selectedItem.value = detail.item
    } catch (caught) {
      if (requestId === detailSequence) {
        detailError.value = readError(caught, t('runMonitor.knowledgeDetailFailed'))
      }
    } finally {
      if (requestId === detailSequence) detailLoading.value = false
    }
  }

  async function executeAction(input: KnowledgeActionInput): Promise<void> {
    const item = selectedDetail.value?.item || selectedItem.value
    if (!item || actionLoading.value) return
    actionLoading.value = true
    detailError.value = ''
    try {
      const updated = await runAction(item, input)
      selectedItem.value = updated
      if (selectedDetail.value?.item.itemId === updated.itemId) {
        selectedDetail.value = { ...selectedDetail.value, item: updated }
      }
      items.value = items.value.map((candidate) => candidate.itemId === updated.itemId ? updated : candidate)
      await loadDetail(true)
      ElMessage.success(t('runMonitor.knowledgeActionSaved'))
      void load({ silent: true })
    } catch (caught) {
      const message = readError(caught, t('runMonitor.knowledgeActionFailed'))
      detailError.value = message
      ElMessage.error(message)
    } finally {
      actionLoading.value = false
    }
  }

  async function runAction(item: KnowledgeItem, input: KnowledgeActionInput): Promise<KnowledgeItem> {
    if (input.kind === 'approve' || input.kind === 'reject') {
      return reviewKnowledge(item, input.kind === 'approve' ? 'approve' : 'reject', input.reason)
    }
    if (input.kind === 'verify-passed' || input.kind === 'verify-failed') {
      return verifyKnowledge(
        item,
        input.kind === 'verify-passed' ? 'passed' : 'failed',
        input.reason,
        input.runReference || '',
      )
    }
    if (input.kind === 'promote') return promoteKnowledge(item, input.reason)
    return invalidateKnowledge(
      item,
      input.kind === 'supersede' ? 'superseded' : 'stale',
      input.reason,
      input.supersededByItemId || '',
    )
  }

  function closeDetail(): void {
    detailSequence += 1
    detailError.value = ''
  }

  function dispose(): void {
    loadSequence += 1
    detailSequence += 1
  }

  return {
    filterDraft,
    appliedFilters,
    items,
    total,
    page,
    pageSize,
    loading,
    error,
    drawerOpen,
    selectedItem,
    selectedDetail,
    detailLoading,
    detailError,
    actionLoading,
    load,
    applyFilters,
    resetFilters,
    changePage,
    changePageSize,
    openDetail,
    loadDetail,
    executeAction,
    closeDetail,
    dispose,
  }
}

function emptyFilters(tenantId: string): KnowledgeFilters {
  return {
    sourceSystem: '',
    environment: '',
    scopeKind: 'tenant',
    scopeId: tenantId,
    status: '',
    component: '',
    incidentKind: '',
    sourceVersion: '',
  }
}

function normalizeFilters(filters: KnowledgeFilters): KnowledgeFilters {
  return {
    sourceSystem: filters.sourceSystem.trim(),
    environment: filters.environment.trim(),
    scopeKind: filters.scopeKind,
    scopeId: filters.scopeId.trim(),
    status: filters.status,
    component: filters.component.trim(),
    incidentKind: filters.incidentKind.trim(),
    sourceVersion: filters.sourceVersion.trim(),
  }
}

function readError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback
}
