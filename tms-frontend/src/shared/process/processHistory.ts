import {
  buildBackendDownloadUrl,
  downloadUrlAsFile,
  requestBackendJson,
  type BackendTarget,
} from '../api/backendClient'

export type ProcessHistoryStatus = 'success' | 'error'
export type ProcessHistoryArchiveStatus =
  | 'disabled'
  | 'queued'
  | 'processing'
  | 'retry_wait'
  | 'waiting_config'
  | 'completed'
  | 'partial_failed'
  | 'failed'

export interface ProcessSummaryItem {
  label: string
  value: string
  note?: string
}

export interface ProcessHistoryResultFile {
  id: number
  filename: string
  contentType?: string
  fileSize?: number
  sha256?: string
  downloadPath: string
}

export interface ProcessHistoryRecord {
  id: string
  personId?: string
  moduleId: string
  moduleName: string
  status: ProcessHistoryStatus
  durationMs: number
  message: string
  inputFiles: string[]
  outputFile?: string
  resultFile?: ProcessHistoryResultFile
  resultDownloadPath?: string
  resultDownloadBackendTarget?: BackendTarget
  archiveJobId?: string
  archiveStatus?: ProcessHistoryArchiveStatus
  archiveMessage?: string
  historyWarnings?: string[]
  summary: ProcessSummaryItem[]
  createdAt: string
}

export type BackendProcessHistoryMetadata = object

export type AppendProcessHistoryRecord = Omit<ProcessHistoryRecord, 'createdAt' | 'id'> & {
  id?: string
}

const storagePrefix = 'tos.process-history.'
const processHistoryPath = '/api/process-history/records'
export const processHistoryCacheWarningEventName = 'tos:process-history-cache-warning'

export interface ProcessHistoryListParams {
  moduleIds?: string[]
  status?: ProcessHistoryStatus
  personId?: string
  createdFrom?: string
  createdTo?: string
  downloadableOnly?: boolean
  page?: number
  pageSize?: number
  backendTarget?: BackendTarget
}

export interface ProcessHistoryPagination {
  page: number
  pageSize: number
  total: number
}

export interface ProcessHistoryPageResult {
  records: ProcessHistoryRecord[]
  pagination: ProcessHistoryPagination
}

export interface CurrentProcessResultDownloadOptions {
  outputFile?: unknown
  resultDownloadPath?: string
  resultDownloadBackendTarget?: BackendTarget
  resultFile?: ProcessHistoryResultFile
  legacyDownloadPath: (filename: string) => string
  fallbackFilename?: string
}

interface ProcessHistoryListResponse {
  records?: unknown[]
  pagination?: Partial<ProcessHistoryPagination>
}

interface ProcessHistorySaveResponse {
  record?: unknown
}

export function readProcessHistoryMetadata(
  payload: BackendProcessHistoryMetadata,
): Partial<Pick<ProcessHistoryRecord, 'id' | 'resultDownloadPath' | 'resultDownloadBackendTarget' | 'resultFile' | 'archiveJobId' | 'archiveStatus' | 'archiveMessage' | 'historyWarnings'>> {
  const metadata: Partial<Pick<ProcessHistoryRecord, 'id' | 'resultDownloadPath' | 'resultDownloadBackendTarget' | 'resultFile' | 'archiveJobId' | 'archiveStatus' | 'archiveMessage' | 'historyWarnings'>> = {}
  const source = isObjectRecord(payload) ? payload : {}
  const historyId = typeof source.history_id === 'string' ? source.history_id.trim() : ''
  const resultDownloadPath = typeof source.result_download_path === 'string'
    ? source.result_download_path.trim()
    : ''
  const resultDownloadBackendTarget = readBackendTarget(source.result_download_backend_target)
  const archiveJobId = readString(source.archive_job_id)
  const archiveStatus = readArchiveStatus(source.archive_status)
  const archiveMessage = readString(source.archive_message)
  const historyWarnings = Array.isArray(source.history_warnings)
    ? source.history_warnings
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : []
  const resultFile = source.result_file

  if (historyId) {
    metadata.id = historyId
  }
  if (resultDownloadPath) {
    metadata.resultDownloadPath = resultDownloadPath
  }
  if (resultDownloadBackendTarget) {
    metadata.resultDownloadBackendTarget = resultDownloadBackendTarget
  }
  if (archiveJobId) {
    metadata.archiveJobId = archiveJobId
  }
  if (archiveStatus) {
    metadata.archiveStatus = archiveStatus
  }
  if (archiveMessage) {
    metadata.archiveMessage = archiveMessage
  }
  if (historyWarnings.length > 0) {
    metadata.historyWarnings = historyWarnings
  }
  if (isObjectRecord(resultFile)) {
    const fileId = Number(resultFile.id || 0)
    const filename = String(resultFile.filename || '').trim()
    const downloadPath = String(resultFile.downloadPath || resultDownloadPath).trim()
    if (fileId > 0 && filename && downloadPath) {
      metadata.resultFile = {
        id: fileId,
        filename,
        contentType: readOptionalString(resultFile.contentType),
        fileSize: readOptionalNumber(resultFile.fileSize),
        sha256: readOptionalString(resultFile.sha256),
        downloadPath,
      }
    }
  }

  return metadata
}

