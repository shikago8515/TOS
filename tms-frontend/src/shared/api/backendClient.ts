import { fallbackAppVersion } from '../version/appVersion'
import { notifyControlPlaneUnauthorized } from './controlPlaneClient'

export interface UploadRequestOptions {
  path: string
  formData: FormData
  onProgress?: (percentage: number) => void
  requireRuntimeVersion?: boolean
  backendTarget?: BackendTarget
  baseUrl?: string
  signal?: AbortSignal
  uploadIdleTimeoutMs?: number
  processingTimeoutMs?: number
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
  signal?: AbortSignal
  idleTimeoutMs?: number
  onProgress?: (percentage: number) => void
}

export interface DownloadRequestOptions {
  method?: 'GET' | 'POST'
  body?: unknown
  signal?: AbortSignal
  idleTimeoutMs?: number
  onProgress?: (percentage: number) => void
}

export interface BackendFileDownloadRequestOptions extends DownloadRequestOptions {
  backendTarget?: BackendTarget
  baseUrl?: string
  fallbackFilename?: string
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
const defaultUploadIdleTimeoutMs = 60_000
const defaultProcessingTimeoutMs = 30 * 60_000
const defaultDownloadIdleTimeoutMs = 60_000
const maximumProgrammaticBlobBytes = 128 * 1024 * 1024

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

function createBackendHttpError(message: string, status: number): Error {
  return attachBackendHttpStatus(new Error(message), status)
}

function attachBackendHttpStatus(error: unknown, status: number): Error {
  const normalizedError = error instanceof Error ? error : new Error(String(error || '请求失败。'))
  const normalizedStatus = Number(status)
  if (Number.isInteger(normalizedStatus) && normalizedStatus >= 100 && normalizedStatus <= 599) {
    ;(normalizedError as Error & { status?: number }).status = normalizedStatus
  }
  return normalizedError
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
    || normalizedPath === '/api/system/config/po-auto-download/template/status'
    || normalizedPath === '/api/system/config/po-auto-download/template/download'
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
    || normalizedPath === '/api/system/config/po-auto-download/template/status'
    || normalizedPath === '/api/system/config/po-auto-download/template/download'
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
  signal,
  uploadIdleTimeoutMs = defaultUploadIdleTimeoutMs,
  processingTimeoutMs = defaultProcessingTimeoutMs,
}: UploadRequestOptions): Promise<TResponse> {
  const baseUrl = explicitBaseUrl || await getBackendBaseUrl(backendTarget, path)
  if (requireRuntimeVersion) {
    await ensureBackendRuntimeVersion(baseUrl)
  }

  if (shouldUseElectronRemoteJsonTransport(baseUrl)) {
    return requestElectronRemoteBackendMultipart<TResponse>({
      path,
      formData,
      onProgress,
      signal,
      uploadIdleTimeoutMs,
      processingTimeoutMs,
    })
  }
  const url = buildBackendUrl(baseUrl, path)

  return new Promise<TResponse>((resolve, reject) => {
    const request = new XMLHttpRequest()
    let settled = false
    let timeoutId: ReturnType<typeof globalThis.setTimeout> | undefined
    let timeoutMessage = ''

    const cleanup = (): void => {
      if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId)
      signal?.removeEventListener('abort', onSignalAbort)
    }
    const finishResolve = (value: TResponse): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const finishReject = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const armTimeout = (timeoutMs: number, message: string): void => {
      if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId)
      timeoutMessage = message
      timeoutId = globalThis.setTimeout(() => request.abort(), normalizeClientTimeout(
        timeoutMs,
        message === '处理超时，请稍后重试。'
          ? defaultProcessingTimeoutMs
          : defaultUploadIdleTimeoutMs,
      ))
    }
    const onSignalAbort = (): void => {
      timeoutMessage = '请求已取消。'
      request.abort()
    }

    if (signal?.aborted) {
      finishReject(new Error('请求已取消。'))
      return
    }

    request.open('POST', url)
    request.withCredentials = true
    signal?.addEventListener('abort', onSignalAbort, { once: true })
    armTimeout(uploadIdleTimeoutMs, '上传超时，请检查网络后重试。')

    request.upload.onprogress = (event) => {
      armTimeout(uploadIdleTimeoutMs, '上传超时，请检查网络后重试。')
      if (event.lengthComputable && onProgress) {
        try {
          onProgress(Math.round((event.loaded / event.total) * 100))
        } catch (_error) {
          // UI 进度回调异常不能中断仍在进行的上传。
        }
      }
    }
    request.upload.onload = () => {
      armTimeout(processingTimeoutMs, '处理超时，请稍后重试。')
    }

    request.onload = () => {
      const text = request.responseText || '{}'

      if (request.status === 401) notifyControlPlaneUnauthorized()
      if (request.status >= 500) {
        dispatchBackendIncident({ method: 'POST', path, status: request.status, kind: 'frontend.backend_5xx' })
      }

      try {
        const data = parseJsonResponse<TResponse>(text, { status: request.status, path })

        if (request.status >= 200 && request.status < 300) {
          finishResolve(data)
        } else {
          finishReject(createBackendHttpError(
            readResponseMessage(data, { status: request.status, path }) || `HTTP ${request.status}`,
            request.status,
          ))
        }
      } catch (error) {
        finishReject(request.status >= 400
          ? attachBackendHttpStatus(error, request.status)
          : error instanceof Error ? error : new Error(backendConnectionErrorMessage))
      }
    }

    request.onerror = () => {
      dispatchBackendIncident({ method: 'POST', path, status: 0, kind: 'frontend.backend_unreachable' })
      finishReject(new Error(backendConnectionErrorMessage))
    }

    request.onabort = () => {
      if (timeoutMessage === '请求已取消。') {
        finishReject(new Error(timeoutMessage))
        return
      }
      dispatchBackendIncident({ method: 'POST', path, status: 0, kind: 'frontend.backend_unreachable' })
      finishReject(new Error(timeoutMessage || '请求已取消。'))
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
  options: DownloadRequestOptions = {},
): Promise<void> {
  const electronRemotePath = await resolveElectronRemoteBackendPath(url)
  if (electronRemotePath) {
    await downloadElectronRemoteBackendFile(electronRemotePath, fallbackFilename, options)
    return
  }

  const fetchAbort = createWebFetchAbortBridge(options.signal, options.idleTimeoutMs)
  const method = options.method || 'GET'
  const requestInit: RequestInit = {
    method,
    credentials: 'include',
    signal: fetchAbort.signal,
  }
  if (options.body !== undefined) {
    requestInit.headers = { 'Content-Type': 'application/json' }
    requestInit.body = JSON.stringify(options.body)
  }
  let response: Response
  try {
    response = await fetch(url, requestInit)
    fetchAbort.clearConnectionTimeout()
  } catch (_error) {
    fetchAbort.cleanup()
    if (options.signal?.aborted) throw new Error('请求已取消。')
    if (fetchAbort.timedOut()) throw new Error('文件下载超时，请检查网络后重试。')
    throw new Error('无法连接安装包下载服务，请确认本地后端已启动，或服务器网络可访问。')
  }

  try {
    if (response.status === 401) notifyControlPlaneUnauthorized()
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw createBackendHttpError(readDownloadResponseMessage(text, {
        status: response.status,
        path: readUrlPath(url),
      }), response.status)
    }

    const blob = await readResponseAsLimitedBlob(
      response,
      options.idleTimeoutMs,
      options.signal,
      options.onProgress,
    )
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
  } catch (error) {
    if (options.signal?.aborted) throw new Error('请求已取消。')
    throw error
  } finally {
    fetchAbort.cleanup()
  }
}

