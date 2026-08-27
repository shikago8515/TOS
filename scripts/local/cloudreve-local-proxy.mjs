import http from 'node:http'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { pathToFileURL } from 'node:url'

import {
  buildCloudreveBootstrapDocument,
  CLOUDREVE_SSO_CALLBACK_PATH,
  CloudreveSsoBridge,
  CloudreveSsoError,
} from './cloudreve-sso-bridge.mjs'
import { CloudreveSqliteProvisioner } from './cloudreve-sso-provisioner.mjs'

export const CLOUDREVE_PREFIX = '/tos/cloudreve'
export const CLOUDREVE_ENTRY_COOKIE = 'TOS_CLOUDREVE_ENTRY'
const CLOUDREVE_PUBLIC_PING_PATH = `${CLOUDREVE_PREFIX}/api/v4/site/ping`
const CLOUDREVE_ENTRY_TTL_SECONDS = 8 * 60 * 60
const CLOUDREVE_DISABLED_SERVICE_WORKER = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil(self.registration.unregister());
});
`

function splitRequestUrl(rawUrl) {
  const queryIndex = rawUrl.indexOf('?')
  if (queryIndex === -1) {
    return { pathname: rawUrl, search: '' }
  }
  return {
    pathname: rawUrl.slice(0, queryIndex),
    search: rawUrl.slice(queryIndex),
  }
}

function isPublicSitePing(method, pathname) {
  return (method === 'GET' || method === 'HEAD') && pathname === CLOUDREVE_PUBLIC_PING_PATH
}

export function rewriteCloudreveRequestPath(rawUrl = '/') {
  const { pathname, search } = splitRequestUrl(rawUrl)
  if (pathname === CLOUDREVE_PREFIX || pathname === `${CLOUDREVE_PREFIX}/`) {
    return `/${search}`
  }
  if (pathname.startsWith(`${CLOUDREVE_PREFIX}/`)) {
    return `${pathname.slice(CLOUDREVE_PREFIX.length)}${search}`
  }
  if (pathname === '/static' || pathname.startsWith('/static/')) {
    return `${pathname}${search}`
  }
  return null
}

export function isCloudreveSignedFileContentRequest(method = 'GET', rawUrl = '/') {
  if (method !== 'GET' && method !== 'HEAD') return false
  const { pathname, search } = splitRequestUrl(rawUrl)
  if (!pathname.startsWith('/api/v4/file/content/')) return false
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).has('sign')
}

export function rewriteCloudreveLocation(location) {
  if (!location || !location.startsWith('/') || location.startsWith('//')) {
    return location
  }
  if (location === CLOUDREVE_PREFIX || location.startsWith(`${CLOUDREVE_PREFIX}/`)) {
    return location
  }
  return `${CLOUDREVE_PREFIX}${location}`
}

export function isCloudreveServiceWorkerPath(pathname) {
  return pathname === `${CLOUDREVE_PREFIX}/sw.js`
    || pathname === `${CLOUDREVE_PREFIX}/service-worker.js`
}

function parsePort(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10)
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65_535 ? parsed : fallback
}

function stripTosSessionCookies(cookieHeader) {
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) return cookieHeader
  const sanitized = cookieHeader
    .split(';')
    .map(cookie => cookie.trim())
    .filter(Boolean)
    .filter(cookie => {
      const separator = cookie.indexOf('=')
      const name = (separator >= 0 ? cookie.slice(0, separator) : cookie).trim()
      return name !== '__Host-TOS_SESSION' && name !== 'TOS_SESSION'
    })
  return sanitized.join('; ')
}

function buildUpstreamHeaders(request, listenPort) {
  const headers = { ...request.headers }
  for (const name of [
    'forwarded',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-port',
    'x-forwarded-prefix',
    'x-forwarded-proto',
    'x-real-ip',
    'x-tos-managed-identity-sync',
    'x-tos-cloud-sso-secret',
  ]) {
    delete headers[name]
  }

  const clientAddress = request.socket.remoteAddress ?? '127.0.0.1'
  headers['x-real-ip'] = clientAddress
  headers['x-forwarded-for'] = clientAddress
  headers['x-forwarded-host'] = request.headers.host ?? `localhost:${listenPort}`
  headers['x-forwarded-port'] = String(listenPort)
  headers['x-forwarded-prefix'] = CLOUDREVE_PREFIX
  headers['x-forwarded-proto'] = 'http'
  const sanitizedCookie = stripTosSessionCookies(headers.cookie)
  if (sanitizedCookie) headers.cookie = sanitizedCookie
  else delete headers.cookie
  return headers
}

function writeProxyError(response) {
  if (response.headersSent) {
    response.destroy()
    return
  }
  response.writeHead(502, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify({ message: 'Cloudreve backend is unavailable.' }))
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function normalizePortalUrl(portalUrl) {
  if (typeof portalUrl === 'string') {
    try {
      const parsed = new URL(portalUrl.trim())
      if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
        return parsed.toString()
      }
    } catch (_) {}
  }
  return 'http://127.0.0.1:5174/'
}

export function createCloudreveEntryToken(secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof secret !== 'string' || secret.length < 32) return ''
  const expiresAt = nowSeconds + CLOUDREVE_ENTRY_TTL_SECONDS
  const nonce = randomBytes(18).toString('base64url')
  const payload = `${expiresAt}.${nonce}`
  const signature = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url')
  return `${payload}.${signature}`
}

export function isCloudreveEntryTokenValid(token, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof token !== 'string' || typeof secret !== 'string' || secret.length < 32) return false
  const parts = token.split('.')
  if (parts.length !== 3 || !/^\d{10}$/.test(parts[0])
      || !/^[A-Za-z0-9_-]{24}$/.test(parts[1]) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2])) {
    return false
  }
  const expiresAt = Number.parseInt(parts[0], 10)
  if (!Number.isSafeInteger(expiresAt) || expiresAt < nowSeconds || expiresAt > nowSeconds + CLOUDREVE_ENTRY_TTL_SECONDS) {
    return false
  }
  const expected = createHmac('sha256', secret)
    .update(`${parts[0]}.${parts[1]}`, 'utf8')
    .digest()
  let supplied
  try {
    supplied = Buffer.from(parts[2], 'base64url')
  } catch (_) {
    return false
  }
  if (supplied.toString('base64url') !== parts[2]) return false
  return supplied.length === expected.length && timingSafeEqual(expected, supplied)
}

function readCookie(header, name) {
  if (typeof header !== 'string') return ''
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1 || part.slice(0, separator).trim() !== name) continue
    return part.slice(separator + 1).trim()
  }
  return ''
}

function serializeEntryCookie(secret, secure) {
  const token = createCloudreveEntryToken(secret)
  if (!token) throw new CloudreveSsoError('共享云盘入口安全配置无效。', {
    status: 503,
    code: 'CLOUD_DRIVE_ENTRY_CONFIGURATION_INVALID',
  })
  const parts = [
    `${CLOUDREVE_ENTRY_COOKIE}=${token}`,
    `Path=${CLOUDREVE_PREFIX}`,
    `Max-Age=${CLOUDREVE_ENTRY_TTL_SECONDS}`,
    'HttpOnly',
    'SameSite=Strict',
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

function isDirectLoginPage(pathname) {
  return pathname === `${CLOUDREVE_PREFIX}/session`
    || pathname.startsWith(`${CLOUDREVE_PREFIX}/session/`)
}

function isDirectLoginApi(request, pathname) {
  if (request.method === 'POST' && (
    pathname === `${CLOUDREVE_PREFIX}/api/v4/session/token`
    || pathname === `${CLOUDREVE_PREFIX}/api/v4/session/token/2fa`
    || pathname === `${CLOUDREVE_PREFIX}/api/v4/user`
  )) return true
  return request.method === 'GET'
    && pathname === `${CLOUDREVE_PREFIX}/api/v4/session/prepare`
}

function redirectToTos(response, portalUrl) {
  response.writeHead(302, {
    location: normalizePortalUrl(portalUrl),
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  response.end()
}

function writeEntryRequired(response) {
  response.writeHead(401, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify({ message: '请从 TOS 的共享云盘入口进入。' }))
}

function writeDisabledServiceWorker(response) {
  response.writeHead(200, {
    'content-type': 'application/javascript; charset=utf-8',
    'cache-control': 'no-store, no-cache, must-revalidate, max-age=0',
    'service-worker-allowed': `${CLOUDREVE_PREFIX}/`,
    'x-content-type-options': 'nosniff',
  })
  response.end(CLOUDREVE_DISABLED_SERVICE_WORKER)
}

function writeSsoError(response, error, portalUrl) {
  const knownError = error instanceof CloudreveSsoError
  const status = knownError ? error.status : 502
  const message = knownError ? error.message : '共享云盘登录服务暂时不可用，请稍后重试。'
  const safePortalUrl = normalizePortalUrl(portalUrl)
  const body = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>无法进入共享云盘</title><style>body{min-height:100vh;margin:0;display:grid;place-items:center;background:#f5f8fb;color:#183153;font-family:Inter,"Microsoft YaHei",sans-serif}main{max-width:460px;padding:32px;border:1px solid #dce7f3;border-radius:18px;background:#fff;box-shadow:0 18px 50px rgba(35,72,121,.12)}h1{font-size:21px;margin:0 0 12px}p{color:#667991;line-height:1.7}a{display:inline-flex;margin-top:10px;padding:10px 18px;border-radius:10px;background:#3678ed;color:#fff;text-decoration:none}</style></head><body><main><h1>无法进入 TOS 共享云盘</h1><p>${escapeHtml(message)}</p><a href="${escapeHtml(safePortalUrl)}">返回 TOS</a></main></body></html>`
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store, max-age=0',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
  response.end(body)
}