export function readProcessOutputFilename(payload: BackendProcessHistoryMetadata): string {
  const source = isObjectRecord(payload) ? payload : {}
  return readProcessResultFilename(source.output_file)
    || readProcessResultFilename(source.result_file)
}

function readProcessResultFilename(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  return isObjectRecord(value) ? readString(value.filename) : ''
}

function readBackendTarget(value: unknown): BackendTarget | undefined {
  if (value === 'default' || value === 'local' || value === 'remote') {
    return value
  }
  return undefined
}

function readArchiveStatus(value: unknown): ProcessHistoryArchiveStatus | undefined {
  if (
    value === 'disabled'
    || value === 'queued'
    || value === 'processing'
    || value === 'retry_wait'
    || value === 'waiting_config'
    || value === 'completed'
    || value === 'partial_failed'
    || value === 'failed'
  ) {
    return value
  }
  return undefined
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readOptionalNonEmptyString(value: unknown): string | undefined {
  const text = readString(value)
  return text || undefined
}

function readNonNegativeNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0
  }
  return Math.max(0, value)
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .map((item) => readString(item))
    .filter(Boolean)
}

function readStatus(value: unknown): ProcessHistoryStatus {
  return value === 'error' ? 'error' : 'success'
}

function readOutputFile(value: unknown): string | undefined {
  const directOutputFile = readOptionalNonEmptyString(value)
  if (directOutputFile) {
    return directOutputFile
  }
  if (!isObjectRecord(value)) {
    return undefined
  }
  return readOptionalNonEmptyString(value.filename)
}

function readSummaryItems(value: unknown): ProcessSummaryItem[] {
  if (!Array.isArray(value)) {
    return []
  }

  return value.flatMap((item): ProcessSummaryItem[] => {
    if (!isObjectRecord(item)) {
      return []
    }
    const label = readString(item.label)
    const summaryValue = readString(item.value)
    if (!label || !summaryValue) {
      return []
    }
    const note = readOptionalNonEmptyString(item.note)
    return [{
      label,
      value: summaryValue,
      ...(note ? { note } : {}),
    }]
  })
}

function readResultFile(
  value: unknown,
  fallbackDownloadPath = '',
): ProcessHistoryResultFile | undefined {
  if (!isObjectRecord(value)) {
    return undefined
  }

  const fileId = readNonNegativeNumber(value.id)
  const filename = readString(value.filename)
  const downloadPath = readString(value.downloadPath) || fallbackDownloadPath
  if (fileId <= 0 || !filename || !downloadPath) {
    return undefined
  }

  const resultFile: ProcessHistoryResultFile = {
    id: fileId,
    filename,
    downloadPath,
  }
  const contentType = readOptionalNonEmptyString(value.contentType)
  const fileSize = readOptionalNumber(value.fileSize)
  const sha256 = readOptionalNonEmptyString(value.sha256)
  if (contentType) {
    resultFile.contentType = contentType
  }
  if (typeof fileSize === 'number' && Number.isFinite(fileSize) && fileSize >= 0) {
    resultFile.fileSize = fileSize
  }
  if (sha256) {
    resultFile.sha256 = sha256
  }
  return resultFile
}

