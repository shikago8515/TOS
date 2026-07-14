import {
  buildBackendDownloadUrl,
  postFormData,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  PackingListBatchAttempt,
  PackingListBatchRecord,
} from '../web-automation/webAutomationApi'

const API_ROOT = '/api/automation/packing-list-dispatch-automation/batches'

export async function createPackingListDispatchBatch(input: {
  runId?: string
  batchName?: string
  sourceFile: File
}): Promise<PackingListBatchRecord> {
  const formData = new FormData()
  formData.append('run_id', input.runId || '')
  formData.append('batch_name', input.batchName || input.sourceFile.name)
  formData.append('source_file', input.sourceFile)
  const payload = await postFormData<{ batch?: PackingListBatchRecord }>({
    path: API_ROOT,
    formData,
    backendTarget: 'local',
  })
  if (!payload.batch) throw new Error('Dispatch 箱单批次已创建，但后端未返回批次记录。')
  return payload.batch
}

export async function fetchLatestPackingListDispatchBatch(): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    path: `${API_ROOT}/latest`,
    backendTarget: 'local',
  })
  return payload.batch || null
}

export async function fetchPackingListDispatchBatches(limit = 20): Promise<PackingListBatchRecord[]> {
  const payload = await requestBackendJson<{ batches?: PackingListBatchRecord[] }>({
    path: `${API_ROOT}?limit=${encodeURIComponent(String(limit))}`,
    backendTarget: 'local',
  })
  return Array.isArray(payload.batches) ? payload.batches : []
}

export async function fetchPackingListDispatchBatch(batchId: string): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    path: `${API_ROOT}/${encodeURIComponent(batchId)}`,
    backendTarget: 'local',
  })
  return payload.batch || null
}

export async function createPackingListDispatchAttempt(
  batchId: string,
  input: { runId?: string; mode?: string },
): Promise<PackingListBatchAttempt> {
  const payload = await requestBackendJson<{ attempt?: PackingListBatchAttempt }>({
    method: 'POST',
    path: `${API_ROOT}/${encodeURIComponent(batchId)}/attempts`,
    body: { runId: input.runId || '', mode: input.mode || 'continue' },
    backendTarget: 'local',
  })
  if (!payload.attempt) throw new Error('Dispatch 箱单续跑 attempt 创建失败。')
  return payload.attempt
}

export async function interruptPackingListDispatchBatch(
  batchId: string,
  input: { runId?: string; attemptId?: string; message?: string } = {},
): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    method: 'POST',
    path: `${API_ROOT}/${encodeURIComponent(batchId)}/interrupt`,
    body: {
      runId: input.runId || '',
      attemptId: input.attemptId || '',
      message: input.message || '',
    },
    backendTarget: 'local',
  })
  return payload.batch || null
}

export async function downloadPackingListDispatchSourceAsBase64(
  batch: PackingListBatchRecord,
): Promise<{ fileName: string; fileBase64: string }> {
  const downloadPath = batch.sourceFile?.downloadPath
  if (!downloadPath) throw new Error('该 Dispatch 箱单批次没有源 Excel，无法继续。')
  const url = await buildBackendDownloadUrl(downloadPath, 'local')
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Dispatch 箱单源 Excel 下载失败：HTTP ${response.status}`)
  return {
    fileName: batch.sourceFile?.originalFilename || batch.sourceFileName || 'dispatch-packing-list.xlsx',
    fileBase64: await blobToBase64(await response.blob()),
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      resolve(result.includes(',') ? result.split(',').pop() || '' : result)
    }
    reader.onerror = () => reject(reader.error || new Error('读取 Dispatch 箱单源 Excel 失败。'))
    reader.readAsDataURL(blob)
  })
}
