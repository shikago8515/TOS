import { fallbackAppVersion } from '../version/appVersion'
import { notifyControlPlaneUnauthorized } from './controlPlaneClient'

export interface UploadRequestOptions {
  path: string
  formData: FormData
  onProgress?: (percentage: number) => void
  requireRuntimeVersion?: boolean
  backendTarget?: BackendTarget
  baseUrl?: string
}

export interface JsonRequestOptions {
  method?: string
  path: string
  body?: unknown
  requireRuntimeVersion?: boolean
  timeoutMs?: number
  backendTarget?: BackendTarget
  baseUrl?: string
  suppressIncidentReporting?: boolean
  ifMatch?: string
}

export interface BlobRequestOptions {
  method?: string
  body?: unknown
}

export type BackendTarget = 'default' | 'local' | 'remote'

export interface ResponseMessageContext {
  status?: number
  path?: string
}

const backendApiNotFoundMessage = '当前后端版本缺少此接口，请重启 TOS 或等待后端切换完成'
const backendConnectionErrorMessage = '无法连接 TOS 后端服务。可能是后端未启动、端口被占用、数据库连接失败，或业务平台正在切换服务模式；请稍后重试或重启业务平台。'
const backendVersionMismatchPrefix = '当前后端版本未更新'
const localDevBackendUrl = 'http://127.0.0.1:8000'
const remoteBackendUrl = 'https://ai.tomwell.net:56130/tos/desktop-api'

export const backendIncidentEventName = 'tos:backend-request-incident'