function normalizeProcessHistoryRecord(value: unknown): ProcessHistoryRecord | null {
  if (!isObjectRecord(value)) {
    return null
  }

  const id = readString(value.id)
  const moduleId = readString(value.moduleId)
  if (!id || !moduleId) {
    return null
  }

  const resultDownloadPath = readString(value.resultDownloadPath)
  const resultFile = readResultFile(value.resultFile, resultDownloadPath)
  const resultDownloadBackendTarget = readBackendTarget(value.resultDownloadBackendTarget)
  const archiveJobId = readOptionalNonEmptyString(value.archiveJobId)
  const archiveStatus = readArchiveStatus(value.archiveStatus)
  const archiveMessage = readOptionalNonEmptyString(value.archiveMessage)
  const personId = readOptionalNonEmptyString(value.personId)
  const outputFile = readOutputFile(value.outputFile)
  const historyWarnings = readStringList(value.historyWarnings)
  const normalizedRecord: ProcessHistoryRecord = {
    id,
    ...(personId ? { personId } : {}),
    moduleId,
    moduleName: readString(value.moduleName) || moduleId,
    status: readStatus(value.status),
    durationMs: readNonNegativeNumber(value.durationMs),
    message: readString(value.message),
    inputFiles: readStringList(value.inputFiles),
    ...(outputFile ? { outputFile } : {}),
    ...(resultFile ? { resultFile } : {}),
    ...(resultDownloadPath || resultFile?.downloadPath
      ? { resultDownloadPath: resultDownloadPath || resultFile?.downloadPath }
      : {}),
    ...(resultDownloadBackendTarget ? { resultDownloadBackendTarget } : {}),
    ...(archiveJobId ? { archiveJobId } : {}),
    ...(archiveStatus ? { archiveStatus } : {}),
    ...(archiveMessage ? { archiveMessage } : {}),
    ...(historyWarnings.length > 0 ? { historyWarnings } : {}),
    summary: readSummaryItems(value.summary),
    createdAt: readString(value.createdAt),
  }

  return normalizedRecord
}

function normalizeProcessHistoryRecords(value: unknown): ProcessHistoryRecord[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .map((item) => normalizeProcessHistoryRecord(item))
    .filter((item): item is ProcessHistoryRecord => Boolean(item))
}

export function loadModuleHistory(moduleId: string): ProcessHistoryRecord[] {
  const raw = readLocalStorageItem(storagePrefix + moduleId)

  if (!raw) {
    return []
  }

  try {
    const parsed = JSON.parse(raw)
    return normalizeProcessHistoryRecords(parsed)
  } catch (error) {
    emitProcessHistoryCacheWarning('parse', error)
    return []
  }
}

export function appendModuleHistory(
  record: AppendProcessHistoryRecord,
): ProcessHistoryRecord[] {
  const nextRecord: ProcessHistoryRecord = {
    ...record,
    id: record.id || createProcessHistoryRecordId(record.moduleId),
    createdAt: new Date().toISOString(),
  }
  const normalizedRecord = normalizeProcessHistoryRecord(nextRecord)

  if (!normalizedRecord) {
    return loadModuleHistory(record.moduleId)
  }

  const records = [normalizedRecord, ...loadModuleHistory(normalizedRecord.moduleId)].slice(0, 20)
  writeLocalStorageItem(storagePrefix + normalizedRecord.moduleId, records)
  void persistProcessHistoryRecord(normalizedRecord).catch(() => {
    // Local history is still useful when the backend or remote MySQL is temporarily unavailable.
  })

  return records
}

export function updateModuleHistoryRecord(
  moduleId: string,
  recordId: string,
  updates: Partial<Omit<ProcessHistoryRecord, 'id' | 'moduleId' | 'createdAt'>>,
): ProcessHistoryRecord[] {
  const records = loadModuleHistory(moduleId)
  const recordIndex = records.findIndex((record) => record.id === recordId)
  if (recordIndex < 0) {
    return records
  }
  const updatedRecord = normalizeProcessHistoryRecord({
    ...records[recordIndex],
    ...updates,
    id: records[recordIndex].id,
    moduleId: records[recordIndex].moduleId,
    createdAt: records[recordIndex].createdAt,
  })
  if (!updatedRecord) {
    return records
  }
  const nextRecords = [...records]
  nextRecords[recordIndex] = updatedRecord
  writeLocalStorageItem(storagePrefix + moduleId, nextRecords)
  void persistProcessHistoryRecord(updatedRecord).catch(() => {
    // 本机缓存更新不依赖远端历史服务，归档恢复后会由服务器记录覆盖。
  })
  return nextRecords
}