export async function requestBackendFileDownload(
  path: string,
  options: BackendFileDownloadRequestOptions = {},
): Promise<void> {
  const downloadUrl = await buildBackendDownloadUrl(
    path,
    options.backendTarget,
    options.baseUrl,
  )
  await downloadUrlAsFile(
    downloadUrl,
    options.fallbackFilename || 'download',
    options,
  )
}

async function readResponseAsLimitedBlob(
  response: Response,
  idleTimeoutMs = defaultDownloadIdleTimeoutMs,
  signal?: AbortSignal,
  onProgress?: (percentage: number) => void,
): Promise<Blob> {
  const declaredLengthHeader = response.headers?.get?.('content-length')
  const declaredLength = declaredLengthHeader ? Number(declaredLengthHeader) : -1
  if (Number.isFinite(declaredLength) && declaredLength > maximumProgrammaticBlobBytes) {
    throw new Error('文件过大，超过桌面端 128 MiB 的内存读取限制。')
  }
  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase()
  if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
    throw new Error('文件下载失败：服务器返回了登录页或 HTML 错误页。')
  }
  if (!response.body?.getReader) {
    const blob = await response.blob()
    if (blob.size > maximumProgrammaticBlobBytes) {
      throw new Error('文件过大，超过桌面端 128 MiB 的内存读取限制。')
    }
    if (blob.size === 0) throw new Error('文件下载失败：服务器返回的文件内容为空。')
    invokeProgressCallback(onProgress, 100)
    return blob
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let byteLength = 0
  try {
    while (true) {
      if (signal?.aborted) throw new Error('请求已取消。')
      const { done, value } = await readStreamChunkWithTimeout(
        reader,
        normalizeClientTimeout(idleTimeoutMs, defaultDownloadIdleTimeoutMs),
      )
      if (done) break
      if (!value || value.byteLength === 0) continue
      byteLength += value.byteLength
      if (byteLength > maximumProgrammaticBlobBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('文件过大，超过桌面端 128 MiB 的内存读取限制。')
      }
      chunks.push(value)
      if (declaredLength > 0) {
        invokeProgressCallback(onProgress, Math.round((byteLength / declaredLength) * 100))
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (byteLength === 0) throw new Error('文件下载失败：服务器返回的文件内容为空。')
  invokeProgressCallback(onProgress, 100)
  const bytes = new Uint8Array(byteLength)
  let writeOffset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, writeOffset)
    writeOffset += chunk.byteLength
  }
  return new Blob([bytes.buffer], { type: contentType || 'application/octet-stream' })
}

async function readStreamChunkWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timeoutId: ReturnType<typeof globalThis.setTimeout> | undefined
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        timeoutId = globalThis.setTimeout(() => {
          void reader.cancel().catch(() => undefined)
          reject(new Error('文件下载超时，请检查网络后重试。'))
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId)
  }
}