function dispatchBackendIncident(input: {
  method?: string
  path: string
  status: number
  kind: 'frontend.backend_unreachable' | 'frontend.backend_5xx'
}): void {
  if (
    typeof window === 'undefined'
    || typeof window.dispatchEvent !== 'function'
    || typeof CustomEvent === 'undefined'
  ) return
  const safePath = String(input.path || '').split(/[?#]/, 1)[0].slice(0, 512)
  if (!safePath || safePath.startsWith('/api/run-observer/')) return
  window.dispatchEvent(new CustomEvent(backendIncidentEventName, {
    detail: {
      kind: input.kind,
      method: String(input.method || 'GET').toUpperCase().slice(0, 12),
      path: safePath,
      status: Number(input.status) || 0,
    },
  }))
}

let backendStartPromise: Promise<string | undefined> | null = null

export async function getBackendBaseUrl(
  backendTarget: BackendTarget = 'default',
  path = '',
): Promise<string> {
  if (backendTarget === 'remote') {
    return await readConfiguredElectronRemoteBackendUrl() || readRemoteBrowserBackendUrl(path)
  }

  if (shouldUseLocalRunMonitorIdentityGateway(path)) {
    return String(window.location.origin || '').replace(/\/$/, '')
  }

  if (isHermesTosEmbedded()) {
    return getLocalBackendBaseUrl()
  }

  if (backendTarget === 'local') {
    return getLocalBackendBaseUrl()
  }

  if (shouldUseLocalAutomationTemplatesInLoopbackBrowser(path)) {
    return getLocalBackendBaseUrl()
  }

  if (shouldPreferRemoteDownloadBeforeLocalBackend(path)) {
    return await readConfiguredElectronRemoteBackendUrl() || readRemoteBrowserBackendUrl(path)
  }

  const startedBackendUrl = await ensureBackendReady()

  if (startedBackendUrl) {
    return startedBackendUrl.replace(/\/$/, '')
  }

  const backendUrl = await window.electronAPI?.getBackendUrl()

  if (backendUrl) {
    return backendUrl.replace(/\/$/, '')
  }

  return readDefaultBrowserBackendUrl(path)
}

function isHermesTosEmbedded(): boolean {
  return window.location?.protocol === 'hermes-tos:'
}

async function getLocalBackendBaseUrl(): Promise<string> {
  const startedBackendUrl = await ensureBackendReady()

  if (startedBackendUrl) {
    return startedBackendUrl.replace(/\/$/, '')
  }

  const backendUrl = await window.electronAPI?.getBackendUrl()

  if (backendUrl) {
    return backendUrl.replace(/\/$/, '')
  }

  return readLocalBrowserBackendUrl()
}

function readDefaultBrowserBackendUrl(path: string): string {
  const configuredUrl = import.meta.env.VITE_BACKEND_URL

  if (typeof configuredUrl === 'string' && configuredUrl.trim()) {
    return normalizeConfiguredBackendBaseUrl(configuredUrl, path)
  }

  if (isHybridBackendRoutingMode()) {
    return shouldUseRemoteBackendByDefault(path)
      ? readRemoteBrowserBackendUrl(path)
      : readLocalBrowserBackendUrl()
  }

  if (window.location?.pathname?.startsWith('/tos')) {
    return '/tos/desktop-api'
  }

  return readLocalBrowserBackendUrl()
}

function readLocalBrowserBackendUrl(): string {
  const configuredUrl = import.meta.env.VITE_LOCAL_BACKEND_URL

  if (typeof configuredUrl === 'string' && configuredUrl.trim()) {
    return configuredUrl.trim().replace(/\/$/, '')
  }

  if (window.location?.pathname?.startsWith('/tos')) {
    return '/tos/desktop-api'
  }

  return localDevBackendUrl
}

function readRemoteBrowserBackendUrl(path = ''): string {
  const configuredRemoteUrl = import.meta.env.VITE_REMOTE_BACKEND_URL

  if (typeof configuredRemoteUrl === 'string' && configuredRemoteUrl.trim()) {
    return normalizeConfiguredBackendBaseUrl(configuredRemoteUrl, path)
  }

  const configuredUrl = import.meta.env.VITE_BACKEND_URL

  if (typeof configuredUrl === 'string' && configuredUrl.trim()) {
    return normalizeConfiguredBackendBaseUrl(configuredUrl, path)
  }

  if (window.location?.pathname?.startsWith('/tos')) {
    return '/tos/desktop-api'
  }

  return remoteBackendUrl
}

function isHybridBackendRoutingMode(): boolean {
  return String(import.meta.env.VITE_BACKEND_ROUTING_MODE || '').trim().toLowerCase() === 'hybrid'
    && String(import.meta.env.VITE_REMOTE_BACKEND_DEFAULTS || '').trim() === '1'
}

function shouldUseRemoteBackendByDefault(path: string): boolean {
  const normalizedPath = normalizeApiPath(path)
  return normalizedPath === '/api/release-updates'
    || normalizedPath.startsWith('/api/release-updates/')
    || normalizedPath === '/api/automation/templates'
    || normalizedPath.startsWith('/api/automation/templates/')
    || normalizedPath === '/api/automation/packing-list-auto-download/batches'
    || normalizedPath.startsWith('/api/automation/packing-list-auto-download/batches/')
    || normalizedPath === '/api/automation/inspection-report-auto-download/batches'
    || normalizedPath.startsWith('/api/automation/inspection-report-auto-download/batches/')
    || normalizedPath === '/api/process-history/records'
    || normalizedPath.startsWith('/api/process-history/records/')
    || normalizedPath.startsWith('/api/process-history/files/')
    || normalizedPath === '/api/oc-master-data'
    || normalizedPath.startsWith('/api/oc-master-data/')
    || normalizedPath === '/api/oc-available'
    || normalizedPath.startsWith('/api/oc-available/')
    || normalizedPath === '/api/delay-reports'
    || normalizedPath.startsWith('/api/delay-reports/')
    || normalizedPath === '/api/download-center/summary'
    || normalizedPath === '/api/download-center/filters'
    || normalizedPath === '/api/download-center/activities'
    || normalizedPath.startsWith('/api/download-center/activities/')
    || normalizedPath === '/api/download-center/files'
    || normalizedPath.startsWith('/api/download-center/files/')
    || normalizedPath === '/api/system/config/installer-versions'
    || normalizedPath === '/api/system/config/automation-helper/download'
    || normalizedPath === '/api/system/config/automation-helper/payload'
    || normalizedPath.startsWith('/api/system/config/automation-helper/payload/')
    || normalizedPath === '/api/system/config/tos-desktop/download'
    || normalizedPath === '/api/system/config/tos-desktop/payload'
    || normalizedPath.startsWith('/api/system/config/tos-desktop/payload/')
    || normalizedPath === '/api/system/config/tos-desktop-full/download'
}

function shouldUseLocalAutomationTemplatesInLoopbackBrowser(path: string): boolean {
  if (window.electronAPI) return false
  const hostname = String(window.location?.hostname || '').trim()
  if (!isLoopbackBackendHostname(hostname)) return false
  const normalizedPath = normalizeApiPath(path)
  return normalizedPath === '/api/automation/templates'
    || normalizedPath.startsWith('/api/automation/templates/')
}

function shouldUseLocalRunMonitorIdentityGateway(path: string): boolean {
  if (!import.meta.env.DEV || window.electronAPI) return false
  const hostname = String(window.location?.hostname || '').trim()
  if (!isLoopbackBackendHostname(hostname)) return false
  const origin = String(window.location?.origin || '').trim()
  if (!/^https?:\/\//i.test(origin)) return false
  const normalizedPath = normalizeApiPath(path)
  return normalizedPath === '/api/admin/run-observer/monitor'
    || normalizedPath.startsWith('/api/admin/run-observer/monitor/')
}

function shouldPreferRemoteDownloadBeforeLocalBackend(path: string): boolean {
  const normalizedPath = normalizeApiPath(path)
  return normalizedPath.startsWith('/api/process-history/files/')
    || normalizedPath.startsWith('/api/download-center/files/')
    || normalizedPath.startsWith('/api/automation/templates/')
    || normalizedPath === '/api/system/config/automation-helper/download'
    || normalizedPath === '/api/system/config/automation-helper/payload'
    || normalizedPath.startsWith('/api/system/config/automation-helper/payload/')
    || normalizedPath.startsWith('/api/system/config/automation-modules/')
    || normalizedPath === '/api/system/config/tos-desktop/download'
    || normalizedPath === '/api/system/config/tos-desktop/payload'
    || normalizedPath.startsWith('/api/system/config/tos-desktop/payload/')
    || normalizedPath === '/api/system/config/tos-desktop-full/download'
}

function normalizeApiPath(path: string): string {
  const [pathname] = String(path || '').split('?')
  return pathname.startsWith('/') ? pathname : `/${pathname}`
}

function normalizeConfiguredBackendBaseUrl(configuredUrl: string, path: string): string {
  const trimmedUrl = configuredUrl.trim().replace(/\/$/, '')

  if (!isApiRequestPath(path)) {
    return trimmedUrl
  }

  if (trimmedUrl === '/tos') {
    return '/tos/desktop-api'
  }

  if (!/^https?:\/\//i.test(trimmedUrl)) {
    return trimmedUrl
  }

  try {
    const parsedUrl = new URL(trimmedUrl)
    if (parsedUrl.pathname.replace(/\/$/, '') === '/tos') {
      parsedUrl.pathname = '/tos/desktop-api'
      parsedUrl.search = ''
      parsedUrl.hash = ''
      return parsedUrl.toString().replace(/\/$/, '')
    }
  } catch {
    return trimmedUrl
  }

  return trimmedUrl
}

function isApiRequestPath(path: string): boolean {
  const normalizedPath = normalizeApiPath(path)
  return normalizedPath === '/api' || normalizedPath.startsWith('/api/')
}

async function ensureBackendReady(): Promise<string | undefined> {
  if (!window.electronAPI?.startBackendServer) {
    return undefined
  }

  backendStartPromise ??= window.electronAPI
    .startBackendServer()
    .then((result) => {
      if (!result.success) {
        throw new Error(result.error || '无法启动后端服务')
      }

      return result.url
    })
    .finally(() => {
      backendStartPromise = null
    })

  return backendStartPromise
}

export async function postFormData<TResponse>({
  path,
  formData,
  onProgress,
  requireRuntimeVersion = false,
  backendTarget = 'default',
  baseUrl: explicitBaseUrl,
}: UploadRequestOptions): Promise<TResponse> {
  const baseUrl = explicitBaseUrl || await getBackendBaseUrl(backendTarget, path)
  if (requireRuntimeVersion) {
    await ensureBackendRuntimeVersion(baseUrl)
  }
  const url = buildBackendUrl(baseUrl, path)

  return new Promise<TResponse>((resolve, reject) => {
    const request = new XMLHttpRequest()

    request.open('POST', url)

    request.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100))
      }
    }

    request.onload = () => {
      const text = request.responseText || '{}'

      try {
        const data = parseJsonResponse<TResponse>(text, { status: request.status, path })

        if (request.status >= 200 && request.status < 300) {
          resolve(data)
        } else {
          reject(new Error(readResponseMessage(data, { status: request.status, path }) || `HTTP ${request.status}`))
        }
      } catch (error) {
        reject(error)
      }
    }

    request.onerror = () => {
      reject(new Error(backendConnectionErrorMessage))
    }

    request.send(formData)
  })
}

