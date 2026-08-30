import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { createServer as createViteServer, type ViteDevServer } from 'vite'
import { describe, expect, it } from 'vitest'

import {
  createTOSViteProxy,
  resolveViteRemoteOrigin,
  validateBrowserBackendOverride,
} from './vite.config'

async function listen(server: HttpServer): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  return (server.address() as AddressInfo).port
}

describe('TOS Vite proxy routing', () => {
  it('maps local, hybrid and server business routes to their intended targets', () => {
    const remoteEnv = { TOS_VITE_REMOTE_ORIGIN: 'https://tos.example.test' }

    expect(createTOSViteProxy('local', {})['/api']?.target).toBe('http://127.0.0.1:8000')
    expect(createTOSViteProxy('hybrid', remoteEnv)['/api']?.target).toBe('http://127.0.0.1:8000')
    expect(createTOSViteProxy('hybrid', remoteEnv)['/tos/desktop-api']?.target).toBe('https://tos.example.test')
    expect(createTOSViteProxy('server', remoteEnv)['/api']?.target).toBe('https://tos.example.test')
  })

  it('preserves desktop-api paths and rewrites identity paths with browser-safe cookies', () => {
    const proxy = createTOSViteProxy('server', {
      TOS_VITE_REMOTE_ORIGIN: 'https://tos.example.test',
    })
    const identity = proxy['/identity-api']

    expect(proxy['/tos/desktop-api']?.rewrite).toBeUndefined()
    expect(identity?.rewrite?.('/identity-api/api/v1/auth/me')).toBe('/tos/identity-api/api/v1/auth/me')
    expect(identity?.cookieDomainRewrite).toBe('')
    expect(identity?.cookiePathRewrite).toBe('/')
  })

  it('rejects insecure or path-bearing remote configuration', () => {
    expect(() => resolveViteRemoteOrigin({ TOS_VITE_REMOTE_ORIGIN: 'http://tos.example.test' }))
      .toThrow('必须使用 HTTPS')
    expect(() => resolveViteRemoteOrigin({ TOS_VITE_REMOTE_ORIGIN: 'https://tos.example.test/tos' }))
      .toThrow('只能配置')
    expect(() => validateBrowserBackendOverride(
      { VITE_REMOTE_BACKEND_URL: 'http://tos.example.test/tos/desktop-api' },
      'hybrid',
    )).toThrow('只能使用同源路径')
    expect(() => validateBrowserBackendOverride(
      { VITE_REMOTE_BACKEND_URL: '/wrong-path' },
      'hybrid',
    )).toThrow('只能使用同源路径')
    expect(() => validateBrowserBackendOverride(
      { VITE_LOCAL_BACKEND_URL: 'http://192.0.2.1:8000' },
      'hybrid',
    )).toThrow('只能是 http://127.0.0.1:8000')
    expect(() => validateBrowserBackendOverride(
      { VITE_BACKEND_URL: '/tos/desktop-api' },
      'hybrid',
    )).toThrow('不得设置 VITE_BACKEND_URL')
    expect(() => validateBrowserBackendOverride(
      { VITE_BACKEND_URL: 'https://tos.example.test/tos/desktop-api' },
      'server',
    )).toThrow('只能使用同源路径')
  })

  it('routes real local, hybrid and server requests without falling through to index.html', async () => {
    const localBusiness = createHttpServer((request, response) => {
      response.statusCode = 200
      response.setHeader('content-type', 'application/json; charset=utf-8')
      response.end(JSON.stringify({ source: 'local-business', path: request.url || '' }))
    })
    const localIdentity = createHttpServer((request, response) => {
      response.statusCode = 200
      response.setHeader('content-type', 'application/json; charset=utf-8')
      response.end(JSON.stringify({ source: 'local-identity', path: request.url || '' }))
    })
    const remote = createHttpServer((request, response) => {
      response.statusCode = 200
      response.setHeader('content-type', 'application/json; charset=utf-8')
      if ((request.url || '').startsWith('/tos/identity-api/')) {
        response.setHeader(
          'set-cookie',
          'tos_session=proxy-test; Domain=remote.example; Path=/tos/identity-api; HttpOnly',
        )
      }
      response.end(JSON.stringify({ source: 'remote', path: request.url || '' }))
    })
    const viteServers: ViteDevServer[] = []

    try {
      const localBusinessOrigin = `http://127.0.0.1:${await listen(localBusiness)}`
      const localIdentityOrigin = `http://127.0.0.1:${await listen(localIdentity)}`
      const remoteOrigin = `http://127.0.0.1:${await listen(remote)}`

      const startVite = async (mode: 'local' | 'hybrid' | 'server'): Promise<string> => {
        const vite = await createViteServer({
          configFile: false,
          logLevel: 'silent',
          server: {
            host: '127.0.0.1',
            port: 0,
            strictPort: false,
            proxy: createTOSViteProxy(
              mode,
              { TOS_VITE_REMOTE_ORIGIN: remoteOrigin },
              {
                allowInsecureLoopback: true,
                localBusinessOrigin,
                localIdentityOrigin,
              },
            ),
          },
        })
        await vite.listen()
        viteServers.push(vite)
        return `http://127.0.0.1:${(vite.httpServer?.address() as AddressInfo).port}`
      }

      const expectJsonRoute = async (
        viteOrigin: string,
        path: string,
        expected: { source: string; path: string },
      ): Promise<Response> => {
        const response = await fetch(`${viteOrigin}${path}`)
        expect(response.headers.get('content-type')).toContain('application/json')
        await expect(response.clone().json()).resolves.toEqual(expected)
        return response
      }

      const localViteOrigin = await startVite('local')
      await expectJsonRoute(
        localViteOrigin,
        '/api/version',
        { source: 'local-business', path: '/api/version' },
      )
      await expectJsonRoute(
        localViteOrigin,
        '/identity-api/api/v1/auth/me',
        { source: 'local-identity', path: '/api/v1/auth/me' },
      )

      const hybridViteOrigin = await startVite('hybrid')
      await expectJsonRoute(
        hybridViteOrigin,
        '/api/version',
        { source: 'local-business', path: '/api/version' },
      )
      await expectJsonRoute(
        hybridViteOrigin,
        '/tos/desktop-api/api/version',
        { source: 'remote', path: '/tos/desktop-api/api/version' },
      )
      const hybridIdentityResponse = await expectJsonRoute(
        hybridViteOrigin,
        '/identity-api/api/v1/auth/me',
        { source: 'remote', path: '/tos/identity-api/api/v1/auth/me' },
      )
      expect(hybridIdentityResponse.headers.get('set-cookie')).not.toContain('Domain=')
      expect(hybridIdentityResponse.headers.get('set-cookie')).toContain('Path=/')

      const serverViteOrigin = await startVite('server')
      await expectJsonRoute(
        serverViteOrigin,
        '/api/version',
        { source: 'remote', path: '/tos/desktop-api/api/version' },
      )
      await expectJsonRoute(
        serverViteOrigin,
        '/tos/desktop-api/api/version',
        { source: 'remote', path: '/tos/desktop-api/api/version' },
      )
      const serverIdentityResponse = await expectJsonRoute(
        serverViteOrigin,
        '/identity-api/api/v1/auth/me',
        { source: 'remote', path: '/tos/identity-api/api/v1/auth/me' },
      )
      expect(serverIdentityResponse.headers.get('set-cookie')).not.toContain('Domain=')
      expect(serverIdentityResponse.headers.get('set-cookie')).toContain('Path=/')
    } finally {
      await Promise.all(viteServers.map((vite) => vite.close()))
      await Promise.all(
        [localBusiness, localIdentity, remote].map(
          (server) => new Promise<void>((resolve) => server.close(() => resolve())),
        ),
      )
    }
  }, 30_000)
})