function invokeProgressCallback(
  callback: ((percentage: number) => void) | undefined,
  percentage: number,
): void {
  if (!callback) return
  try {
    callback(Math.min(100, Math.max(0, percentage)))
  } catch (_error) {
    // UI 进度回调异常不能中断文件传输。
  }
}

export async function requestBackendBlob(
  path: string,
  backendTarget: BackendTarget = 'default',
  explicitBaseUrl = '',
  options: BlobRequestOptions = {},
): Promise<Blob> {
  const baseUrl = explicitBaseUrl || await getBackendBaseUrl(backendTarget, path)
  const method = String(options.method || 'GET').toUpperCase()

  if (shouldUseElectronRemoteJsonTransport(baseUrl)) {
    return requestElectronRemoteBackendBlob(path, method, options)
  }

  const fetchAbort = createWebFetchAbortBridge(options.signal, options.idleTimeoutMs)
  const requestOptions: RequestInit = {
    method,
    credentials: 'include',
    signal: fetchAbort.signal,
  }
  if (options.body !== undefined) {
    requestOptions.headers = { 'Content-Type': 'application/json' }
    requestOptions.body = JSON.stringify(options.body)
  }
  let response: Response
  try {
    response = await fetch(buildBackendUrl(baseUrl, path), requestOptions)
    fetchAbort.clearConnectionTimeout()
  } catch (_error) {
    fetchAbort.cleanup()
    if (options.signal?.aborted) throw new Error('请求已取消。')
    if (fetchAbort.timedOut()) throw new Error('文件下载超时，请检查网络后重试。')
    throw new Error(backendConnectionErrorMessage)
  }

  try {
    if (response.status === 401) notifyControlPlaneUnauthorized()
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw createBackendHttpError(readDownloadResponseMessage(text, {
        status: response.status,
        path,
      }), response.status)
    }

    return await readResponseAsLimitedBlob(
      response,
      options.idleTimeoutMs,
      options.signal,
      options.onProgress,
    )
  } catch (error) {
    if (options.signal?.aborted) throw new Error('请求已取消。')
    throw error
  } finally {
    fetchAbort.cleanup()
  }
}

