import {
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../shared/api/backendClient'

export type SamplePdfIssueSeverity = 'error' | 'warning'

export interface SamplePdfIssue {
  field: string
  code: string
  severity: SamplePdfIssueSeverity
  message: string
}

export interface SamplePdfSummaryRow {
  rowId: string
  purchaseOrder: string
  changeEquipmentId: string
  noOfCarton: string
  poddDate: string
  invoiceNumber: string
  sourceId: string
  sourceFile: string
  sourcePage: number
  sourceRow: number
  sourceSequence?: number
  issues: SamplePdfIssue[]
  needsReview: boolean
}

export type SamplePdfBatchField = 'poddDate' | 'invoiceNumber'

export interface SamplePdfBatchDraft {
  changeEquipmentId: string
  poddDate: string
  invoiceNumber: string
  rowCount: number
  sourceFiles: string[]
}

export interface SamplePdfBatchFieldIssue {
  changeEquipmentId: string
  field: SamplePdfBatchField
  message: string
}

export interface SamplePdfSourceSummary {
  sourceId: string
  fileName: string
  fileIndex: number
  sha256: string
  pageCount: number
  rowCount: number
  batchCount: number
  changeEquipmentIds: string[]
  cartonTotalChecks?: Array<{
    page: number
    expected: number | null
    extracted: number
    matched: boolean
  }>
}

export interface SamplePdfExtractionResponse {
  ok: boolean
  method: string
  rows: SamplePdfSummaryRow[]
  sources: SamplePdfSourceSummary[]
  summary: {
    fileCount: number
    rowCount: number
    batchCount: number
    needsReviewCount: number
    warningCount: number
  }
}

export interface SamplePdfCartonTotalMismatch {
  sourceId: string
  sourceFile: string
  expected: number
  actual: number
}

export interface SamplePdfBatchRecord {
  batchId: string
  runId?: string
  batchName?: string
  status?: string
  message?: string
  totalCount?: number
  completedCount?: number
  failedCount?: number
  pendingCount?: number
  batchCount?: number
  changeEquipmentIds?: string[]
  sourceFileName?: string
  sourceFile?: {
    downloadPath?: string
    originalFilename?: string
  }
  checkpoint?: Record<string, unknown>
}

export interface SamplePdfConfirmResponse {
  ok: boolean
  fileName: string
  fileBase64: string
  downloadPath: string
  rowCount: number
  batchCount: number
  changeEquipmentIds: string[]
  rows: SamplePdfSummaryRow[]
  batch: SamplePdfBatchRecord
  attempt: {
    attemptId: string
    batchId: string
    runId?: string
    mode?: string
    status?: string
    message?: string
  }
  storedFileCount: number
}

export async function extractSampleAutomationPdfs(
  files: File[],
  onProgress?: (percentage: number) => void,
): Promise<SamplePdfExtractionResponse> {
  const formData = new FormData()
  files.forEach((file) => formData.append('pdf_files', file, file.name))
  return postFormData<SamplePdfExtractionResponse>({
    path: '/api/automation/dispatch-automation/pdf-summary/extract',
    formData,
    onProgress,
    backendTarget: 'local',
  })
}

export async function confirmSampleAutomationPdfSummary(input: {
  files: File[]
  rows: SamplePdfSummaryRow[]
  runId?: string
  batchName?: string
  onProgress?: (percentage: number) => void
}): Promise<SamplePdfConfirmResponse> {
  const formData = new FormData()
  formData.append('run_id', input.runId || '')
  formData.append('batch_name', input.batchName || '')
  formData.append('rows_json', JSON.stringify(input.rows))
  input.files.forEach((file) => formData.append('pdf_files', file, file.name))
  return postFormData<SamplePdfConfirmResponse>({
    path: '/api/automation/dispatch-automation/pdf-summary/confirm',
    formData,
    onProgress: input.onProgress,
    backendTarget: 'local',
  })
}

export async function interruptSampleAutomationPdfBatch(input: {
  batchId: string
  runId?: string
  attemptId?: string
  message?: string
}): Promise<SamplePdfBatchRecord | null> {
  const payload = await requestBackendJson<{ batch?: SamplePdfBatchRecord | null }>({
    method: 'POST',
    path: `/api/automation/dispatch-automation/pdf-summary/batches/${encodeURIComponent(input.batchId)}/interrupt`,
    body: {
      runId: input.runId || '',
      attemptId: input.attemptId || '',
      message: input.message || '样品自动化执行连接已中断。',
    },
    backendTarget: 'local',
  })
  return payload.batch || null
}

export async function downloadSampleAutomationPdfWorkbook(
  downloadPath: string,
  fileName: string,
): Promise<void> {
  const blob = await requestBackendBlob(downloadPath, 'local')
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.rel = 'noopener'
  anchor.download = fileName || 'sample-automation-pdf-summary.xlsx'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2500)
}

