import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

import {
  createLocalRunMonitorIdentityGateway,
  isAuthenticatedLocalRunMonitorRequest,
  localRunMonitorGatewayProxyPattern,
  localRunMonitorFrontendOrigin,
  localRunMonitorProxyTarget,
  readLocalIdentityGatewaySecret,
} from './runMonitorIdentityGateway'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

export default defineConfig(({ command }) => {
  const gatewaySecret = command === 'serve'
    ? readLocalIdentityGatewaySecret(repoRoot)
    : ''

  return {
    base: './',
    plugins: [
      vue(),
      createLocalRunMonitorIdentityGateway({ gatewaySecret }),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      cors: {
        origin: localRunMonitorFrontendOrigin,
        credentials: true,
      },
      proxy: {
        '/identity-api': {
          target: 'http://127.0.0.1:8080',
          changeOrigin: true,
          headers: {
            Origin: 'http://127.0.0.1:5174',
          },
          rewrite: (path) => path.replace(/^\/identity-api/, ''),
        },
        [localRunMonitorGatewayProxyPattern]: {
          target: localRunMonitorProxyTarget,
          changeOrigin: true,
          timeout: 0,
          proxyTimeout: 0,
          configure(proxy) {
            proxy.on('proxyReq', (proxyRequest, request) => {
              if (!isAuthenticatedLocalRunMonitorRequest(request)) {
                proxyRequest.destroy(new Error('Run Monitor request bypassed the local identity gateway.'))
              }
            })
          },
        },
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  }
})
