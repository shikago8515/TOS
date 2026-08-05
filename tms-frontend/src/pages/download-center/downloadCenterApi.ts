import {
  buildBackendDownloadUrl,
  requestBackendJson,
  type BackendTarget,
} from '../../shared/api/backendClient'
import type {
  AutomationRunFileRecord,
  AutomationRunRecord,
} from '../web-automation/webAutomationApi'

export type DownloadCenterStatus = 'running' | 'success' | 'partial' | 'failed' | 'interrupted'
export type DownloadCenterView = 'activities' | 'files'
export const MAX_BATCH_DOWNLOAD_FILES = 1000

export interface DownloadCenterSummary {
  totalActivities: number
  moduleCount: number
  todayNew: number
  downloadableFiles: number
  failedActivities: number
}

export interface DownloadCenterOption {
  value: string
  label: string
}

export interface DownloadCenterFilterOptions {
  modules: DownloadCenterOption[]
  people: string[]
  sourceSystems: string[]
  storageProviders: string[]
  fileTypes: string[]
  activityTypes: DownloadCenterOption[]
}

export interface DownloadCenterActivity {
  id: string
  moduleId: string
  moduleName: string
  personId: string
  activityType: string
  activityTypeLabel: string
  activityName: string
  status: DownloadCenterStatus
  statusLabel: string
  message: string
  technicalMessage: string
  durationMs: number
  startedAt: string
  finishedAt: string
  createdAt: string
  updatedAt: string
  startedAtBeijing: string
  finishedAtBeijing: string
  createdAtBeijing: string
  updatedAtBeijing: string
  sourceSystem: string
  fileCount: number
  downloadableFileCount: number
  totalFileSize: number
  result?: unknown
  metadata?: unknown
}

export interface DownloadCenterFile {
  id: number
  activityId: string
  moduleId: string
  moduleName: string
  personId: string
  activityType: string
  activityName: string
  status: DownloadCenterStatus
  statusLabel: string
  message: string
  fileRole: string
  fileRoleLabel: string
  fileName: string
  originalFilename: string
  contentType: string
  fileType: string
  fileSize: number
  sha256: string
  createdAt: string
  createdAtBeijing: string
  sourceSystem: string
  storageProvider: string
  downloadPath: string
}

export interface DownloadCenterPagination {
  page: number
  pageSize: number
  total: number
}

export interface DownloadCenterQuery {
  moduleId?: string
  personId?: string
  activityType?: string
  status?: string
  keyword?: string
  sourceSystem?: string
  dateFrom?: string
  dateTo?: string
  page?: number
  pageSize?: number
  backendTarget?: BackendTarget
  backendBaseUrl?: string
}

export interface DownloadCenterFileQuery extends DownloadCenterQuery {
  fileType?: string
  storageProvider?: string
}

const defaultSummary: DownloadCenterSummary = {
  totalActivities: 0,
  moduleCount: 0,
  todayNew: 0,
  downloadableFiles: 0,
  failedActivities: 0,
}

export async function fetchDownloadCenterSummary(
  backendTarget: BackendTarget = 'remote',
): Promise<DownloadCenterSummary> {
  const payload = await requestBackendJson<{ summary?: Partial<DownloadCenterSummary> }>({
    path: '/api/download-center/summary',
    backendTarget,
  })
  return {
    ...defaultSummary,
    ...payload.summary,
  }
}

export async function fetchDownloadCenterFilters(
  backendTarget: BackendTarget = 'remote',
): Promise<DownloadCenterFilterOptions> {
  const payload = await requestBackendJson<{ filters?: Partial<DownloadCenterFilterOptions> }>({
    path: '/api/download-center/filters',
    backendTarget,
  })
  return {
    modules: Array.isArray(payload.filters?.modules) ? payload.filters.modules : [],
    people: Array.isArray(payload.filters?.people) ? payload.filters.people : [],
    sourceSystems: Array.isArray(payload.filters?.sourceSystems) ? payload.filters.sourceSystems : [],
    storageProviders: Array.isArray(payload.filters?.storageProviders) ? payload.filters.storageProviders : [],
    fileTypes: Array.isArray(payload.filters?.fileTypes) ? payload.filters.fileTypes : [],
    activityTypes: Array.isArray(payload.filters?.activityTypes) ? payload.filters.activityTypes : [],
  }
}

