import { fallbackAppVersion } from '../version/appVersion'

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
const remoteBackendUrl = 'http://218.240.184.58/tos/desktop-api'

let backendStartPromise: Promise<string | undefined> | null = null

export async function getBackendBaseUrl(
  backendTarget: BackendTarget = 'default',
  path = '',
): Promise<string> {
  if (backendTarget === 'remote') {
    return readRemoteBrowserBackendUrl(path)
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
    return readRemoteBrowserBackendUrl(path)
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

function isLoopbackBackendHostname(value: string): boolean {
  const hostname = String(value || '').trim().toLowerCase()
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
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
}: JsonRequestOptions): Promise<TResponse> {
  const baseUrl = explicitBaseUrl || await getBackendBaseUrl(backendTarget, path)
  if (requireRuntimeVersion) {
    await ensureBackendRuntimeVersion(baseUrl)
  }
  const headers: Record<string, string> = {}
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
    throw new Error(backendConnectionErrorMessage)
  } finally {
    if (timeoutId !== undefined) {
      globalThis.clearTimeout(timeoutId)
    }
  }
  const text = await response.text()
  const data = parseJsonResponse<TResponse>(text, { status: response.status, path })

  if (!response.ok) {
    throw new Error(readResponseMessage(data, { status: response.status, path }) || `HTTP ${response.status}`)
  }

  return data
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