async function handleSsoRequest(
  request,
  response,
  bridge,
  portalUrl,
  entrySecret,
  secureEntryCookie,
  ensureLocalRuntimeConfigured,
) {
  if (request.method !== 'GET') {
    response.writeHead(405, { allow: 'GET', 'cache-control': 'no-store' })
    response.end()
    return
  }
  const requestUrl = new URL(request.url ?? '/', 'http://localhost')
  const ticket = requestUrl.searchParams.get('code') ?? ''
  try {
    await ensureLocalRuntimeConfigured()
    const loginResponse = await bridge.createBrowserSession(ticket)
    const { body, nonce } = buildCloudreveBootstrapDocument(loginResponse, undefined, normalizePortalUrl(portalUrl))
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store, max-age=0',
      pragma: 'no-cache',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
      'set-cookie': serializeEntryCookie(entrySecret, secureEntryCookie),
    })
    response.end(body)
  } catch (error) {
    writeSsoError(response, error, portalUrl)
  }
}

function writeSocketResponse(socket, statusCode, statusMessage, headers) {
  const lines = [`HTTP/1.1 ${statusCode} ${statusMessage}`]
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const item of value) lines.push(`${name}: ${item}`)
    } else if (value !== undefined) {
      lines.push(`${name}: ${value}`)
    }
  }
  socket.write(`${lines.join('\r\n')}\r\n\r\n`)
}