export async function fetchDownloadCenterActivities(
  params: DownloadCenterQuery = {},
): Promise<{ records: DownloadCenterActivity[]; pagination: DownloadCenterPagination }> {
  const query = buildQuery(params)
  const payload = await requestBackendJson<{
    records?: DownloadCenterActivity[]
    pagination?: Partial<DownloadCenterPagination>
  }>({
    path: `/api/download-center/activities?${query.toString()}`,
    backendTarget: params.backendTarget || 'remote',
    baseUrl: params.backendBaseUrl,
  })
  return {
    records: Array.isArray(payload.records) ? payload.records : [],
    pagination: normalizePagination(payload.pagination, params),
  }
}

export async function fetchDownloadCenterActivityDetail(
  activityId: string,
  options: { backendTarget?: BackendTarget; backendBaseUrl?: string } = {},
): Promise<{ record: DownloadCenterActivity; files: DownloadCenterFile[] }> {
  const payload = await requestBackendJson<{
    record?: DownloadCenterActivity
    files?: DownloadCenterFile[]
  }>({
    path: `/api/download-center/activities/${encodeURIComponent(activityId)}`,
    backendTarget: options.backendTarget || 'remote',
    baseUrl: options.backendBaseUrl,
  })
  if (!payload.record) {
    throw new Error('执行记录不存在。')
  }
  return {
    record: payload.record,
    files: Array.isArray(payload.files) ? payload.files : [],
  }
}

export async function fetchDownloadCenterFiles(
  params: DownloadCenterFileQuery = {},
): Promise<{ files: DownloadCenterFile[]; pagination: DownloadCenterPagination }> {
  const query = buildQuery(params)
  setQueryValue(query, 'fileType', params.fileType)
  setQueryValue(query, 'storageProvider', params.storageProvider)
  const payload = await requestBackendJson<{
    files?: DownloadCenterFile[]
    pagination?: Partial<DownloadCenterPagination>
  }>({
    path: `/api/download-center/files?${query.toString()}`,
    backendTarget: params.backendTarget || 'remote',
    baseUrl: params.backendBaseUrl,
  })
  return {
    files: Array.isArray(payload.files) ? payload.files : [],
    pagination: normalizePagination(payload.pagination, params),
  }
}

export async function buildDownloadCenterFileUrl(
  file: Pick<DownloadCenterFile, 'downloadPath'>,
  backendTarget: BackendTarget = 'default',
): Promise<string> {
  return buildBackendDownloadUrl(file.downloadPath, backendTarget)
}

export async function downloadDownloadCenterFile(
  file: { downloadPath: string; fileName?: string; originalFilename?: string },
  backendTarget: BackendTarget = 'remote',
): Promise<void> {
  const downloadUrl = await buildBackendDownloadUrl(file.downloadPath, backendTarget)
  triggerNativeDownload(downloadUrl, file.fileName || file.originalFilename || 'download')
}

export async function downloadDownloadCenterFiles(
  fileIds: number[],
  backendTarget: BackendTarget = 'remote',
): Promise<void> {
  const normalizedIds = [...new Set(
    fileIds.map((fileId) => Number(fileId)).filter((fileId) => Number.isInteger(fileId) && fileId > 0),
  )]
  if (normalizedIds.length === 0) {
    throw new Error('请至少选择一个文件。')
  }
  if (normalizedIds.length > MAX_BATCH_DOWNLOAD_FILES) {
    throw new Error(`单次最多批量下载 ${MAX_BATCH_DOWNLOAD_FILES} 个文件。`)
  }

  const downloadUrl = await buildBackendDownloadUrl(
    '/api/download-center/files/batch-download',
    backendTarget,
  )
  triggerNativePostDownload(downloadUrl, normalizedIds)
}

