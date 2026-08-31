import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'

import type { Plugin } from 'vite'


export const localRunMonitorGatewayPrefix = '/api/admin/run-observer/monitor'
export const localRunMonitorGatewayProxyPattern = (
  '^/api/admin/run-observer/monitor(?:/|$)'
)
export const localRunMonitorFrontendOrigin = 'http://127.0.0.1:5174'

const localIdentityOrigin = 'http://127.0.0.1:8080'
const localBackendOrigin = 'http://127.0.0.1:8000'
const localGatewaySecretName = 'TOS_IDENTITY_GATEWAY_SECRET'
const proxySecretDerivationLabel = 'tos-local-run-monitor-proxy-v1'
const maximumOriginalUriLength = 4_096
const authenticatedRequestMarker = Symbol('tos.localRunMonitorGatewayAuthenticated')

const trustedIdentityHeaders = [
  'x-tos-user-id',
  'x-tos-tenant-id',
  'x-tos-username',
  'x-tos-roles',
  'x-tos-permissions',
  'x-tos-workspace-codes',
] as const

type GatewayRequest = IncomingMessage & {
  [authenticatedRequestMarker]?: boolean
}

type NextFunction = (error?: unknown) => void

export interface LocalRunMonitorGatewayOptions {
  gatewaySecret: string
  identityOrigin?: string
  allowedBrowserOrigin?: string
  fetchImpl?: typeof fetch
}

export function isLocalRunMonitorGatewayPath(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  let pathname: string
  try {
    pathname = new URL(rawUrl, 'http://127.0.0.1').pathname
  } catch {
    return false
  }
  return pathname === localRunMonitorGatewayPrefix
    || pathname.startsWith(`${localRunMonitorGatewayPrefix}/`)
}

export function deriveLocalRunMonitorProxySecret(gatewaySecret: string): string {
  const normalizedSecret = String(gatewaySecret || '').trim()
  if (normalizedSecret.length < 32) return ''
  return createHmac('sha256', normalizedSecret)
    .update(proxySecretDerivationLabel, 'utf8')
    .digest('hex')
}

export function stripUntrustedIdentityHeaders(headers: IncomingHttpHeaders): void {
  for (const name of Object.keys(headers)) {
    const normalizedName = name.toLowerCase()
    if (
      normalizedName.startsWith('x-tos-')
      || normalizedName === 'remote-user'
      || normalizedName === 'x-forwarded-user'
      || normalizedName === 'authorization'
      || normalizedName === 'cookie'
    ) {
      delete headers[name]
    }
  }
}

export function isAuthenticatedLocalRunMonitorRequest(request: IncomingMessage): boolean {
  return (request as GatewayRequest)[authenticatedRequestMarker] === true
}

export function readLocalIdentityGatewaySecret(repoRoot: string): string {
  const environmentPath = join(repoRoot, 'tms-identity-service', '.env')
  let source: string
  try {
    source = readFileSync(environmentPath, 'utf8')
  } catch {
    return ''
  }

  const values = new Map<string, string>()
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('!')) continue
    const match = /^([^=:\s]+)\s*[=:]\s*(.*)$/.exec(line)
    if (!match?.[1] || values.has(match[1])) return ''
    values.set(match[1], String(match[2] || '').trim())
  }
  const gatewaySecret = String(values.get(localGatewaySecretName) || '').trim()
  return gatewaySecret.length >= 32 ? gatewaySecret : ''
}

export function createLocalRunMonitorIdentityGateway(
  options: LocalRunMonitorGatewayOptions,
): Plugin {
  const identityOrigin = String(options.identityOrigin || localIdentityOrigin).replace(/\/$/, '')
  const allowedBrowserOrigin = String(
    options.allowedBrowserOrigin || localRunMonitorFrontendOrigin,
  ).replace(/\/$/, '')
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const gatewaySecret = String(options.gatewaySecret || '').trim()
  const proxySecret = deriveLocalRunMonitorProxySecret(gatewaySecret)

  return {
    name: 'tos-local-run-monitor-identity-gateway',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (!isLocalRunMonitorGatewayPath(request.url)) {
          next()
          return
        }
        await authorizeRunMonitorRequest({
          request,
          response,
          next,
          identityOrigin,
          allowedBrowserOrigin,
          gatewaySecret,
          proxySecret,
          fetchImpl,
        })
      })
    },
  }
}

