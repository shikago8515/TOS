import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv, type ProxyOptions } from 'vite'

import {
  createLocalRunMonitorIdentityGateway,
  isAuthenticatedLocalRunMonitorRequest,
  localRunMonitorGatewayProxyPattern,
  localRunMonitorFrontendOrigin,
  localRunMonitorProxyTarget,
  readLocalIdentityGatewaySecret,
} from './runMonitorIdentityGateway'

const configRoot = fileURLToPath(new URL('.', import.meta.url))
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const localBusinessOrigin = 'http://127.0.0.1:8000'
const localIdentityOrigin = 'http://127.0.0.1:8080'
const defaultRemoteOrigin = 'https://ai.tomwell.net:56130'

export type TOSViteMode = 'local' | 'hybrid' | 'server'

interface TOSViteProxyOptions {
  allowInsecureLoopback?: boolean
  localBusinessOrigin?: string
  localIdentityOrigin?: string
}

export function normalizeTOSViteMode(mode: string): TOSViteMode {
  if (mode === 'hybrid' || mode === 'server') return mode
  return 'local'
}

export function resolveViteRemoteOrigin(
  env: Record<string, string>,
  options: { allowInsecureLoopback?: boolean } = {},
): string {
  const configuredOrigin = String(env.TOS_VITE_REMOTE_ORIGIN || defaultRemoteOrigin).trim()
  let parsedOrigin: URL
  try {
    parsedOrigin = new URL(configuredOrigin)
  } catch {
    throw new Error('TOS_VITE_REMOTE_ORIGIN 必须是有效的 HTTPS origin。')
  }

  const isLoopback = parsedOrigin.hostname === '127.0.0.1' || parsedOrigin.hostname === 'localhost'
  if (parsedOrigin.protocol !== 'https:' && !(options.allowInsecureLoopback && isLoopback)) {
    throw new Error('hybrid/server 开发模式的 TOS_VITE_REMOTE_ORIGIN 必须使用 HTTPS。')
  }
  if (
    parsedOrigin.username
    || parsedOrigin.password
    || parsedOrigin.search
    || parsedOrigin.hash
    || !['', '/'].includes(parsedOrigin.pathname)
  ) {
    throw new Error('TOS_VITE_REMOTE_ORIGIN 只能配置无凭据、无路径、无查询参数的 origin。')
  }
  return parsedOrigin.origin
}

export function validateBrowserBackendOverride(env: Record<string, string>, mode: TOSViteMode): void {
  const backendUrl = String(env.VITE_BACKEND_URL || '').trim().replace(/\/$/, '')
  const localBackendUrl = String(env.VITE_LOCAL_BACKEND_URL || '').trim().replace(/\/$/, '')
  const remoteBackendUrl = String(env.VITE_REMOTE_BACKEND_URL || '').trim().replace(/\/$/, '')

  if (mode === 'local') {
    if (backendUrl && backendUrl !== localBusinessOrigin) {
      throw new Error(`local 开发模式的 VITE_BACKEND_URL 只能是 ${localBusinessOrigin}。`)
    }
    if (localBackendUrl && localBackendUrl !== localBusinessOrigin) {
      throw new Error(`local 开发模式的 VITE_LOCAL_BACKEND_URL 只能是 ${localBusinessOrigin}。`)
    }
    return
  }

  if (mode === 'hybrid' && backendUrl) {
    throw new Error('hybrid 开发模式不得设置 VITE_BACKEND_URL；请分别使用固定的本机与同源代理地址。')
  }
  if (mode === 'hybrid' && localBackendUrl && localBackendUrl !== localBusinessOrigin) {
    throw new Error(`hybrid 开发模式的 VITE_LOCAL_BACKEND_URL 只能是 ${localBusinessOrigin}。`)
  }

  for (const [key, configuredUrl] of [
    ['VITE_REMOTE_BACKEND_URL', remoteBackendUrl],
    ['VITE_BACKEND_URL', backendUrl],
  ] as const) {
    if (configuredUrl && configuredUrl !== '/tos/desktop-api') {
      throw new Error(`${key} 在 hybrid/server 开发模式中只能使用同源路径 /tos/desktop-api。`)
    }
  }
}

function remoteProxy(target: string, rewrite?: (path: string) => string): ProxyOptions {
  return {
    target,
    changeOrigin: true,
    secure: true,
    cookieDomainRewrite: '',
    cookiePathRewrite: '/',
    ...(rewrite ? { rewrite } : {}),
  }
}

export function createTOSViteProxy(
  mode: TOSViteMode,
  env: Record<string, string>,
  options: TOSViteProxyOptions = {},
): Record<string, ProxyOptions> {
  const effectiveLocalBusinessOrigin = options.localBusinessOrigin || localBusinessOrigin
  const effectiveLocalIdentityOrigin = options.localIdentityOrigin || localIdentityOrigin
  if (mode === 'local') {
    return {
      '/identity-api': {
        target: effectiveLocalIdentityOrigin,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/identity-api/, ''),
      },
      '/api': {
        target: effectiveLocalBusinessOrigin,
        changeOrigin: true,
      },
    }
  }

  const remoteOrigin = resolveViteRemoteOrigin(env, options)
  const proxy: Record<string, ProxyOptions> = {
    '/identity-api': remoteProxy(
      remoteOrigin,
      (path) => path.replace(/^\/identity-api/, '/tos/identity-api'),
    ),
    '/tos/desktop-api': remoteProxy(remoteOrigin),
  }

  proxy['/api'] = mode === 'hybrid'
    ? {
        target: effectiveLocalBusinessOrigin,
        changeOrigin: true,
      }
    : remoteProxy(
        remoteOrigin,
        (path) => path.replace(/^\/api/, '/tos/desktop-api/api'),
      )
  return proxy
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, configRoot, '')
  const tosMode = normalizeTOSViteMode(mode)
  if (command === 'serve') validateBrowserBackendOverride(env, tosMode)
  const gatewaySecret = command === 'serve' && tosMode === 'local'
    ? readLocalIdentityGatewaySecret(repoRoot)
    : ''
  const baseProxy = createTOSViteProxy(tosMode, env)
  const proxy = tosMode === 'local'
    ? {
        [localRunMonitorGatewayProxyPattern]: {
          target: localRunMonitorProxyTarget,
          changeOrigin: true,
          timeout: 0,
          proxyTimeout: 0,
          configure(proxyServer) {
            proxyServer.on('proxyReq', (proxyRequest, request) => {
              if (!isAuthenticatedLocalRunMonitorRequest(request)) {
                proxyRequest.destroy(new Error('Run Monitor request bypassed the local identity gateway.'))
              }
            })
          },
        } satisfies ProxyOptions,
        ...baseProxy,
      }
    : baseProxy

  return {
    base: './',
    plugins: [
      vue(),
      ...(tosMode === 'local'
        ? [createLocalRunMonitorIdentityGateway({ gatewaySecret })]
        : []),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      ...(tosMode === 'local'
        ? {
            cors: {
              origin: localRunMonitorFrontendOrigin,
              credentials: true,
            },
          }
        : {}),
      proxy,
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  }
})