function triggerNativeDownload(url: string, filename: string): void {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.rel = 'noopener'
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

function triggerNativePostDownload(url: string, fileIds: number[]): void {
  const targetName = `download-center-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const targetFrame = document.createElement('iframe')
  targetFrame.name = targetName
  targetFrame.hidden = true
  targetFrame.setAttribute('aria-hidden', 'true')

  const form = document.createElement('form')
  form.action = url
  form.method = 'POST'
  form.target = targetName
  form.hidden = true
  form.acceptCharset = 'UTF-8'

  fileIds.forEach((fileId) => {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = 'fileId'
    input.value = String(fileId)
    form.append(input)
  })

  document.body.append(targetFrame, form)
  form.submit()
  form.remove()
  window.setTimeout(() => targetFrame.remove(), 60_000)
}

export async function fetchAutomationRunsFromDownloadCenter(params: {
  automationId?: string
  moduleId?: string
  status?: string
  keyword?: string
  dateFrom?: string
  dateTo?: string
  page?: number
  pageSize?: number
  backendTarget?: BackendTarget
  backendBaseUrl?: string
} = {}): Promise<{ runs: AutomationRunRecord[]; pagination: DownloadCenterPagination }> {
  const payload = await fetchDownloadCenterActivities({
    ...params,
    moduleId: params.moduleId || params.automationId,
    activityType: 'automation',
  })
  return {
    runs: payload.records.map(toAutomationRunRecord),
    pagination: payload.pagination,
  }
}

export async function fetchAutomationRunDetailFromDownloadCenter(
  runId: string,
  options: { backendTarget?: BackendTarget; backendBaseUrl?: string } = {},
): Promise<{ run: AutomationRunRecord; files: AutomationRunFileRecord[] }> {
  const payload = await fetchDownloadCenterActivityDetail(runId, options)
  return {
    run: toAutomationRunRecord(payload.record),
    files: payload.files.map(toAutomationRunFileRecord),
  }
}

export function toAutomationRunRecord(record: DownloadCenterActivity): AutomationRunRecord {
  return {
    runId: record.id,
    automationId: record.moduleId,
    moduleId: record.moduleId,
    runName: record.activityName,
    status: record.status,
    message: record.message,
    result: record.result,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    startedAtBeijing: record.startedAtBeijing,
    finishedAtBeijing: record.finishedAtBeijing,
    createdAtBeijing: record.createdAtBeijing,
    updatedAtBeijing: record.updatedAtBeijing,
    durationSeconds: record.durationMs > 0 ? record.durationMs / 1000 : null,
  }
}

export function toAutomationRunFileRecord(file: DownloadCenterFile): AutomationRunFileRecord {
  return {
    id: file.id,
    runId: file.activityId,
    fileRole: file.fileRole,
    bucket: '',
    objectKey: '',
    originalFilename: file.originalFilename || file.fileName,
    contentType: file.contentType,
    fileSize: file.fileSize,
    sha256: file.sha256,
    createdAt: file.createdAt,
    createdAtBeijing: file.createdAtBeijing,
    downloadPath: file.downloadPath,
  }
}

function buildQuery(params: DownloadCenterQuery): URLSearchParams {
  const query = new URLSearchParams()
  setQueryValue(query, 'moduleId', params.moduleId)
  setQueryValue(query, 'personId', params.personId)
  setQueryValue(query, 'activityType', params.activityType)
  setQueryValue(query, 'status', params.status)
  setQueryValue(query, 'keyword', params.keyword)
  setQueryValue(query, 'sourceSystem', params.sourceSystem)
  setQueryValue(query, 'dateFrom', params.dateFrom)
  setQueryValue(query, 'dateTo', params.dateTo)
  query.set('page', String(params.page || 1))
  query.set('pageSize', String(params.pageSize || 20))
  return query
}

function setQueryValue(query: URLSearchParams, key: string, value: string | undefined): void {
  if (value) query.set(key, value)
}

function normalizePagination(
  pagination: Partial<DownloadCenterPagination> | undefined,
  params: Pick<DownloadCenterQuery, 'page' | 'pageSize'>,
): DownloadCenterPagination {
  return {
    page: Number(pagination?.page || params.page || 1),
    pageSize: Number(pagination?.pageSize || params.pageSize || 20),
    total: Number(pagination?.total || 0),
  }
}