export async function buildBackendDownloadUrl(
  path: string,
  backendTarget: BackendTarget = 'default',
  explicitBaseUrl = '',
): Promise<string> {
  const baseUrl = explicitBaseUrl || await getBackendBaseUrl(backendTarget, path)
  return buildBackendUrl(baseUrl, path)
}

export async function buildBackendEventStreamUrl(
  path: string,
  backendTarget: BackendTarget = 'default',
): Promise<string> {
  const baseUrl = await getBackendBaseUrl(backendTarget, path)
  return buildBackendUrl(baseUrl, path)
}

export async function downloadUrlAsFile(
  url: string,
  fallbackFilename = 'download',
): Promise<void> {
  let response: Response
  try {
    response = await fetch(url, { method: 'GET' })
  } catch (_error) {
    throw new Error('无法连接安装包下载服务，请确认本地后端已启动，或服务器网络可访问。')
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(readDownloadResponseMessage(text, {
      status: response.status,
      path: readUrlPath(url),
    }))
  }

  const blob = await response.blob()
  if (blob.size <= 0) {
    throw new Error('安装包下载失败：服务器返回的文件内容为空，请重新打包并上传安装包。')
  }

  const filename = readDownloadFilename(response.headers.get('content-disposition'))
    || fallbackFilename
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.rel = 'noopener'
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2500)
}