export async function openUrlAsBrowserDownload(
  url: string,
  fallbackFilename = 'download',
): Promise<void> {
  if (!url.trim()) {
    throw new Error('下载地址为空，请刷新页面后重试。')
  }

  if (
    typeof window !== 'undefined'
    && window.electronAPI?.backendFileDownload
    && isPotentialElectronRemoteBackendUrl(url)
  ) {
    try {
      await downloadUrlAsFile(url, fallbackFilename)
    } catch (error) {
      dispatchBackendIncident({
        method: 'GET',
        path: readUrlPath(url),
        status: 0,
        kind: 'frontend.backend_unreachable',
      })
      throw error
    }
    return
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
      credentials: 'include',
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
  if (response.status === 401) notifyControlPlaneUnauthorized()
  const data = parseJsonResponse<TResponse>(text, { status: response.status, path })

  if (!response.ok) {
    if (!suppressIncidentReporting && response.status >= 500) {
      dispatchBackendIncident({ method, path, status: response.status, kind: 'frontend.backend_5xx' })
    }
    throw createBackendHttpError(
      readResponseMessage(data, { status: response.status, path }) || `HTTP ${response.status}`,
      response.status,
    )
  }

  return data
}

async function readConfiguredElectronRemoteBackendUrl(): Promise<string> {
  const getRemoteBackendUrl = window.electronAPI?.getRemoteBackendUrl
  if (!getRemoteBackendUrl) return ''
  const configuredUrl = await getRemoteBackendUrl()
  return String(configuredUrl || '').trim().replace(/\/+$/, '')
}

async function requestElectronRemoteBackendMultipart<TResponse>(input: {
  path: string
  formData: FormData
  onProgress?: (percentage: number) => void
  signal?: AbortSignal
  uploadIdleTimeoutMs: number
  processingTimeoutMs: number
}): Promise<TResponse> {
  const backendMultipartRequest = window.electronAPI?.backendMultipartRequest
  if (!backendMultipartRequest) {
    throw new Error('当前 TOS 桌面端不支持安全的远程文件上传，请更新桌面端后重试。')
  }
  if (input.signal?.aborted) throw new Error('请求已取消。')

  const multipart = createElectronMultipartParts(input.formData)
  const abortBridge = createAbortBridge(input.signal)
  let result: import('../../types/electronApi').ElectronBackendBinaryResponse
  try {
    result = await backendMultipartRequest({
      method: 'POST',
      path: input.path,
      parts: multipart.parts,
      uploadIdleTimeoutMs: input.uploadIdleTimeoutMs,
      processingTimeoutMs: input.processingTimeoutMs,
      abortPromise: abortBridge.promise,
      onProgress: input.onProgress,
    })
  } catch (_error) {
    dispatchBackendIncident({ method: 'POST', path: input.path, status: 0, kind: 'frontend.backend_unreachable' })
    throw new Error(backendConnectionErrorMessage)
  } finally {
    abortBridge.cleanup()
    await multipart.cleanup()
  }

  return parseElectronBinaryJsonResponse<TResponse>(result, 'POST', input.path)
}

async function requestElectronRemoteBackendBlob(
  path: string,
  method: string,
  options: BlobRequestOptions,
): Promise<Blob> {
  const backendBlobRequest = window.electronAPI?.backendBlobRequest
  if (!backendBlobRequest) {
    throw new Error('当前 TOS 桌面端不支持安全的远程文件读取，请更新桌面端后重试。')
  }
  if (method !== 'GET') {
    throw new Error('TOS 桌面端远程文件接口仅支持 GET 请求。')
  }
  if (options.signal?.aborted) throw new Error('请求已取消。')

  const abortBridge = createAbortBridge(options.signal)
  let result: import('../../types/electronApi').ElectronBackendBinaryResponse
  try {
    result = await backendBlobRequest({
      method: 'GET',
      path,
      body: options.body,
      idleTimeoutMs: options.idleTimeoutMs,
      abortPromise: abortBridge.promise,
      onProgress: options.onProgress,
    })
  } catch (_error) {
    dispatchBackendIncident({ method, path, status: 0, kind: 'frontend.backend_unreachable' })
    throw new Error(backendConnectionErrorMessage)
  } finally {
    abortBridge.cleanup()
  }

  assertElectronBinaryResponse(result, method, path)
  if (!(result.body instanceof ArrayBuffer)) {
    throw new Error('远程 TOS 后端返回了无效的文件内容。')
  }
  return new Blob([result.body], {
    type: String(result.headers?.['content-type'] || 'application/octet-stream'),
  })
}

async function downloadElectronRemoteBackendFile(
  path: string,
  fallbackFilename: string,
  options: DownloadRequestOptions,
): Promise<void> {
  const backendFileDownload = window.electronAPI?.backendFileDownload
  if (!backendFileDownload) {
    throw new Error('当前 TOS 桌面端不支持安全的远程文件下载，请更新桌面端后重试。')
  }
  if (options.signal?.aborted) throw new Error('请求已取消。')

  const abortBridge = createAbortBridge(options.signal)
  let result: import('../../types/electronApi').ElectronBackendBinaryResponse
  try {
    result = await backendFileDownload({
      method: options.method || 'GET',
      path,
      body: options.body,
      fallbackFilename,
      idleTimeoutMs: options.idleTimeoutMs,
      abortPromise: abortBridge.promise,
      onProgress: options.onProgress,
    })
  } catch (_error) {
    dispatchBackendIncident({ method: options.method || 'GET', path, status: 0, kind: 'frontend.backend_unreachable' })
    throw new Error(backendConnectionErrorMessage)
  } finally {
    abortBridge.cleanup()
  }

  assertElectronBinaryResponse(result, options.method || 'GET', path, true)
}

function createElectronMultipartParts(formData: FormData): {
  parts: import('../../types/electronApi').ElectronBackendMultipartPart[]
  cleanup(): Promise<void>
} {
  const parts: import('../../types/electronApi').ElectronBackendMultipartPart[] = []
  const readers: Array<ReadableStreamDefaultReader<Uint8Array>> = []
  let fileIndex = 0

  formData.forEach((value, name) => {
    if (typeof value === 'string') {
      parts.push({ kind: 'field', name, value })
      return
    }

    const reader = value.stream().getReader()
    readers.push(reader)
    let pendingChunk: Uint8Array | null = null
    let pendingOffset = 0
    let streamEnded = false
    const currentFileIndex = fileIndex
    fileIndex += 1

    parts.push({
      kind: 'file',
      name,
      fileIndex: currentFileIndex,
      filename: value.name || 'blob',
      contentType: value.type || 'application/octet-stream',
      size: value.size,
      async readChunk(maximumBytes = 2 * 1024 * 1024): Promise<ArrayBuffer | null> {
        if (streamEnded) return null
        const normalizedMaximum = Math.min(Math.max(Math.trunc(maximumBytes), 1), 2 * 1024 * 1024)
        if (!pendingChunk || pendingOffset >= pendingChunk.byteLength) {
          const next = await reader.read()
          if (next.done) {
            streamEnded = true
            reader.releaseLock()
            return null
          }
          pendingChunk = next.value
          pendingOffset = 0
        }
        const end = Math.min(pendingOffset + normalizedMaximum, pendingChunk.byteLength)
        const chunk = pendingChunk.subarray(pendingOffset, end)
        pendingOffset = end
        const transferableChunk = new Uint8Array(chunk.byteLength)
        transferableChunk.set(chunk)
        return transferableChunk.buffer
      },
    })
  })

  return {
    parts,
    async cleanup(): Promise<void> {
      await Promise.all(readers.map(async (reader) => {
        try {
          await reader.cancel()
        } catch (_error) {
          // 已读完的 File stream 会自动释放 reader。
        }
        try {
          reader.releaseLock()
        } catch (_error) {
          // 已释放的 reader 无需再次处理。
        }
      }))
    },
  }
}

function parseElectronBinaryJsonResponse<TResponse>(
  result: import('../../types/electronApi').ElectronBackendBinaryResponse,
  method: string,
  path: string,
): TResponse {
  assertElectronBinaryResponse(result, method, path)
  return parseJsonResponse<TResponse>(String(result.bodyText || ''), {
    status: result.status,
    path,
  })
}

function assertElectronBinaryResponse(
  result: import('../../types/electronApi').ElectronBackendBinaryResponse,
  method: string,
  path: string,
  isFileDownload = false,
): void {
  if (!result || typeof result !== 'object') {
    throw new Error('远程 TOS 后端返回了无效的桌面传输响应。')
  }
  if (result.status === 401) notifyControlPlaneUnauthorized()
  if (result.status === 0 || result.errorCode) {
    if (result.errorCode !== 'BACKEND_REQUEST_ABORTED') {
      dispatchBackendIncident({ method, path, status: 0, kind: 'frontend.backend_unreachable' })
    }
    throw new Error(readElectronTransportError(result))
  }
  if (!result.ok) {
    if (result.status >= 500) {
      dispatchBackendIncident({ method, path, status: result.status, kind: 'frontend.backend_5xx' })
    }
    if (isFileDownload) {
      throw createBackendHttpError(readDownloadResponseMessage(String(result.bodyText || ''), {
        status: result.status,
        path,
      }), result.status)
    }
    const errorPayload = parseJsonResponse<unknown>(String(result.bodyText || ''), {
      status: result.status,
      path,
    })
    throw createBackendHttpError(
      readResponseMessage(errorPayload, { status: result.status, path }) || `HTTP ${result.status}`,
      result.status,
    )
  }
}

function readElectronTransportError(
  result: import('../../types/electronApi').ElectronBackendBinaryResponse,
): string {
  switch (result.errorCode) {
    case 'BACKEND_REQUEST_ABORTED':
      return '请求已取消。'
    case 'BACKEND_UPLOAD_TIMEOUT':
    case 'BACKEND_STREAM_TIMEOUT':
      return '上传超时，请检查网络后重试。'
    case 'BACKEND_PROCESSING_TIMEOUT':
      return '处理超时，请稍后重试。'
    case 'BACKEND_DOWNLOAD_TIMEOUT':
      return '文件下载超时，请检查网络后重试。'
    case 'BACKEND_EMPTY_RESPONSE':
      return '文件下载失败：服务器返回的文件内容为空。'
    case 'BACKEND_UNEXPECTED_HTML':
      return '文件下载失败：服务器返回了登录页或 HTML 错误页。'
    case 'BACKEND_RESPONSE_TOO_LARGE':
      return '文件过大，超过桌面端 128 MiB 的内存读取限制。'
    default:
      return result.message || backendConnectionErrorMessage
  }
}

function createAbortBridge(signal?: AbortSignal): {
  promise?: Promise<void>
  cleanup(): void
} {
  if (!signal) return { cleanup: () => undefined }
  let listener: (() => void) | undefined
  const promise = new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    listener = resolve
    signal.addEventListener('abort', listener, { once: true })
  })
  return {
    promise,
    cleanup(): void {
      if (listener) signal.removeEventListener('abort', listener)
    },
  }
}