export function recalculateSamplePdfRows(
  rows: SamplePdfSummaryRow[],
  startId = 1111,
): SamplePdfSummaryRow[] {
  let nextId = startId
  let currentSourceId: string | null = null
  let currentEquipmentId = ''
  const recalculated = rows.map((rawRow) => {
    const row = cloneRow(rawRow)
    const sourceId = String(row.sourceId || '')
    if (sourceId !== currentSourceId) {
      currentSourceId = sourceId
      currentEquipmentId = ''
    }

    row.purchaseOrder = String(row.purchaseOrder || '').replace(/\s+/g, '')
    row.noOfCarton = String(row.noOfCarton || '').replace(/[\s,]+/g, '')
    row.poddDate = String(row.poddDate || '').trim()
    row.invoiceNumber = String(row.invoiceNumber || '').replace(/\s+/g, ' ').trim()
    if (row.noOfCarton) {
      currentEquipmentId = String(nextId)
      nextId += 1
    }
    row.changeEquipmentId = currentEquipmentId
    row.issues = row.issues.filter((issue) => !isDynamicIssue(issue.code))

    if (!row.purchaseOrder) {
      row.issues.push(issue('purchaseOrder', 'purchase-order-required', 'Purchase Order 不能为空。'))
    } else if (!/^\d{10}$/.test(row.purchaseOrder)) {
      row.issues.push(issue('purchaseOrder', 'purchase-order-format', 'Purchase Order 应为 10 位数字。'))
    }
    if (row.noOfCarton && !/^\d+$/.test(row.noOfCarton)) {
      row.issues.push(issue('noOfCarton', 'carton-format', 'No. of Carton 应为空或非负整数。'))
    }
    if (!row.changeEquipmentId) {
      row.issues.push(issue(
        'noOfCarton',
        'missing-batch-start',
        '该 PDF 的第一批尚未出现非空 No. of Carton，无法确定 Change Equipment ID。',
      ))
    }
    row.needsReview = row.issues.length > 0
    return row
  })

  const duplicateRows = new Map<string, number[]>()
  recalculated.forEach((row, index) => {
    if (!row.purchaseOrder || !row.changeEquipmentId) return
    const key = `${row.purchaseOrder}\u0000${row.changeEquipmentId}`
    duplicateRows.set(key, [...(duplicateRows.get(key) || []), index])
  })
  duplicateRows.forEach((indexes) => {
    if (indexes.length < 2) return
    indexes.forEach((index) => {
      const row = recalculated[index]
      if (!row) return
      row.issues.push({
        field: 'row',
        code: 'duplicate-row',
        severity: 'warning',
        message: '该 Purchase Order / Change Equipment ID 组合重复，请确认是否需要保留。',
      })
      row.needsReview = true
    })
  })
  return recalculated
}

export function collectSamplePdfBatchDrafts(rows: SamplePdfSummaryRow[]): SamplePdfBatchDraft[] {
  const batches = new Map<string, SamplePdfBatchDraft>()
  rows.forEach((row) => {
    const changeEquipmentId = String(row.changeEquipmentId || '').trim()
    if (!changeEquipmentId) return
    let batch = batches.get(changeEquipmentId)
    if (!batch) {
      batch = {
        changeEquipmentId,
        poddDate: '',
        invoiceNumber: '',
        rowCount: 0,
        sourceFiles: [],
      }
      batches.set(changeEquipmentId, batch)
    }
    batch.rowCount += 1
    const poddDate = String(row.poddDate || '').trim()
    const invoiceNumber = String(row.invoiceNumber || '').replace(/\s+/g, ' ').trim()
    if (!batch.poddDate && poddDate) batch.poddDate = poddDate
    if (!batch.invoiceNumber && invoiceNumber) batch.invoiceNumber = invoiceNumber
    if (row.sourceFile && !batch.sourceFiles.includes(row.sourceFile)) batch.sourceFiles.push(row.sourceFile)
  })
  return [...batches.values()]
}

export function updateSamplePdfBatchField(
  rows: SamplePdfSummaryRow[],
  changeEquipmentId: string,
  field: SamplePdfBatchField,
  value: string,
): SamplePdfSummaryRow[] {
  return rows.map((row) => ({
    ...row,
    [field]: row.changeEquipmentId === changeEquipmentId ? value : row[field],
    issues: row.issues.map((item) => ({ ...item })),
  }))
}