export function createCloudreveProxyServer(options = {}) {
  const listenPort = parsePort(options.listenPort ?? process.env.TOS_CLOUDREVE_PROXY_PORT, 15_212)
  const upstreamHost = options.upstreamHost ?? process.env.TOS_CLOUDREVE_UPSTREAM_HOST ?? 'tos-cloudreve-local'
  const upstreamPort = parsePort(options.upstreamPort ?? process.env.TOS_CLOUDREVE_UPSTREAM_PORT, 5_212)
  const portalUrl = options.portalUrl ?? process.env.TOS_PORTAL_URL ?? 'http://127.0.0.1:5174/'
  const entrySecret = options.entrySecret ?? process.env.TOS_CLOUD_SSO_SECRET ?? ''
  const secureEntryCookie = options.secureEntryCookie
    ?? process.env.TOS_CLOUDREVE_SECURE_COOKIE === 'true'
  const localRuntimeConfiguration = {
    publicBaseUrl: options.localPublicBaseUrl
      ?? process.env.TOS_CLOUDREVE_LOCAL_PUBLIC_BASE_URL
      ?? `http://localhost:${listenPort}${CLOUDREVE_PREFIX}`,
    storagePathRule: options.localStoragePathRule
      ?? process.env.TOS_CLOUDREVE_LOCAL_STORAGE_PATH_RULE
      ?? '/cloudreve/data/uploads/{uid}/{path}',
  }
  const manageLocalRuntime = options.manageLocalRuntime
    ?? process.env.TOS_CLOUDREVE_MANAGE_LOCAL_RUNTIME !== 'false'
  const provisioner = options.provisioner ?? new CloudreveSqliteProvisioner({
    databasePath: process.env.TOS_CLOUDREVE_DB_PATH,
    scriptPath: process.env.TOS_CLOUDREVE_PROVISIONER_SCRIPT,
    pythonCommand: process.env.TOS_CLOUDREVE_PYTHON ?? 'python3',
  })
  const ssoBridge = options.ssoBridge ?? new CloudreveSsoBridge({
    identityBaseUrl: process.env.TOS_IDENTITY_INTERNAL_URL ?? 'http://host.docker.internal:8080',
    serviceSecret: process.env.TOS_CLOUD_SSO_SECRET,
    accountSecret: process.env.TOS_CLOUDREVE_ACCOUNT_SECRET,
    cloudreveBaseUrl: `http://${upstreamHost}:${upstreamPort}`,
    provisionUser: provisioner.enabled
      ? (account) => provisioner.provision(account)
      : undefined,
  })
  let localRuntimeConfigurationPromise = null
  const ensureLocalRuntimeConfigured = () => {
    // 服务器复用已经上线的 Cloudreve SQLite、站点 URL 和存储策略，只允许
    // provisioner 创建 SSO 账号；本地开发才主动重写运行配置。
    if (!provisioner.enabled || !manageLocalRuntime) return Promise.resolve()
    if (!localRuntimeConfigurationPromise) {
      localRuntimeConfigurationPromise = Promise.resolve()
        .then(() => provisioner.configureLocalRuntime(localRuntimeConfiguration))
        .catch((error) => {
          localRuntimeConfigurationPromise = null
          throw error
        })
    }
    return localRuntimeConfigurationPromise
  }

  // Compose 启动完成后立即预热一次 SQLite 运行配置。首次用户登录会复用同一个
  // Promise；配置成功后本进程内不再为每次 SSO 重复启动 Python 子进程。
  queueMicrotask(() => {
    void ensureLocalRuntimeConfigured().catch(() => {})
  })

  const server = http.createServer((request, response) => {
    const rawUrl = request.url ?? '/'
    const { pathname } = splitRequestUrl(rawUrl)

    if (pathname === CLOUDREVE_PREFIX) {
      const entryToken = readCookie(request.headers.cookie, CLOUDREVE_ENTRY_COOKIE)
      if (!isCloudreveEntryTokenValid(entryToken, entrySecret)) {
        redirectToTos(response, portalUrl)
        return
      }
      response.writeHead(301, {
        location: `${CLOUDREVE_PREFIX}/`,
        'cache-control': 'no-store',
      })
      response.end()
      return
    }

    if (pathname === '/healthz') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      response.end(JSON.stringify({ status: 'ok' }))
      return
    }

    if (pathname === CLOUDREVE_SSO_CALLBACK_PATH) {
      void handleSsoRequest(
        request,
        response,
        ssoBridge,
        portalUrl,
        entrySecret,
        secureEntryCookie,
        ensureLocalRuntimeConfigured,
      )
      return
    }

    if ((request.method === 'GET' || request.method === 'HEAD')
        && isCloudreveServiceWorkerPath(pathname)) {
      writeDisabledServiceWorker(response)
      return
    }

    if (pathname.startsWith(`${CLOUDREVE_PREFIX}/`) && !isPublicSitePing(request.method, pathname)) {
      if (isDirectLoginPage(pathname)) {
        redirectToTos(response, portalUrl)
        return
      }
      const entryToken = readCookie(request.headers.cookie, CLOUDREVE_ENTRY_COOKIE)
      if (!isCloudreveEntryTokenValid(entryToken, entrySecret)) {
        if (pathname.startsWith(`${CLOUDREVE_PREFIX}/api/`)) writeEntryRequired(response)
        else redirectToTos(response, portalUrl)
        return
      }
      if (isDirectLoginApi(request, pathname)) {
        writeEntryRequired(response)
        return
      }
    }

    // Cloudreve builds signed thumbnail/content URLs from the origin and drops
    // the reverse-proxy base path. Only expose that one signed, read-only route
    // at the origin root; all other Cloudreve APIs must keep using the guarded
    // /tos/cloudreve prefix.
    const upstreamPath = isCloudreveSignedFileContentRequest(request.method, rawUrl)
      ? rawUrl
      : rewriteCloudreveRequestPath(rawUrl)
    if (upstreamPath === null) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('Not found')
      return
    }

    const proxyRequest = http.request({
      host: upstreamHost,
      port: upstreamPort,
      method: request.method,
      path: upstreamPath,
      headers: buildUpstreamHeaders(request, listenPort),
    }, (proxyResponse) => {
      const responseHeaders = { ...proxyResponse.headers }
      if (typeof responseHeaders.location === 'string') {
        responseHeaders.location = rewriteCloudreveLocation(responseHeaders.location)
      }
      response.writeHead(proxyResponse.statusCode ?? 502, responseHeaders)
      proxyResponse.pipe(response)
    })

    proxyRequest.on('error', () => writeProxyError(response))
    request.on('aborted', () => proxyRequest.destroy())
    request.pipe(proxyRequest)
  })

  server.on('upgrade', (request, socket, head) => {
    const upstreamPath = rewriteCloudreveRequestPath(request.url ?? '/')
    if (upstreamPath === null) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }

    const proxyRequest = http.request({
      host: upstreamHost,
      port: upstreamPort,
      method: request.method,
      path: upstreamPath,
      headers: buildUpstreamHeaders(request, listenPort),
    })

    proxyRequest.on('upgrade', (proxyResponse, proxySocket, proxyHead) => {
      writeSocketResponse(
        socket,
        proxyResponse.statusCode ?? 101,
        proxyResponse.statusMessage ?? 'Switching Protocols',
        proxyResponse.headers,
      )
      if (head.length > 0) proxySocket.write(head)
      if (proxyHead.length > 0) socket.write(proxyHead)
      proxySocket.pipe(socket)
      socket.pipe(proxySocket)
    })
    proxyRequest.on('response', (proxyResponse) => {
      writeSocketResponse(
        socket,
        proxyResponse.statusCode ?? 502,
        proxyResponse.statusMessage ?? 'Bad Gateway',
        proxyResponse.headers,
      )
      proxyResponse.pipe(socket)
    })
    proxyRequest.on('error', () => socket.destroy())
    proxyRequest.end()
  })

  server.requestTimeout = 0
  server.keepAliveTimeout = 65_000
  return server
}

async function main() {
  const host = process.env.TOS_CLOUDREVE_PROXY_HOST ?? '0.0.0.0'
  const port = parsePort(process.env.TOS_CLOUDREVE_PROXY_PORT, 15_212)
  const server = createCloudreveProxyServer({ listenPort: port })
  server.listen(port, host, () => {
    console.log(`TOS Cloudreve local proxy listening on ${host}:${port}`)
  })

  const close = () => server.close(() => process.exit(0))
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}

async function healthcheck() {
  const port = parsePort(process.env.TOS_CLOUDREVE_PROXY_PORT, 15_212)
  try {
    const response = await fetch(`http://127.0.0.1:${port}/healthz`)
    await response.body?.cancel()
    process.exitCode = response.ok ? 0 : 1
  } catch {
    process.exitCode = 1
  }
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : ''
if (import.meta.url === entrypoint) {
  if (process.argv.includes('--healthcheck')) {
    await healthcheck()
  } else {
    await main()
  }
}