function createWebFetchAbortBridge(
  sourceSignal?: AbortSignal,
  idleTimeoutMs = defaultDownloadIdleTimeoutMs,
): {
  signal: AbortSignal
  clearConnectionTimeout(): void
  cleanup(): void
  timedOut(): boolean
} {
  const controller = new AbortController()
  let timeoutReached = false
  const onSourceAbort = (): void => controller.abort()
  if (sourceSignal?.aborted) {
    controller.abort()
  } else {
    sourceSignal?.addEventListener('abort', onSourceAbort, { once: true })
  }
  const timeoutId = globalThis.setTimeout(() => {
    timeoutReached = true
    controller.abort()
  }, normalizeClientTimeout(idleTimeoutMs, defaultDownloadIdleTimeoutMs))
  return {
    signal: controller.signal,
    clearConnectionTimeout(): void {
      globalThis.clearTimeout(timeoutId)
    },
    cleanup(): void {
      globalThis.clearTimeout(timeoutId)
      sourceSignal?.removeEventListener('abort', onSourceAbort)
    },
    timedOut(): boolean {
      return timeoutReached
    },
  }
}

async function resolveElectronRemoteBackendPath(url: string): Promise<string | null> {
  if (!window.electronAPI) return null
  const normalizedUrl = String(url || '').trim()
  if (!normalizedUrl) throw new Error('下载地址为空，请刷新页面后重试。')

  const relativePrefix = '/tos/desktop-api/api/'
  if (normalizedUrl.startsWith(relativePrefix)) {
    return `/api/${normalizedUrl.slice(relativePrefix.length)}`
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(normalizedUrl)
  } catch (_error) {
    return null
  }
  if (isLoopbackBackendHostname(parsedUrl.hostname)) return null
  if (
    parsedUrl.protocol !== 'https:'
    || parsedUrl.username
    || parsedUrl.password
    || parsedUrl.hash
    || !parsedUrl.pathname.startsWith(relativePrefix)
  ) {
    throw new Error('TOS 桌面端远程文件下载必须使用无凭据、无片段的 HTTPS /tos/desktop-api 地址。')
  }
  return `/api/${parsedUrl.pathname.slice(relativePrefix.length)}${parsedUrl.search}`
}