export async function requestBackendBlob(
  path: string,
  backendTarget: BackendTarget = 'default',
  explicitBaseUrl = '',
  options: BlobRequestOptions = {},
): Promise<Blob> {
  const baseUrl = explicitBaseUrl || await getBackendBaseUrl(backendTarget, path)
  const method = String(options.method || 'GET').toUpperCase()
  const requestOptions: RequestInit = { method }
  if (options.body !== undefined) {
    requestOptions.headers = { 'Content-Type': 'application/json' }
    requestOptions.body = JSON.stringify(options.body)
  }
  let response: Response
  try {
    response = await fetch(buildBackendUrl(baseUrl, path), requestOptions)
  } catch (_error) {
    throw new Error(backendConnectionErrorMessage)
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(readDownloadResponseMessage(text, {
      status: response.status,
      path,
    }))
  }

  return response.blob()
}

export function openUrlAsBrowserDownload(
  url: string,
  fallbackFilename = 'download',
): void {
  if (!url.trim()) {
    throw new Error('下载地址为空，请刷新页面后重试。')
  }

  const anchor = document.createElement('a')
  anchor.href = url
  anchor.rel = 'noopener'
  anchor.download = fallbackFilename
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}

export async function requestBackendJson<TResponse>({
  method = 'GET',
  path,
  body,
  requireRuntimeVersion = false,
  timeoutMs = 20000,
  backendTarget = 'default',
  baseUrl: explicitBaseUrl,
  suppressIncidentReporting = false,
  ifMatch,
}: JsonRequestOptions): Promise<TResponse> {
  const baseUrl = explicitBaseUrl || await getBackendBaseUrl(backendTarget, path)
  if (requireRuntimeVersion) {
    await ensureBackendRuntimeVersion(baseUrl)
  }

  if (shouldUseElectronRemoteJsonTransport(baseUrl)) {
    return requestElectronRemoteBackendJson<TResponse>({
      method,
      path,
      body,
      timeoutMs,
      suppressIncidentReporting,
      ifMatch,
    })
  }

  const headers: Record<string, string> = {}
  if (ifMatch) headers['If-Match'] = normalizeRevisionHeader(ifMatch)
  let requestBody: string | undefined

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    requestBody = JSON.stringify(body)
  }

  let response: Response
  const controller = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? new AbortController()
    : undefined
  const timeoutId = controller
    ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
    : undefined
  try {
    const requestInit: RequestInit = {
      method,
      headers,
      body: requestBody,
    }
    if (controller) {
      requestInit.signal = controller.signal
    }
    response = await fetch(buildBackendUrl(baseUrl, path), requestInit)
  } catch (_error) {
    if (!suppressIncidentReporting) {
      dispatchBackendIncident({ method, path, status: 0, kind: 'frontend.backend_unreachable' })
    }
    throw new Error(backendConnectionErrorMessage)
  } finally {
    if (timeoutId !== undefined) {
      globalThis.clearTimeout(timeoutId)
    }
  }
  const text = await response.text()
  const data = parseJsonResponse<TResponse>(text, { status: response.status, path })

  if (!response.ok) {
    if (!suppressIncidentReporting && response.status >= 500) {
      dispatchBackendIncident({ method, path, status: response.status, kind: 'frontend.backend_5xx' })
    }
    throw new Error(readResponseMessage(data, { status: response.status, path }) || `HTTP ${response.status}`)
  }

  return data
}