export function clearModuleHistory(moduleId: string): void {
  removeLocalStorageItem(storagePrefix + moduleId)
}

export async function fetchPersistedProcessHistoryRecords(
  params: ProcessHistoryListParams = {},
): Promise<ProcessHistoryRecord[]> {
  return (await fetchPersistedProcessHistoryRecordPage(params)).records
}

export async function fetchPersistedProcessHistoryRecord(
  recordId: string,
  backendTarget?: BackendTarget,
): Promise<ProcessHistoryRecord | null> {
  const normalizedRecordId = recordId.trim()
  if (!normalizedRecordId || normalizedRecordId.length > 128) {
    return null
  }
  const payload = await requestBackendJson<ProcessHistorySaveResponse>({
    path: `${processHistoryPath}/${encodeURIComponent(normalizedRecordId)}`,
    backendTarget,
  })
  return attachProcessHistoryBackendTarget(
    normalizeProcessHistoryRecord(payload.record),
    readBackendTarget(backendTarget),
  )
}

export async function fetchPersistedProcessHistoryRecordPage(
  params: ProcessHistoryListParams = {},
): Promise<ProcessHistoryPageResult> {
  const query = new URLSearchParams()
  const moduleIds = (params.moduleIds || [])
    .map((moduleId) => moduleId.trim())
    .filter(Boolean)
  if (moduleIds.length > 0) {
    query.set('moduleIds', moduleIds.join(','))
  }
  if (params.status) {
    query.set('status', params.status)
  }
  const personId = params.personId?.trim()
  if (personId) {
    query.set('personId', personId)
  }
  const createdFrom = params.createdFrom?.trim()
  if (createdFrom) {
    query.set('createdFrom', createdFrom)
  }
  const createdTo = params.createdTo?.trim()
  if (createdTo) {
    query.set('createdTo', createdTo)
  }
  if (params.downloadableOnly) {
    query.set('downloadableOnly', 'true')
  }
  query.set('page', String(params.page || 1))
  query.set('limit', String(params.pageSize || 80))

  const payload = await requestBackendJson<ProcessHistoryListResponse>({
    path: `${processHistoryPath}?${query.toString()}`,
    backendTarget: params.backendTarget,
  })
  const requestedBackendTarget = readBackendTarget(params.backendTarget)
  const records = normalizeProcessHistoryRecords(payload.records)
    .map((record) => attachProcessHistoryBackendTarget(record, requestedBackendTarget))
    .filter((record): record is ProcessHistoryRecord => Boolean(record))
  const pagination = payload.pagination || {}
  const page = readPositiveInteger(pagination.page, readPositiveInteger(params.page, 1))
  const pageSize = readPositiveInteger(pagination.pageSize, readPositiveInteger(params.pageSize, 80))
  return {
    records,
    pagination: {
      page,
      pageSize,
      total: readNonNegativeInteger(pagination.total, records.length),
    },
  }
}

function attachProcessHistoryBackendTarget(
  record: ProcessHistoryRecord | null,
  requestedBackendTarget?: BackendTarget,
): ProcessHistoryRecord | null {
  if (
    !record
    || !record.resultDownloadPath
    || record.resultDownloadBackendTarget
    || !requestedBackendTarget
    || requestedBackendTarget === 'default'
  ) {
    return record
  }

  // 历史接口返回相对下载路径时，必须保留本次查询的后端来源；否则远程记录
  // 会按默认 local 目标下载，碰到同 ID 文件时会发生结果串档。
  return {
    ...record,
    resultDownloadBackendTarget: requestedBackendTarget,
  }
}

export async function persistProcessHistoryRecord(
  record: ProcessHistoryRecord,
): Promise<ProcessHistoryRecord | null> {
  const payload = await requestBackendJson<ProcessHistorySaveResponse>({
    method: 'POST',
    path: processHistoryPath,
    body: record,
    timeoutMs: 8000,
  })
  return normalizeProcessHistoryRecord(payload.record)
}