function isPotentialElectronRemoteBackendUrl(url: string): boolean {
  const normalizedUrl = String(url || '').trim()
  if (normalizedUrl.startsWith('/tos/desktop-api/api/')) return true
  try {
    const parsedUrl = new URL(normalizedUrl)
    return !isLoopbackBackendHostname(parsedUrl.hostname)
      && parsedUrl.pathname.startsWith('/tos/desktop-api/api/')
  } catch (_error) {
    return false
  }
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

  if (result.status === 401) {
    notifyControlPlaneUnauthorized()
  }
  const data = parseJsonResponse<TResponse>(String(result.bodyText || ''), {
    status: result.status,
    path,
  })
  if (!result.ok) {
    if (!suppressIncidentReporting && result.status >= 500) {
      dispatchBackendIncident({ method, path, status: result.status, kind: 'frontend.backend_5xx' })
    }
    throw createBackendHttpError(
      readResponseMessage(data, { status: result.status, path }) || `HTTP ${result.status}`,
      result.status,
    )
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

function normalizeClientTimeout(value: number | undefined, maximum: number): number {
  const candidate = Number(value)
  return Number.isFinite(candidate)
    ? Math.min(Math.max(Math.trunc(candidate), 1), maximum)
    : maximum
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
    throw attachBackendHttpStatus(
      new Error(buildNonJsonResponseMessage({ ...context, preview: text })),
      Number(context.status),
    )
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
    if (shouldUseElectronRemoteJsonTransport(baseUrl)) {
      const payload = await requestElectronRemoteBackendJson<{ version?: unknown }>({
        method: 'GET',
        path: runtimeVersionPath,
        timeoutMs: 20_000,
        suppressIncidentReporting: true,
      })
      return typeof payload.version === 'string'
        ? normalizeVersion(payload.version)
        : undefined
    }
    response = await fetch(buildBackendUrl(baseUrl, runtimeVersionPath), {
      method: 'GET',
      credentials: 'include',
    })
  } catch (_error) {
    throw new Error(backendConnectionErrorMessage)
  }

  if (!response.ok) {
    if (response.status === 401) notifyControlPlaneUnauthorized()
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