async function readConfiguredElectronRemoteBackendUrl(): Promise<string> {
  const getRemoteBackendUrl = window.electronAPI?.getRemoteBackendUrl
  if (!getRemoteBackendUrl) return ''
  const configuredUrl = await getRemoteBackendUrl()
  return String(configuredUrl || '').trim().replace(/\/+$/, '')
}

async function requestElectronRemoteBackendJson<TResponse>({
  method,
  path,
  body,
  timeoutMs,
  suppressIncidentReporting,
  ifMatch,
}: Pick<JsonRequestOptions, 'method' | 'path' | 'body' | 'timeoutMs' | 'suppressIncidentReporting' | 'ifMatch'>): Promise<TResponse> {
  const backendJsonRequest = window.electronAPI?.backendJsonRequest
  if (!backendJsonRequest) {
    throw new Error('当前 TOS 桌面端不支持安全的远程业务接口，请更新桌面端后重试。')
  }

  const normalizedMethod = normalizeElectronBackendMethod(method || 'GET')
  let result
  try {
    const transportRequest: import('../../types/electronApi').ElectronBackendJsonRequest = {
      method: normalizedMethod,
      path,
      body,
      timeoutMs,
    }
    if (ifMatch) transportRequest.ifMatch = normalizeRevisionHeader(ifMatch)
    result = await backendJsonRequest(transportRequest)
  } catch (_error) {
    if (!suppressIncidentReporting) {
      dispatchBackendIncident({ method, path, status: 0, kind: 'frontend.backend_unreachable' })
    }
    throw new Error(backendConnectionErrorMessage)
  }

  if (!result || typeof result !== 'object') {
    throw new Error('远程 TOS 后端返回了无效的桌面传输响应。')
  }
  if (result.status === 0 || result.errorCode) {
    if (!suppressIncidentReporting) {
      dispatchBackendIncident({ method, path, status: 0, kind: 'frontend.backend_unreachable' })
    }
    throw new Error(result.message || backendConnectionErrorMessage)
  }

  const data = parseJsonResponse<TResponse>(String(result.bodyText || ''), {
    status: result.status,
    path,
  })
  if (!result.ok) {
    if (result.status === 401) {
      notifyControlPlaneUnauthorized()
    }
    if (!suppressIncidentReporting && result.status >= 500) {
      dispatchBackendIncident({ method, path, status: result.status, kind: 'frontend.backend_5xx' })
    }
    throw new Error(readResponseMessage(data, { status: result.status, path }) || `HTTP ${result.status}`)
  }
  return data
}

function normalizeRevisionHeader(value: string): string {
  const normalized = String(value || '').trim()
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new Error('知识版本标识无效，请刷新详情后重试。')
  }
  return normalized
}

