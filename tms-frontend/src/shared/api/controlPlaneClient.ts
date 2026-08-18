export interface ControlPlaneRequestOptions {
  method?: string
  path: string
  body?: unknown
  timeoutMs?: number
  suppressUnauthorized?: boolean
  skipCsrf?: boolean
}

export interface ControlPlaneBlobUploadOptions {
  path: string
  blob: Blob
  timeoutMs?: number
  onProgress?: (percentage: number) => void
}

export interface ControlPlaneBlobRequestOptions {
  path: string
  timeoutMs?: number
}

export interface IdentityProblemDetails {
  code?: string
  errorCode?: string
  detail?: string
  fieldErrors?: Record<string, string>
  message?: string
  title?: string
  traceId?: string
}

export class ControlPlaneHttpError extends Error {
  readonly status: number
  readonly code: string
  readonly fieldErrors: Record<string, string>
  readonly traceId: string

  constructor(
    message: string,
    options: {
      status?: number
      code?: string
      fieldErrors?: Record<string, string>
      traceId?: string
      cause?: unknown
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'ControlPlaneHttpError'
    this.status = options.status ?? 0
    this.code = options.code ?? ''
    this.fieldErrors = options.fieldErrors ?? {}
    this.traceId = options.traceId ?? ''
  }
}

type UnauthorizedHandler = () => void | Promise<void>

const DEFAULT_IDENTITY_API_URL = 'http://127.0.0.1:8080'
const LOCAL_IDENTITY_API_PROXY = '/identity-api'
const DEFAULT_TIMEOUT_MS = 20_000
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

let csrfToken = ''
let csrfCookieSnapshot = ''
let csrfRequest: Promise<string> | null = null
let unauthorizedHandler: UnauthorizedHandler | null = null

export function setControlPlaneUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler
}

export function notifyControlPlaneUnauthorized(): void {
  void clearControlPlaneSession().catch(() => undefined)
  if (unauthorizedHandler) {
    void Promise.resolve(unauthorizedHandler())
  }
}

export async function clearControlPlaneSession(): Promise<void> {
  csrfToken = ''
  csrfCookieSnapshot = ''
  csrfRequest = null
  expireBrowserCsrfCookie()
  const clearIdentitySession = typeof window !== 'undefined'
    ? window.electronAPI?.clearIdentitySession
    : undefined
  if (!clearIdentitySession) {
    return
  }

  let result: Awaited<ReturnType<typeof clearIdentitySession>>
  try {
    result = await clearIdentitySession()
  } catch (error) {
    throw new ControlPlaneHttpError('无法清除桌面端登录状态。', {
      code: 'IDENTITY_SESSION_CLEAR_FAILED',
      cause: error,
    })
  }

  if (!result?.success) {
    throw new ControlPlaneHttpError('无法清除桌面端登录状态。', {
      code: typeof result?.errorCode === 'string' && result.errorCode.trim()
        ? result.errorCode.trim()
        : 'IDENTITY_SESSION_CLEAR_FAILED',
    })
  }
}

export function resolveIdentityApiBase(): string {
  const configuredUrl = String(import.meta.env.VITE_IDENTITY_API_URL || '').trim()
  if (configuredUrl) {
    return normalizeIdentityApiBase(configuredUrl)
  }

  if (typeof window !== 'undefined' && window.location?.pathname?.startsWith('/tos')) {
    return '/tos/identity-api'
  }

  if (typeof window !== 'undefined' && window.location?.port === '5174') {
    return LOCAL_IDENTITY_API_PROXY
  }

  return DEFAULT_IDENTITY_API_URL
}

