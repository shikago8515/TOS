// @vitest-environment node

import { createServer } from 'node:http'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createLocalRunMonitorIdentityGateway,
  deriveLocalRunMonitorProxySecret,
  isAuthenticatedLocalRunMonitorRequest,
  isLocalRunMonitorGatewayPath,
  localRunMonitorGatewayProxyPattern,
  stripUntrustedIdentityHeaders,
} from './runMonitorIdentityGateway'


const gatewaySecret = 'test-local-gateway-secret-with-at-least-32-characters'
const userId = '9b37e26f-c98a-4f6e-850a-e2a21078306b'
const tenantId = '61e7980c-6616-47ec-a8fc-83d44d33ae67'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('local Run Monitor identity gateway', () => {
  it('matches only the bounded admin Run Observer path', () => {
    expect(isLocalRunMonitorGatewayPath('/api/admin/run-observer/monitor')).toBe(true)
    expect(isLocalRunMonitorGatewayPath('/api/admin/run-observer/monitor/conversations?x=1')).toBe(true)
    expect(isLocalRunMonitorGatewayPath('/api/admin/run-observer/runs')).toBe(false)
    expect(isLocalRunMonitorGatewayPath('/api/admin/run-observer/assistant')).toBe(false)
    expect(isLocalRunMonitorGatewayPath('/api/admin/run-observer/monitoring')).toBe(false)
    expect(isLocalRunMonitorGatewayPath('/api/run-observer/events')).toBe(false)
    expect(isLocalRunMonitorGatewayPath('/api/automation/templates')).toBe(false)
    const proxyPattern = new RegExp(localRunMonitorGatewayProxyPattern)
    expect(proxyPattern.test('/api/admin/run-observer/monitor/conversations')).toBe(true)
    expect(proxyPattern.test('/api/admin/run-observer/monitoring')).toBe(false)
  })

  it('derives a stable private proxy secret without returning the gateway secret', () => {
    const proxySecret = deriveLocalRunMonitorProxySecret(gatewaySecret)

    expect(proxySecret).toMatch(/^[a-f0-9]{64}$/)
    expect(proxySecret).not.toContain(gatewaySecret)
    expect(deriveLocalRunMonitorProxySecret(gatewaySecret)).toBe(proxySecret)
    expect(deriveLocalRunMonitorProxySecret('too-short')).toBe('')
  })

  it('removes every browser-controlled identity and credential header', () => {
    const headers = {
      'x-tos-user-id': 'forged-user',
      'X-TOS-Arbitrary': 'forged-value',
      'remote-user': 'forged-name',
      'x-forwarded-user': 'forged-name',
      authorization: 'Bearer forged',
      cookie: 'TOS_SESSION_DEV=secret',
      accept: 'application/json',
    }

    stripUntrustedIdentityHeaders(headers)

    expect(headers).toEqual({ accept: 'application/json' })
  })

  it('authenticates with the browser cookie, overwrites spoofed headers, and forwards no cookie', async () => {
    let identityRequest: Request | undefined
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      identityRequest = new Request(input, init)
      return new Response(null, {
        status: 204,
        headers: {
          'X-TOS-User-Id': userId,
          'X-TOS-Tenant-Id': tenantId,
          'X-TOS-Username': 'alice',
          'X-TOS-Roles': 'PLATFORM_ADMIN',
          'X-TOS-Permissions': 'tos.portal.use,run.monitor.view,run.monitor.evidence.read',
          'X-TOS-Workspace-Codes': 'jane',
        },
      })
    })
    const plugin = createLocalRunMonitorIdentityGateway({ gatewaySecret, fetchImpl })
    const configureServer = plugin.configureServer
    expect(configureServer).toBeTypeOf('function')

    let middleware: Parameters<typeof createServer>[0] | undefined
    const fakeViteServer = {
      middlewares: {
        use(handler: Parameters<typeof createServer>[0]) {
          middleware = handler
        },
      },
    }
    if (typeof configureServer === 'function') {
      configureServer(fakeViteServer as never)
    }
    expect(middleware).toBeTypeOf('function')

    const server = createServer((request, response) => {
      void middleware?.(request, response, () => {
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({
          authenticated: isAuthenticatedLocalRunMonitorRequest(request),
          headers: request.headers,
        }))
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('test server did not bind')
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/admin/run-observer/monitor/conversations?subjectUserId=${userId}`,
        {
          headers: {
            Cookie: 'TOS_SESSION_DEV=browser-session',
            'X-TOS-User-Id': 'forged-user',
            'X-TOS-Tenant-Id': 'forged-tenant',
            'X-TOS-Proxy-Secret': 'forged-secret',
            'Remote-User': 'mallory',
          },
        },
      )
      expect(response.status).toBe(200)
      const body = await response.json() as {
        authenticated: boolean
        headers: Record<string, string>
      }
      expect(body.authenticated).toBe(true)
      expect(body.headers['x-tos-user-id']).toBe(userId)
      expect(body.headers['x-tos-tenant-id']).toBe(tenantId)
      expect(body.headers['x-tos-username']).toBe('alice')
      expect(body.headers['x-tos-proxy-secret']).toBe(
        deriveLocalRunMonitorProxySecret(gatewaySecret),
      )
      expect(body.headers.cookie).toBeUndefined()
      expect(body.headers['remote-user']).toBeUndefined()
      expect(body.headers.authorization).toBeUndefined()
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve())
      })
    }

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(identityRequest?.url).toBe('http://127.0.0.1:8080/api/v1/authz')
    expect(identityRequest?.headers.get('cookie')).toBe('TOS_SESSION_DEV=browser-session')
    expect(identityRequest?.headers.get('x-tos-gateway-secret')).toBe(gatewaySecret)
    expect(identityRequest?.headers.get('x-tos-original-uri')).toBe(
      `/tos/desktop-api/api/admin/run-observer/monitor/conversations?subjectUserId=${userId}`,
    )
  })

  it('fails closed without a session or when Identity is unavailable', async () => {
    const unauthorizedFetch = vi.fn(async () => new Response(null, { status: 401 }))
    const unauthorized = await exerciseGateway(unauthorizedFetch)
    expect(unauthorized.status).toBe(401)
    await expect(unauthorized.json()).resolves.toEqual({ detail: '请先登录 TOS。' })

    const unavailableFetch = vi.fn(async () => {
      throw new Error('must not be exposed')
    })
    const unavailable = await exerciseGateway(unavailableFetch)
    expect(unavailable.status).toBe(503)
    await expect(unavailable.json()).resolves.toEqual({
      detail: '本地身份服务暂不可用，请稍后重试。',
    })
  })

  it('rejects cross-origin and origin-less state-changing requests before Identity', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }))

    const crossOrigin = await exerciseGateway(fetchImpl, {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1:9999' },
    })
    expect(crossOrigin.status).toBe(403)
    await expect(crossOrigin.json()).resolves.toEqual({
      detail: '本地 AI 智能监控拒绝了跨站请求。',
    })

    const missingOrigin = await exerciseGateway(fetchImpl, { method: 'POST' })
    expect(missingOrigin.status).toBe(403)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

async function exerciseGateway(
  fetchImpl: typeof fetch,
  requestInit: RequestInit = {},
): Promise<Response> {
  const plugin = createLocalRunMonitorIdentityGateway({ gatewaySecret, fetchImpl })
  let middleware: Parameters<typeof createServer>[0] | undefined
  if (typeof plugin.configureServer === 'function') {
    plugin.configureServer({
      middlewares: {
        use(handler: Parameters<typeof createServer>[0]) {
          middleware = handler
        },
      },
    } as never)
  }
  const server = createServer((request, response) => {
    void middleware?.(request, response, () => {
      response.statusCode = 500
      response.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server did not bind')
    return await fetch(
      `http://127.0.0.1:${address.port}/api/admin/run-observer/monitor/conversations`,
      requestInit,
    )
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
  }
}