export function findLatestDownloadableHistoryRecord(
  records: readonly ProcessHistoryRecord[],
): ProcessHistoryRecord | null {
  return records.find((record) => Boolean(record.resultDownloadPath)) ?? null
}

export async function downloadCurrentProcessResult(
  options: CurrentProcessResultDownloadOptions,
): Promise<void> {
  const outputFile = readProcessOutputFilename({ output_file: options.outputFile })
  const archivedDownloadPath = options.resultFile?.downloadPath || options.resultDownloadPath

  if (outputFile) {
    try {
      const downloadUrl = await buildBackendDownloadUrl(options.legacyDownloadPath(outputFile))
      await downloadUrlAsFile(downloadUrl, outputFile)
      return
    } catch (error) {
      // 当前结果是后端本地临时文件，重启或多实例切换后可能消失；有归档副本时继续回退。
      if (!archivedDownloadPath) throw error
    }
  }

  if (archivedDownloadPath) {
    const downloadUrl = await buildBackendDownloadUrl(
      archivedDownloadPath,
      resolveProcessHistoryBackendTarget(options.resultDownloadBackendTarget),
    )
    await downloadUrlAsFile(
      downloadUrl,
      options.resultFile?.filename || options.fallbackFilename || 'process-result.xlsx',
    )
    return
  }

  throw new Error('当前结果文件未生成，无法下载。')
}

export async function buildProcessHistoryResultDownloadUrl(
  record: ProcessHistoryRecord,
): Promise<string> {
  if (!record.resultDownloadPath) {
    throw new Error('历史结果文件未归档，无法下载。')
  }
  return buildBackendDownloadUrl(
    record.resultDownloadPath,
    resolveProcessHistoryBackendTarget(record.resultDownloadBackendTarget),
  )
}

function resolveProcessHistoryBackendTarget(target?: BackendTarget): BackendTarget {
  return target ?? 'default'
}

export async function downloadProcessHistoryResult(record: ProcessHistoryRecord): Promise<void> {
  const downloadUrl = await buildProcessHistoryResultDownloadUrl(record)
  await downloadUrlAsFile(
    downloadUrl,
    record.resultFile?.filename || record.outputFile || 'process-result.xlsx',
  )
}

function createProcessHistoryRecordId(moduleId: string): string {
  const randomId = globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `${moduleId}-${randomId}`
}

function readBrowserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch (error) {
    emitProcessHistoryCacheWarning('access', error)
    return null
  }
}

function readLocalStorageItem(key: string): string | null {
  try {
    return readBrowserStorage()?.getItem(key) ?? null
  } catch (error) {
    emitProcessHistoryCacheWarning('read', error)
    return null
  }
}

function writeLocalStorageItem(key: string, value: unknown): void {
  try {
    readBrowserStorage()?.setItem(key, JSON.stringify(value))
  } catch (error) {
    emitProcessHistoryCacheWarning('write', error)
  }
}

function removeLocalStorageItem(key: string): void {
  try {
    readBrowserStorage()?.removeItem(key)
  } catch (error) {
    emitProcessHistoryCacheWarning('clear', error)
  }
}

function emitProcessHistoryCacheWarning(operation: string, error: unknown): void {
  if (
    typeof window === 'undefined'
    || typeof window.dispatchEvent !== 'function'
    || typeof CustomEvent === 'undefined'
  ) return
  window.dispatchEvent(new CustomEvent(processHistoryCacheWarningEventName, {
    detail: {
      operation,
      issueCode: readStorageIssueCode(error),
    },
  }))
}

function readStorageIssueCode(error: unknown): string {
  const errorName = error instanceof Error ? error.name : ''
  if (errorName === 'SecurityError') return 'storage_security_error'
  if (errorName === 'QuotaExceededError') return 'storage_quota_exceeded'
  if (errorName === 'SyntaxError') return 'storage_invalid_json'
  return 'storage_unavailable'
}

function readPositiveInteger(value: unknown, fallback: number): number {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) && numberValue >= 1
    ? Math.trunc(numberValue)
    : fallback
}

function readNonNegativeInteger(value: unknown, fallback: number): number {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) && numberValue >= 0
    ? Math.trunc(numberValue)
    : fallback
}
