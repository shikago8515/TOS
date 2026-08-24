import { ref } from 'vue'
import {
  createAutomationCheckpointAttempt,
  createAutomationCheckpointBatch,
  downloadAutomationCheckpointBatchSourceAsBase64,
  fetchAutomationCheckpointBatch,
  fetchAutomationCheckpointBatches,
  fetchLatestAutomationCheckpointBatch,
  getAutomationCheckpointStorageBackendBaseUrl,
  interruptAutomationCheckpointBatch,
  type PackingListBatchAttempt,
  type PackingListBatchRecord,
} from './webAutomationApi'

export type AutomationCheckpointResumeMode = 'new' | 'continue' | 'retry-failed' | 'restart'

export interface AutomationCheckpointExecutionContext {
  attempt: PackingListBatchAttempt
  backendBaseUrl: string
  batch: PackingListBatchRecord
  fileBase64: string
  fileName: string
}

export function useAutomationCheckpointBatch(automationId: string) {
  const latestBatch = ref<PackingListBatchRecord | null>(null)
  const batchHistory = ref<PackingListBatchRecord[]>([])
  const batchRefreshing = ref(false)
  const batchHistoryLoading = ref(false)
  const activeAttemptId = ref('')

  async function resolveStorageBackendBaseUrl(): Promise<string> {
    return getAutomationCheckpointStorageBackendBaseUrl(automationId)
  }

  async function refreshLatestBatch(preferredBackendBaseUrl = ''): Promise<void> {
    if (batchRefreshing.value) return
    batchRefreshing.value = true
    try {
      const backendBaseUrl = preferredBackendBaseUrl || await resolveStorageBackendBaseUrl()
      const [resumableBatch] = await Promise.all([
        fetchLatestAutomationCheckpointBatch(automationId, { backendBaseUrl }),
        refreshBatchHistory(backendBaseUrl),
      ])
      latestBatch.value = resumableBatch || batchHistory.value[0] || null
    } finally {
      batchRefreshing.value = false
    }
  }

  async function refreshBatchHistory(preferredBackendBaseUrl = ''): Promise<void> {
    if (batchHistoryLoading.value) return
    batchHistoryLoading.value = true
    try {
      const backendBaseUrl = preferredBackendBaseUrl || await resolveStorageBackendBaseUrl()
      batchHistory.value = await fetchAutomationCheckpointBatches(automationId, 30, { backendBaseUrl })
    } finally {
      batchHistoryLoading.value = false
    }
  }

  async function refreshCurrentBatch(preferredBackendBaseUrl = ''): Promise<void> {
    const batchId = latestBatch.value?.batchId
    if (!batchId) {
      await refreshLatestBatch(preferredBackendBaseUrl)
      return
    }
    const backendBaseUrl = preferredBackendBaseUrl || await resolveStorageBackendBaseUrl()
    const batch = await fetchAutomationCheckpointBatch(automationId, batchId, { backendBaseUrl })
    if (!batch) return
    latestBatch.value = batch
    batchHistory.value = batchHistory.value.some((item) => item.batchId === batch.batchId)
      ? batchHistory.value.map((item) => item.batchId === batch.batchId ? batch : item)
      : [batch, ...batchHistory.value]
  }

  function selectHistoryBatch(batch: PackingListBatchRecord): void {
    latestBatch.value = batch
  }

  async function prepareExecution(input: {
    backendBaseUrl: string
    batchToResume: PackingListBatchRecord | null
    file: File | null
    mode: AutomationCheckpointResumeMode
    runId: string
  }): Promise<AutomationCheckpointExecutionContext> {
    const isResumeRun = input.mode === 'continue' || input.mode === 'retry-failed'
    let batch = isResumeRun ? input.batchToResume : null
    let fileName = input.file?.name || batch?.sourceFileName || 'shipping.xlsx'
    let fileBase64 = ''

    if (isResumeRun) {
      if (!batch) throw new Error('没有可重试的上一批 Shipping 失败项。')
      const source = await downloadAutomationCheckpointBatchSourceAsBase64(batch, {
        backendBaseUrl: input.backendBaseUrl,
      })
      fileName = source.fileName
      fileBase64 = source.fileBase64
    } else {
      if (!input.file) throw new Error('请先选择 Shipping Excel。')
      batch = await createAutomationCheckpointBatch(automationId, {
        runId: input.runId,
        batchName: input.file.name,
        sourceFile: input.file,
        backendBaseUrl: input.backendBaseUrl,
      })
      fileName = input.file.name
      fileBase64 = await fileToBase64(input.file)
    }

    if (!batch) throw new Error('Shipping 断点批次创建失败。')
    const attempt = await createAutomationCheckpointAttempt(automationId, batch.batchId, {
      runId: input.runId,
      mode: input.mode,
      backendBaseUrl: input.backendBaseUrl,
    })
    latestBatch.value = batch
    activeAttemptId.value = attempt.attemptId
    return {
      attempt,
      backendBaseUrl: input.backendBaseUrl,
      batch,
      fileBase64,
      fileName,
    }
  }

  async function markInterrupted(message: string, preferredBackendBaseUrl = ''): Promise<void> {
    const currentBatch = latestBatch.value
    if (!currentBatch?.batchId) return
    const backendBaseUrl = preferredBackendBaseUrl || await resolveStorageBackendBaseUrl()
    const batch = await fetchAutomationCheckpointBatch(automationId, currentBatch.batchId, {
      backendBaseUrl,
    }) || currentBatch
    latestBatch.value = batch
    if (!batch?.batchId) return
    const status = String(batch.status || '').toLowerCase()
    if (['success', 'failed', 'partial', 'interrupted'].includes(status)) return
    const checkpoint = batch.checkpoint || {}
    const updatedBatch = await interruptAutomationCheckpointBatch(automationId, batch.batchId, {
      runId: batch.runId || String(checkpoint.runId || ''),
      attemptId: activeAttemptId.value || String(checkpoint.attemptId || ''),
      message,
      backendBaseUrl,
    })
    if (updatedBatch) latestBatch.value = updatedBatch
  }

  function clearActiveAttempt(): void {
    activeAttemptId.value = ''
  }

  return {
    activeAttemptId,
    batchHistory,
    batchHistoryLoading,
    batchRefreshing,
    clearActiveAttempt,
    latestBatch,
    markInterrupted,
    prepareExecution,
    refreshBatchHistory,
    refreshCurrentBatch,
    refreshLatestBatch,
    resolveStorageBackendBaseUrl,
    selectHistoryBatch,
  }
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return window.btoa(binary)
}