function shouldUseElectronRemoteJsonTransport(baseUrl: string): boolean {
  if (!window.electronAPI) return false

  const normalizedBaseUrl = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (normalizedBaseUrl === '/tos/desktop-api') return true

  let parsedUrl: URL
  try {
    parsedUrl = new URL(normalizedBaseUrl)
  } catch (_error) {
    return false
  }
  if (isLoopbackBackendHostname(parsedUrl.hostname)) return false

  if (
    parsedUrl.protocol !== 'https:'
    || parsedUrl.username
    || parsedUrl.password
    || parsedUrl.search
    || parsedUrl.hash
    || parsedUrl.pathname.replace(/\/+$/, '') !== '/tos/desktop-api'
  ) {
    throw new Error('TOS 桌面端远程业务接口必须使用无凭据、无查询参数的 HTTPS /tos/desktop-api 地址。')
  }
  return true
}

function normalizeElectronBackendMethod(
  method: string,
): 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' {
  const normalizedMethod = String(method || 'GET').trim().toUpperCase()
  if (
    normalizedMethod === 'GET'
    || normalizedMethod === 'POST'
    || normalizedMethod === 'PUT'
    || normalizedMethod === 'PATCH'
    || normalizedMethod === 'DELETE'
  ) {
    return normalizedMethod
  }
  throw new Error('TOS 桌面端远程业务接口不支持该请求方法。')
}

function isLoopbackBackendHostname(hostname: string): boolean {
  const normalizedHostname = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  return normalizedHostname === 'localhost'
    || normalizedHostname === '127.0.0.1'
    || normalizedHostname === '::1'
}

export async function ensureBackendRuntimeVersion(baseUrl?: string): Promise<void> {
  const backendBaseUrl = baseUrl ?? await getBackendBaseUrl()

  if (isRemoteServerBackend(backendBaseUrl)) {
    return
  }

  const backendVersion = await readBackendRuntimeVersion(backendBaseUrl)
  const frontendVersion = normalizeVersion(fallbackAppVersion)

  if (!backendVersion || backendVersion === frontendVersion) {
    return
  }

  throw new Error(buildBackendVersionMismatchMessage(backendVersion, frontendVersion))
}

export function buildBackendVersionMismatchMessage(
  backendVersion: string,
  frontendVersion = fallbackAppVersion,
): string {
  return `${backendVersionMismatchPrefix}：后端为 ${backendVersion}，前端为 ${frontendVersion}，请重启本地后端。`
}

export function isBackendVersionMismatchMessage(message: string): boolean {
  return message.includes(backendVersionMismatchPrefix)
}

export function readErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message
  }

  return fallback
}

export function buildNonJsonResponseMessage(
  context: ResponseMessageContext & { preview?: string } = {},
): string {
  const statusText = context.status ? `HTTP ${context.status}` : '无状态码'
  const pathText = context.path ? `，接口：${context.path}` : ''
  const preview = String(context.preview || '').replace(/\s+/g, ' ').trim().slice(0, 160)

  return `接口返回内容不是系统可识别的 JSON（${statusText}${pathText}）。可能是后端/执行器返回了 HTML 错误页、空响应，或服务已退出。请重启本机后端或自动化执行器后重试${preview ? `。响应开头：${preview}` : '。'}`
}

export function readResponseMessage(
  data: unknown,
  context: ResponseMessageContext = {},
): string | undefined {
  if (isApiNotFound(data, context)) {
    return backendApiNotFoundMessage
  }

  if (data && typeof data === 'object' && 'message' in data) {
    const message = (data as { message?: unknown }).message
    if (typeof message === 'string') {
      return message
    }
  }

  if (data && typeof data === 'object' && 'detail' in data) {
    const detail = (data as { detail?: unknown }).detail
    if (typeof detail === 'string') {
      return detail
    }

    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      const message = (detail as { message?: unknown }).message
      if (typeof message === 'string' && message.trim()) {
        return message.trim()
      }
    }

    if (Array.isArray(detail)) {
      const messages = detail
        .map((entry) => formatValidationDetail(entry))
        .filter((entry): entry is string => Boolean(entry))

      return messages.length > 0 ? messages.join('；') : undefined
    }
  }

  return undefined
}

function isApiNotFound(data: unknown, context: ResponseMessageContext): boolean {
  if (context.status !== 404 || !context.path?.startsWith('/api/')) {
    return false
  }

  if (!data || typeof data !== 'object' || !('detail' in data)) {
    return false
  }

  return (data as { detail?: unknown }).detail === 'Not Found'
}