export function normalizeIdentityApiBase(value: string): string {
  const normalized = value.trim().replace(/\/+$/, '')
  if (!normalized) {
    throw new ControlPlaneHttpError('账号服务地址不能为空。', { code: 'IDENTITY_API_URL_EMPTY' })
  }

  if (normalized.startsWith('/')) {
    if (normalized.startsWith('//')) {
      throw new ControlPlaneHttpError('账号服务地址必须使用站内路径或 HTTPS。', {
        code: 'IDENTITY_API_URL_INVALID',
      })
    }
    return normalized
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(normalized)
  } catch (error) {
    throw new ControlPlaneHttpError('账号服务地址格式无效。', {
      code: 'IDENTITY_API_URL_INVALID',
      cause: error,
    })
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new ControlPlaneHttpError('账号服务地址不能包含用户名或密码。', {
      code: 'IDENTITY_API_URL_CREDENTIALS',
    })
  }

  if (parsedUrl.protocol === 'https:') {
    return parsedUrl.toString().replace(/\/$/, '')
  }

  if (parsedUrl.protocol === 'http:' && isLoopbackHostname(parsedUrl.hostname)) {
    return parsedUrl.toString().replace(/\/$/, '')
  }

  throw new ControlPlaneHttpError('非本机账号服务必须使用 HTTPS。', {
    code: 'IDENTITY_API_HTTPS_REQUIRED',
  })
}

