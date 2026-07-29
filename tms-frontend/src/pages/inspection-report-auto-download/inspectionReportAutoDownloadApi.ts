import {
  getBackendBaseUrl,
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  PackingListBatchAttempt,
  PackingListBatchRecord,
} from '../web-automation/webAutomationApi'

const API_ROOT = '/api/automation/inspection-report-auto-download/batches'

export async function createInspectionReportAutoDownloadBatch(input: {
  runId?: string
  batchName?: string
  sourceFile?: File | null
  manualPoNumbers?: string[]
  sourceMode?: 'manual-po' | 'excel' | 'manual-and-excel' | 'report-date'
  reportDateFrom?: string
  reportDateTo?: string
  backendBaseUrl?: string
}): Promise<PackingListBatchRecord> {
  const formData = new FormData()
  formData.append('run_id', input.runId || '')
  formData.append('batch_name', input.batchName || input.sourceFile?.name || '手动 PO 清单')
  formData.append('po_numbers', JSON.stringify(input.manualPoNumbers || []))
  formData.append('source_mode', input.sourceMode || '')
  formData.append('report_date_from', input.reportDateFrom || '')
  formData.append('report_date_to', input.reportDateTo || '')
  if (input.sourceFile) {
    formData.append('source_file', input.sourceFile)
  }

  const payload = await postFormData<{ batch?: PackingListBatchRecord }>({
    path: API_ROOT,
    formData,
    baseUrl: input.backendBaseUrl,
  })
  if (!payload.batch) {
    throw new Error('验货报告下载批次已创建，但后端未返回批次记录。')
  }
  return payload.batch
}

export async function fetchLatestInspectionReportAutoDownloadBatch(
  options: { backendBaseUrl?: string } = {},
): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    path: `${API_ROOT}/latest`,
    baseUrl: options.backendBaseUrl,
  })
  return payload.batch || null
}

export async function fetchInspectionReportAutoDownloadBatches(
  limit = 20,
  options: { backendBaseUrl?: string } = {},
): Promise<PackingListBatchRecord[]> {
  const targetCount = Math.max(1, Math.min(1000, Math.floor(Number(limit) || 20)))
  const pageSize = Math.min(100, targetCount)
  const batches: PackingListBatchRecord[] = []
  while (batches.length < targetCount) {
    const payload = await requestBackendJson<{ batches?: PackingListBatchRecord[] }>({
      path: `${API_ROOT}?limit=${encodeURIComponent(String(pageSize))}&offset=${encodeURIComponent(String(batches.length))}`,
      baseUrl: options.backendBaseUrl,
    })
    const page = Array.isArray(payload.batches) ? payload.batches : []
    batches.push(...page)
    if (page.length < pageSize) break
  }
  return batches.slice(0, targetCount)
}

export async function fetchInspectionReportAutoDownloadBatch(
  batchId: string,
  options: { backendBaseUrl?: string } = {},
): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    path: `${API_ROOT}/${encodeURIComponent(batchId)}`,
    baseUrl: options.backendBaseUrl,
  })
  return payload.batch || null
}

export async function createInspectionReportAutoDownloadAttempt(
  batchId: string,
  input: { runId?: string; mode?: string; backendBaseUrl?: string },
): Promise<PackingListBatchAttempt> {
  const payload = await requestBackendJson<{ attempt?: PackingListBatchAttempt }>({
    method: 'POST',
    path: `${API_ROOT}/${encodeURIComponent(batchId)}/attempts`,
    body: {
      runId: input.runId || '',
      mode: input.mode || 'continue',
    },
    baseUrl: input.backendBaseUrl,
  })
  if (!payload.attempt) {
    throw new Error('验货报告下载续跑 attempt 创建失败。')
  }
  return payload.attempt
}

export async function interruptInspectionReportAutoDownloadBatch(
  batchId: string,
  input: { runId?: string; attemptId?: string; message?: string; backendBaseUrl?: string } = {},
): Promise<PackingListBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: PackingListBatchRecord | null }>({
    method: 'POST',
    path: `${API_ROOT}/${encodeURIComponent(batchId)}/interrupt`,
    body: {
      runId: input.runId || '',
      attemptId: input.attemptId || '',
      message: input.message || '',
    },
    baseUrl: input.backendBaseUrl,
  })
  return payload.batch || null
}

export async function downloadInspectionReportBatchSourceAsBase64(
  batch: PackingListBatchRecord,
  options: { backendBaseUrl?: string } = {},
): Promise<{
  fileName: string
  fileBase64: string
  manualPoNumbers: string[]
  sourceMode: string
  reportDateFrom: string
  reportDateTo: string
}> {
  const sourceRecord = (batch.sourceFile || {}) as Record<string, unknown>
  const manualPoNumbers = Array.isArray(sourceRecord.manualPoNumbers)
    ? sourceRecord.manualPoNumbers.map((value) => String(value || '').trim()).filter(Boolean)
    : []
  const sourceMode = String(
    batch.sourceMode
      || sourceRecord.sourceMode
      || sourceRecord.sourceType
      || '',
  ).trim()
  const reportDateFrom = String(batch.reportDateFrom || sourceRecord.reportDateFrom || '').trim()
  const reportDateTo = String(batch.reportDateTo || sourceRecord.reportDateTo || '').trim()
  if (['manual-po', 'manual-po-list'].includes(sourceMode) && manualPoNumbers.length) {
    return {
      fileName: String(sourceRecord.originalFilename || batch.sourceFileName || 'manual-po-list.json'),
      fileBase64: '',
      manualPoNumbers,
      sourceMode: 'manual-po',
      reportDateFrom,
      reportDateTo,
    }
  }
  if (sourceMode === 'report-date' && reportDateFrom) {
    return {
      fileName: String(sourceRecord.originalFilename || batch.sourceFileName || 'report-date-query.json'),
      fileBase64: '',
      manualPoNumbers: [],
      sourceMode,
      reportDateFrom,
      reportDateTo,
    }
  }
  const downloadPath = batch.sourceFile?.downloadPath
  if (!downloadPath) {
    throw new Error('该验货报告下载批次没有源 Excel 文件，无法继续。')
  }
  const blob = await requestBackendBlob(downloadPath, 'default', options.backendBaseUrl)
  return {
    fileName: batch.sourceFile?.originalFilename || batch.sourceFileName || 'inspection-report.xlsx',
    fileBase64: await blobToBase64(blob),
    manualPoNumbers,
    sourceMode: sourceMode || (manualPoNumbers.length ? 'manual-and-excel' : 'excel'),
    reportDateFrom,
    reportDateTo,
  }
}

export async function getInspectionReportAutoDownloadStorageBackendBaseUrl(): Promise<string> {
  const baseUrl = await getBackendBaseUrl('default', API_ROOT)
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '')
  if (/^https?:\/\//i.test(normalizedBaseUrl)) {
    return normalizedBaseUrl
  }

  const pageHref = typeof window !== 'undefined' ? String(window.location?.href || '') : ''
  if (!pageHref) {
    return normalizedBaseUrl
  }

  try {
    return new URL(normalizedBaseUrl, pageHref).toString().replace(/\/+$/, '')
  } catch {
    return normalizedBaseUrl
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      resolve(result.includes(',') ? result.split(',').pop() || '' : result)
    }
    reader.onerror = () => reject(reader.error || new Error('读取验货报告下载源 Excel 失败。'))
    reader.readAsDataURL(blob)
  })
}