function parseJsonResponse<TResponse>(text: string, context: ResponseMessageContext = {}): TResponse {
  if (!text) {
    return {} as TResponse
  }

  try {
    return JSON.parse(text) as TResponse
  } catch (_error) {
    throw new Error(buildNonJsonResponseMessage({ ...context, preview: text }))
  }
}

function buildBackendUrl(baseUrl: string, path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${baseUrl.replace(/\/$/, '')}${normalizedPath}`
}

function readDownloadResponseMessage(text: string, context: ResponseMessageContext): string {
  const trimmed = String(text || '').trim()
  if (trimmed) {
    try {
      const data = JSON.parse(trimmed) as unknown
      const message = readResponseMessage(data, context)
      if (message) {
        return message
      }
    } catch (_error) {
      const preview = trimmed.replace(/\s+/g, ' ').slice(0, 120)
      return `安装包下载失败（HTTP ${context.status || '未知'}）：服务器返回了无法识别的内容。${preview ? `响应开头：${preview}` : ''}`
    }
  }

  if (context.status === 404) {
    return '安装包下载失败：服务器还没有上传对应安装包，请先完成打包并上传到 MinIO 后再下载。'
  }

  return `安装包下载失败（HTTP ${context.status || '未知'}），请稍后重试或检查服务器发布状态。`
}

function readDownloadFilename(contentDisposition: string | null): string {
  const header = String(contentDisposition || '')
  const encodedMatch = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (encodedMatch?.[1]) {
    try {
      return decodeURIComponent(encodedMatch[1].trim().replace(/^"|"$/g, ''))
    } catch (_error) {
      return encodedMatch[1].trim().replace(/^"|"$/g, '')
    }
  }

  const quotedMatch = /filename="([^"]+)"/i.exec(header)
  if (quotedMatch?.[1]) {
    return quotedMatch[1].trim()
  }

  const plainMatch = /filename=([^;]+)/i.exec(header)
  return plainMatch?.[1]?.trim().replace(/^"|"$/g, '') || ''
}

function readUrlPath(url: string): string {
  try {
    return new URL(url, window.location?.href || 'http://127.0.0.1').pathname
  } catch (_error) {
    return url
  }
}

async function readBackendRuntimeVersion(baseUrl: string): Promise<string | undefined> {
  let response: Response
  const runtimeVersionPath = isRemoteServerBackend(baseUrl)
    ? '/api/system/config/installer-versions'
    : '/'

  try {
    response = await fetch(buildBackendUrl(baseUrl, runtimeVersionPath), { method: 'GET' })
  } catch (_error) {
    throw new Error(backendConnectionErrorMessage)
  }

  if (!response.ok) {
    return undefined
  }

  const text = await response.text()
  if (!text) {
    return undefined
  }

  try {
    const payload = JSON.parse(text) as { version?: unknown }
    return typeof payload.version === 'string'
      ? normalizeVersion(payload.version)
      : undefined
  } catch (_error) {
    return undefined
  }
}

function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, '')
}

function isRemoteServerBackend(baseUrl: string): boolean {
  const normalized = String(baseUrl || '').trim().replace(/\/$/, '').toLowerCase()
  const normalizedDefaultRemote = String(remoteBackendUrl || '').trim().replace(/\/$/, '').toLowerCase()
  const defaultRemoteIsActuallyRemote = Boolean(normalizedDefaultRemote && normalizedDefaultRemote !== localDevBackendUrl)
  return normalized === '/tos/desktop-api'
    || normalized.endsWith('/tos/desktop-api')
    || (defaultRemoteIsActuallyRemote && normalized === normalizedDefaultRemote)
}

function formatValidationDetail(entry: unknown): string | undefined {
  if (!entry || typeof entry !== 'object') {
    return undefined
  }

  const detail = entry as { loc?: unknown; msg?: unknown }
  const fieldPath = Array.isArray(detail.loc)
    ? detail.loc
        .map((part) => String(part))
        .filter((part) => part !== 'body')
        .join('.')
    : ''
  const message = typeof detail.msg === 'string' ? detail.msg : ''

  if (message === 'Field required' && fieldPath) {
    return `缺少必传字段 ${fieldPath}`
  }

  if (fieldPath && message) {
    return `${fieldPath}: ${message}`
  }

  return message || fieldPath || undefined
}