export function findSamplePdfBatchFieldIssues(
  rows: SamplePdfSummaryRow[],
): SamplePdfBatchFieldIssue[] {
  const groupedRows = new Map<string, SamplePdfSummaryRow[]>()
  rows.forEach((row) => {
    const changeEquipmentId = String(row.changeEquipmentId || '').trim()
    if (!changeEquipmentId) return
    groupedRows.set(changeEquipmentId, [...(groupedRows.get(changeEquipmentId) || []), row])
  })

  return [...groupedRows.entries()].flatMap(([changeEquipmentId, batchRows]) => {
    const issues: SamplePdfBatchFieldIssue[] = []
    const poddDates = uniqueNonEmpty(batchRows.map((row) => row.poddDate))
    const invoiceNumbers = uniqueNonEmpty(batchRows.map((row) => row.invoiceNumber), true)

    if (!poddDates.length) {
      issues.push({ changeEquipmentId, field: 'poddDate', message: '请选择 PODD DATE。' })
    } else if (poddDates.some((value) => !isValidIsoDate(value))) {
      issues.push({ changeEquipmentId, field: 'poddDate', message: '请输入有效日期。' })
    } else if (poddDates.length > 1) {
      issues.push({ changeEquipmentId, field: 'poddDate', message: '同一批次存在不同日期。' })
    }

    if (!invoiceNumbers.length) {
      issues.push({ changeEquipmentId, field: 'invoiceNumber', message: '请输入 inv number。' })
    } else if (invoiceNumbers.some((value) => value.length > 100)) {
      issues.push({ changeEquipmentId, field: 'invoiceNumber', message: 'inv number 不能超过 100 个字符。' })
    } else if (invoiceNumbers.length > 1) {
      issues.push({ changeEquipmentId, field: 'invoiceNumber', message: '同一批次存在不同 inv number。' })
    }
    return issues
  })
}

export function hasBlockingSamplePdfIssues(rows: SamplePdfSummaryRow[]): boolean {
  return rows.length === 0 || rows.some((row) => row.issues.some((issueItem) => issueItem.severity === 'error'))
}

export function findSamplePdfCartonTotalMismatches(
  rows: SamplePdfSummaryRow[],
  sources: SamplePdfSourceSummary[],
): SamplePdfCartonTotalMismatch[] {
  return sources.flatMap((source) => {
    const expected = source.cartonTotalChecks?.find((check) => check.expected !== null)?.expected
    if (expected === null || expected === undefined) return []

    const actual = rows.reduce((total, row) => {
      if (row.sourceId !== source.sourceId || !/^\d+$/.test(row.noOfCarton)) return total
      return total + Number(row.noOfCarton)
    }, 0)
    if (actual === expected) return []
    return [{
      sourceId: source.sourceId,
      sourceFile: source.fileName,
      expected,
      actual,
    }]
  })
}

function cloneRow(row: SamplePdfSummaryRow): SamplePdfSummaryRow {
  return {
    ...row,
    poddDate: String(row.poddDate || ''),
    invoiceNumber: String(row.invoiceNumber || ''),
    issues: Array.isArray(row.issues) ? row.issues.map((item) => ({ ...item })) : [],
  }
}

function uniqueNonEmpty(values: unknown[], collapseWhitespace = false): string[] {
  return [...new Set(values.map((value) => {
    const normalized = String(value || '').trim()
    return collapseWhitespace ? normalized.replace(/\s+/g, ' ') : normalized
  }).filter(Boolean))]
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function isDynamicIssue(code: string): boolean {
  return [
    'purchase-order-required',
    'purchase-order-format',
    'carton-format',
    'missing-batch-start',
    'duplicate-row',
    'carton-total-mismatch',
  ].includes(code)
}

function issue(field: string, code: string, message: string): SamplePdfIssue {
  return { field, code, severity: 'error', message }
}

export const SAMPLE_PDF_REVIEW_DRAFT_STORAGE_KEY = 'tos-sample-pdf-review-draft-v1'

export interface SamplePdfReviewDraftStorage {
  resetToken: number
  rows: SamplePdfSummaryRow[]
  sources: SamplePdfSourceSummary[]
  activeView: 'batches' | 'rows' | 'preview'
  selectedEquipmentIds: string[]
  bulkPoddDate: string
  bulkInvoiceNumber: string
  updatedAt: number
}

export function loadSamplePdfReviewDraft(): SamplePdfReviewDraftStorage | null {
  try {
    const raw = window.localStorage.getItem(SAMPLE_PDF_REVIEW_DRAFT_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SamplePdfReviewDraftStorage
    if (parsed && Array.isArray(parsed.rows) && parsed.rows.length > 0) {
      return parsed
    }
  } catch {
    // Ignore storage errors
  }
  return null
}

export function saveSamplePdfReviewDraft(draft: Omit<SamplePdfReviewDraftStorage, 'updatedAt'>): void {
  try {
    const payload: SamplePdfReviewDraftStorage = {
      ...draft,
      updatedAt: Date.now(),
    }
    window.localStorage.setItem(SAMPLE_PDF_REVIEW_DRAFT_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Ignore storage errors
  }
}

export function clearSamplePdfReviewDraft(): void {
  try {
    window.localStorage.removeItem(SAMPLE_PDF_REVIEW_DRAFT_STORAGE_KEY)
  } catch {
    // Ignore storage errors
  }
}