interface AuthorizeRequestInput {
  request: IncomingMessage
  response: ServerResponse
  next: NextFunction
  identityOrigin: string
  allowedBrowserOrigin: string
  gatewaySecret: string
  proxySecret: string
  fetchImpl: typeof fetch
}

async function authorizeRunMonitorRequest(input: AuthorizeRequestInput): Promise<void> {
  const originalCookie = readHeaderValue(input.request.headers.cookie)
  stripUntrustedIdentityHeaders(input.request.headers)

  if (!isAllowedBrowserOrigin(input.request, input.allowedBrowserOrigin)) {
    writeGatewayError(input.response, 403, '本地 AI 智能监控拒绝了跨站请求。')
    return
  }

  if (!input.gatewaySecret || !input.proxySecret || typeof input.fetchImpl !== 'function') {
    writeGatewayError(input.response, 503, '本地 AI 智能监控身份中继尚未配置。')
    return
  }

  const originalUri = buildOriginalUri(input.request.url)
  if (!originalUri) {
    writeGatewayError(input.response, 400, 'AI 智能监控请求地址无效。')
    return
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 5_000)
  let authorization: Response
  try {
    const headers: Record<string, string> = {
      'X-TOS-Gateway-Secret': input.gatewaySecret,
      'X-TOS-Original-URI': originalUri,
    }
    if (originalCookie) headers.Cookie = originalCookie
    authorization = await input.fetchImpl(`${input.identityOrigin}/api/v1/authz`, {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: controller.signal,
    })
  } catch {
    writeGatewayError(input.response, 503, '本地身份服务暂不可用，请稍后重试。')
    return
  } finally {
    clearTimeout(timeoutId)
  }

  if (authorization.status !== 204) {
    const status = authorization.status === 401 || authorization.status === 403
      ? authorization.status
      : 503
    const message = status === 401
      ? '请先登录 TOS。'
      : status === 403
        ? '当前账号无权访问 AI 智能监控。'
        : '本地身份服务暂不可用，请稍后重试。'
    writeGatewayError(input.response, status, message)
    return
  }

  for (const headerName of trustedIdentityHeaders) {
    const value = String(authorization.headers.get(headerName) || '').trim()
    if (!value && headerName !== 'x-tos-roles' && headerName !== 'x-tos-workspace-codes') {
      writeGatewayError(input.response, 503, '本地身份服务返回的登录身份不完整。')
      return
    }
    input.request.headers[headerName] = value
  }
  input.request.headers['x-tos-proxy-secret'] = input.proxySecret
  ;(input.request as GatewayRequest)[authenticatedRequestMarker] = true
  input.next()
}

function isAllowedBrowserOrigin(request: IncomingMessage, allowedOrigin: string): boolean {
  const requestOrigin = readHeaderValue(request.headers.origin).replace(/\/$/, '')
  const method = String(request.method || 'GET').trim().toUpperCase()
  if (requestOrigin) return requestOrigin === allowedOrigin
  return method === 'GET' || method === 'HEAD'
}

function buildOriginalUri(rawUrl: string | undefined): string {
  if (!rawUrl) return ''
  try {
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1')
    const requestTarget = `${parsedUrl.pathname}${parsedUrl.search}`
    const originalUri = `/tos/desktop-api${requestTarget}`
    return originalUri.length <= maximumOriginalUriLength ? originalUri : ''
  } catch {
    return ''
  }
}

function readHeaderValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value.join('; ')
  return String(value || '').trim()
}

function writeGatewayError(response: ServerResponse, statusCode: number, detail: string): void {
  if (response.headersSent || response.writableEnded) return
  response.statusCode = statusCode
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  response.end(JSON.stringify({ detail }))
}

export const localRunMonitorProxyTarget = localBackendOrigin