export function buildControlPlaneUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${resolveIdentityApiBase()}${normalizedPath}`
}

export async function initializeControlPlaneCsrf(force = false): Promise<string> {
  if (force) {
    csrfToken = ''
    csrfCookieSnapshot = ''
    expireBrowserCsrfCookie()
  } else if (csrfToken && readBrowserCsrfCookie() !== csrfCookieSnapshot) {
    // 其他标签页登录、退出或强制刷新令牌后会替换同源 CSRF Cookie。
    // 在真正发送写请求前发现变化并重新协商，避免先产生一次可预防的 403。
    csrfToken = ''
  }
  if (csrfToken && !force) {
    return csrfToken
  }
  if (csrfRequest && !force) {
    return csrfRequest
  }

  csrfRequest = (async () => {
    const response = await performFetch('/api/v1/auth/csrf', {
      method: 'GET',
      timeoutMs: DEFAULT_TIMEOUT_MS,
      suppressUnauthorized: true,
      skipCsrf: true,
    })
    const payload = await parseResponsePayload(response)
    csrfToken = readCsrfToken(response, payload, true)
    csrfCookieSnapshot = readBrowserCsrfCookie()
    return csrfToken
  })()

  try {
    return await csrfRequest
  } finally {
    csrfRequest = null
  }
}

export async function requestControlPlaneJson<TResponse>({
  method = 'GET',
  path,
  body,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  suppressUnauthorized = false,
  skipCsrf = false,
}: ControlPlaneRequestOptions): Promise<TResponse> {
  const normalizedMethod = method.toUpperCase()
  if (WRITE_METHODS.has(normalizedMethod) && !skipCsrf) {
    await initializeControlPlaneCsrf()
  }

  const send = async (): Promise<{ response: Response; payload: unknown }> => {
    const response = await performFetch(path, {
      method: normalizedMethod,
      body,
      timeoutMs,
      suppressUnauthorized,
      skipCsrf,
    })
    const payload = await parseResponsePayload(response)
    const responseCsrfToken = readCsrfToken(response, payload, false)
    if (responseCsrfToken) {
      csrfToken = responseCsrfToken
    }
    return { response, payload }
  }

  let { response, payload } = await send()

  if (!response.ok) {
    const initialProblem = normalizeProblemDetails(payload)
    const canRetryCsrf = WRITE_METHODS.has(normalizedMethod)
      && !skipCsrf
      && response.status === 403
      && initialProblem.code === 'CSRF_TOKEN_INVALID'
    if (canRetryCsrf) {
      await initializeControlPlaneCsrf(true)
      ;({ response, payload } = await send())
    }
  }

  if (!response.ok) {
    const problem = normalizeProblemDetails(payload)
    if (response.status === 401) {
      if (suppressUnauthorized) {
        void clearControlPlaneSession().catch(() => undefined)
      } else {
        notifyControlPlaneUnauthorized()
      }
    }
    throw new ControlPlaneHttpError(readHttpErrorMessage(response.status, problem), {
      status: response.status,
      code: problem.code,
      fieldErrors: problem.fieldErrors,
      traceId: problem.traceId,
    })
  }

  return payload as TResponse
}

/**
 * 读取身份服务的受保护二进制资源。Electron 下仍通过主进程白名单传输，
 * renderer 不会获得会话令牌，也不能请求任意文件地址。
 */
export async function requestControlPlaneBlob({
  path,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: ControlPlaneBlobRequestOptions): Promise<Blob | null> {
  const response = await performBinaryFetch(path, {
    method: 'GET',
    timeoutMs,
    responseType: 'base64',
  })
  await assertBinaryResponseOk(response)
  if (response.status === 204) return null
  return response.blob()
}

/** 上传受保护二进制资源，进度回调在浏览器与 Electron 中保持同一契约。 */
export async function uploadControlPlaneBlob({
  path,
  blob,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onProgress,
}: ControlPlaneBlobUploadOptions): Promise<void> {
  await initializeControlPlaneCsrf()
  onProgress?.(0)

  const send = () => performBinaryFetch(path, {
    method: 'PUT',
    blob,
    timeoutMs,
    responseType: 'text',
  })

  let response = await send()
  if (!response.ok) {
    const payload = await parseResponsePayload(response)
    const problem = normalizeProblemDetails(payload)
    if (response.status === 403 && problem.code === 'CSRF_TOKEN_INVALID') {
      await initializeControlPlaneCsrf(true)
      response = await send()
    } else {
      throwControlPlaneResponse(response.status, problem)
    }
  }

  if (!response.ok) {
    const payload = await parseResponsePayload(response)
    throwControlPlaneResponse(response.status, normalizeProblemDetails(payload))
  }
  onProgress?.(100)
}

async function performBinaryFetch(
  path: string,
  options: {
    method: 'GET' | 'PUT'
    blob?: Blob
    timeoutMs: number
    responseType: 'text' | 'base64'
  },
): Promise<Response> {
  const identityRequest = typeof window !== 'undefined'
    ? window.electronAPI?.identityRequest
    : undefined
  if (identityRequest) {
    let result
    try {
      result = await identityRequest({
        method: options.method,
        path,
        bodyBase64: options.blob ? await blobToBase64(options.blob) : undefined,
        contentType: options.blob?.type,
        responseType: options.responseType,
        timeoutMs: options.timeoutMs,
      })
    } catch (error) {
      throw new ControlPlaneHttpError('无法连接账号服务，请检查网络后重试。', {
        code: 'IDENTITY_API_UNAVAILABLE',
        cause: error,
      })
    }
    if (!result || result.status === 0 || result.errorCode) {
      throw new ControlPlaneHttpError(result?.message || '桌面端头像传输失败，请稍后重试。', {
        code: result?.errorCode || 'IDENTITY_TRANSPORT_FAILED',
      })
    }
    const headers = new Headers(result.headers || {})
    const body = result.bodyBase64
      ? base64ToArrayBuffer(result.bodyBase64)
      : result.bodyText || null
    return new Response(body, {
      status: result.status,
      statusText: result.statusText,
      headers,
    })
  }

  const headers: Record<string, string> = {
    Accept: options.responseType === 'base64' ? 'image/*' : 'application/json',
  }
  if (options.blob) headers['Content-Type'] = options.blob.type
  if (WRITE_METHODS.has(options.method) && csrfToken) headers['X-XSRF-TOKEN'] = csrfToken

  const controller = new AbortController()
  const timeoutId = globalThis.setTimeout(() => controller.abort(), options.timeoutMs)
  try {
    return await fetch(buildControlPlaneUrl(path), {
      method: options.method,
      credentials: 'include',
      headers,
      body: options.blob,
      signal: controller.signal,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ControlPlaneHttpError('账号服务响应超时，请稍后重试。', {
        code: 'IDENTITY_API_TIMEOUT',
        cause: error,
      })
    }
    throw new ControlPlaneHttpError('无法连接账号服务，请检查网络后重试。', {
      code: 'IDENTITY_API_UNAVAILABLE',
      cause: error,
    })
  } finally {
    globalThis.clearTimeout(timeoutId)
  }
}

async function assertBinaryResponseOk(response: Response): Promise<void> {
  if (response.ok) return
  const payload = await parseResponsePayload(response)
  throwControlPlaneResponse(response.status, normalizeProblemDetails(payload))
}

function throwControlPlaneResponse(
  status: number,
  problem: Required<IdentityProblemDetails>,
): never {
  if (status === 401) notifyControlPlaneUnauthorized()
  throw new ControlPlaneHttpError(readHttpErrorMessage(status, problem), {
    status,
    code: problem.code,
    fieldErrors: problem.fieldErrors,
    traceId: problem.traceId,
  })
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunkSize = 32_768
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return globalThis.btoa(binary)
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = globalThis.atob(base64)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return buffer
}

async function performFetch(
  path: string,
  options: {
    method: string
    body?: unknown
    timeoutMs: number
    suppressUnauthorized: boolean
    skipCsrf: boolean
  },
): Promise<Response> {
  const identityRequest = typeof window !== 'undefined'
    ? window.electronAPI?.identityRequest
    : undefined
  if (identityRequest) {
    return performElectronIdentityRequest(identityRequest, path, options)
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (WRITE_METHODS.has(options.method) && !options.skipCsrf && csrfToken) {
    headers['X-XSRF-TOKEN'] = csrfToken
  }

  const controller = new AbortController()
  const timeoutId = globalThis.setTimeout(() => controller.abort(), options.timeoutMs)

  try {
    return await fetch(buildControlPlaneUrl(path), {
      method: options.method,
      credentials: 'include',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    })
  } catch (error) {
    if (error instanceof ControlPlaneHttpError) {
      throw error
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ControlPlaneHttpError('账号服务响应超时，请稍后重试。', {
        code: 'IDENTITY_API_TIMEOUT',
        cause: error,
      })
    }
    throw new ControlPlaneHttpError('无法连接账号服务，请检查网络后重试。', {
      code: 'IDENTITY_API_UNAVAILABLE',
      cause: error,
    })
  } finally {
    globalThis.clearTimeout(timeoutId)
  }
}

async function performElectronIdentityRequest(
  identityRequest: NonNullable<Window['electronAPI']>['identityRequest'],
  path: string,
  options: {
    method: string
    body?: unknown
    timeoutMs: number
    suppressUnauthorized: boolean
    skipCsrf: boolean
  },
): Promise<Response> {
  if (!identityRequest) {
    throw new ControlPlaneHttpError('Electron identity transport is unavailable.', {
      code: 'IDENTITY_TRANSPORT_UNAVAILABLE',
    })
  }

  let result
  try {
    result = await identityRequest({
      method: normalizeElectronMethod(options.method),
      path,
      body: options.body,
      timeoutMs: options.timeoutMs,
    })
  } catch (error) {
    throw new ControlPlaneHttpError('无法连接账号服务，请检查网络后重试。', {
      code: 'IDENTITY_API_UNAVAILABLE',
      cause: error,
    })
  }

  if (!result || typeof result !== 'object') {
    throw new ControlPlaneHttpError('账号服务返回了无效响应。', {
      code: 'IDENTITY_TRANSPORT_INVALID_RESPONSE',
    })
  }
  if (result.status === 0 || result.errorCode) {
    throw new ControlPlaneHttpError(
      result.message || '无法连接账号服务，请检查桌面端配置后重试。',
      {
        code: result.errorCode || 'IDENTITY_TRANSPORT_FAILED',
      },
    )
  }

  const normalizedHeaders = Object.fromEntries(
    Object.entries(result.headers || {}).map(([name, value]) => [name.toLowerCase(), String(value)]),
  )
  return {
    ok: Boolean(result.ok),
    status: Number(result.status),
    statusText: String(result.statusText || ''),
    headers: {
      get: (name: string) => normalizedHeaders[name.toLowerCase()] ?? null,
    },
    text: async () => String(result.bodyText || ''),
  } as Response
}

function normalizeElectronMethod(method: string): 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' {
  const normalized = method.toUpperCase()
  if (normalized === 'POST' || normalized === 'PUT' || normalized === 'PATCH' || normalized === 'DELETE') {
    return normalized
  }
  return 'GET'
}

async function parseResponsePayload(response: Response): Promise<unknown> {
  if (response.status === 204) {
    return undefined
  }

  const text = await response.text()
  if (!text.trim()) {
    return undefined
  }

  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('json')) {
    try {
      return JSON.parse(text) as unknown
    } catch (_error) {
      return { message: text }
    }
  }
  return { message: text }
}

function normalizeProblemDetails(payload: unknown): Required<IdentityProblemDetails> {
  const value = payload && typeof payload === 'object'
    ? payload as IdentityProblemDetails
    : {}
  return {
    code: typeof value.errorCode === 'string'
      ? value.errorCode
      : typeof value.code === 'string'
        ? value.code
        : '',
    errorCode: typeof value.errorCode === 'string' ? value.errorCode : '',
    detail: typeof value.detail === 'string' ? value.detail : '',
    fieldErrors: value.fieldErrors && typeof value.fieldErrors === 'object' ? value.fieldErrors : {},
    message: typeof value.message === 'string' ? value.message : '',
    title: typeof value.title === 'string' ? value.title : '',
    traceId: typeof value.traceId === 'string' ? value.traceId : '',
  }
}

function readHttpErrorMessage(status: number, problem: Required<IdentityProblemDetails>): string {
  const serverMessage = problem.detail || problem.message || problem.title
  if (serverMessage) {
    return serverMessage
  }
  if (status === 401) {
    return '登录状态已失效，请重新登录。'
  }
  if (status === 403) {
    return '您没有权限执行此操作。'
  }
  if (status >= 500) {
    return '账号服务暂时不可用，请稍后重试。'
  }
  return `账号服务请求失败（HTTP ${status}）。`
}

function readCsrfToken(response: Response, payload: unknown, allowPayload: boolean): string {
  const headerToken = response.headers.get('x-xsrf-token') || response.headers.get('x-csrf-token')
  if (headerToken?.trim()) {
    return headerToken.trim()
  }

  if (allowPayload && payload && typeof payload === 'object') {
    const value = payload as { token?: unknown; csrfToken?: unknown }
    const payloadToken = typeof value.token === 'string'
      ? value.token
      : typeof value.csrfToken === 'string'
        ? value.csrfToken
        : ''
    if (payloadToken.trim()) {
      return payloadToken.trim()
    }
  }

  // Spring's CSRF endpoint returns the request token expected in the header. The cookie may
  // contain the repository's raw token, so an unrelated response must never replace this value.
  return ''
}

/**
 * 浏览器可能同时保留历史 CSRF Cookie 与新的请求令牌。强制刷新前先清除当前站点 Cookie，
 * 让 Spring 重新签发一对匹配的 Cookie/请求头令牌；Electron 使用内存 Bearer，不触碰页面 Cookie。
 */
function expireBrowserCsrfCookie(): void {
  if (typeof document === 'undefined') return
  const electronIdentityRequest = typeof window !== 'undefined'
    ? window.electronAPI?.identityRequest
    : undefined
  if (electronIdentityRequest) return
  document.cookie = 'XSRF-TOKEN=; Max-Age=0; Path=/; SameSite=Lax'
}

/** 记录当前同源 CSRF Cookie，仅用于判断其他标签页是否已经轮换令牌。 */
function readBrowserCsrfCookie(): string {
  if (typeof document === 'undefined') return ''
  const electronIdentityRequest = typeof window !== 'undefined'
    ? window.electronAPI?.identityRequest
    : undefined
  if (electronIdentityRequest) return ''

  const prefix = 'XSRF-TOKEN='
  const item = document.cookie
    .split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(prefix))
  return item ? item.slice(prefix.length) : ''
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}
