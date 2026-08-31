import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ElectronApi, ElectronBackendMultipartRequest } from '../../types/electronApi'
import { fallbackAppVersion } from '../version/appVersion'
import { setControlPlaneUnauthorizedHandler } from './controlPlaneClient'
import {
  buildNonJsonResponseMessage,
  buildBackendDownloadUrl,
  buildBackendEventStreamUrl,
  downloadUrlAsFile,
  getBackendBaseUrl,
  isBackendVersionMismatchMessage,
  openUrlAsBrowserDownload,
  postFormData,
  readErrorMessage,
  readResponseMessage,
  requestBackendBlob,
  requestBackendFileDownload,
  requestBackendJson,
} from './backendClient'

function stubWindow(electronAPI?: Partial<ElectronApi>, pathname = '/', hostname = ''): void {
  vi.stubGlobal('window', {
    electronAPI,
    location: {
      pathname,
      hostname,
      origin: hostname ? `http://${hostname}:5174` : '',
    },
  })
}

afterEach(() => {
  setControlPlaneUnauthorizedHandler(null)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('backendClient', () => {
  it('prefers the Electron-started backend URL', async () => {
    const startBackendServer = vi.fn().mockResolvedValue({
      success: true,
      url: 'http://127.0.0.1:8123/',
    })
    const getBackendUrl = vi.fn()
    stubWindow({ startBackendServer, getBackendUrl })

    await expect(getBackendBaseUrl()).resolves.toBe('http://127.0.0.1:8123')
    expect(getBackendUrl).not.toHaveBeenCalled()
  })

  it('builds download URLs from the configured backend base URL', async () => {
    stubWindow({
      getBackendUrl: vi.fn().mockResolvedValue('http://127.0.0.1:8000/'),
    })

    await expect(
      buildBackendDownloadUrl('/api/jane/download/result.xlsx'),
    ).resolves.toBe('http://127.0.0.1:8000/api/jane/download/result.xlsx')
  })

  it('builds local event stream URLs with the same backend routing boundary', async () => {
    stubWindow({
      getBackendUrl: vi.fn().mockResolvedValue('http://127.0.0.1:8000/'),
    })

    await expect(
      buildBackendEventStreamUrl('api/agent/threads/thread-1/events', 'local'),
    ).resolves.toBe('http://127.0.0.1:8000/api/agent/threads/thread-1/events')
  })

  it('keeps local event streams on the same-origin desktop API under /tos', async () => {
    stubWindow(undefined, '/tos/#/agent')

    await expect(
      buildBackendEventStreamUrl('/api/agent/threads/thread-1/events', 'local'),
    ).resolves.toBe('/tos/desktop-api/api/agent/threads/thread-1/events')
  })

  it('keeps Agent event streams on the configured local backend in hybrid mode', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_DEFAULTS', '1')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8123/')
    stubWindow()

    await expect(
      buildBackendEventStreamUrl('/api/agent/threads/thread-1/events', 'local'),
    ).resolves.toBe('http://127.0.0.1:8123/api/agent/threads/thread-1/events')
  })

  it('routes installer downloads to the remote backend without waiting for the local backend', async () => {
    const startBackendServer = vi.fn().mockResolvedValue({
      success: true,
      url: 'http://127.0.0.1:8123/',
    })
    stubWindow({ startBackendServer })

    await expect(
      buildBackendDownloadUrl('/api/system/config/tos-desktop-full/download'),
    ).resolves.toBe('https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/tos-desktop-full/download')
    expect(startBackendServer).not.toHaveBeenCalled()
  })

  it('routes the PO template status and file through authenticated remote Electron transports', async () => {
    const startBackendServer = vi.fn()
    const backendJsonRequest = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ available: true }),
    })
    const backendFileDownload = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {},
      bodyText: '',
      filename: 'po-auto-download-template.xlsx',
      byteLength: 42,
    })
    const fetchMock = vi.fn()
    stubWindow({ startBackendServer, backendJsonRequest, backendFileDownload })
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestBackendJson<{ available: boolean }>({
      path: '/api/system/config/po-auto-download/template/status',
    })).resolves.toEqual({ available: true })
    await requestBackendFileDownload(
      '/api/system/config/po-auto-download/template/download',
      { fallbackFilename: 'po-auto-download-template.xlsx' },
    )

    expect(startBackendServer).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(backendJsonRequest).toHaveBeenCalledWith(expect.objectContaining({
      method: 'GET',
      path: '/api/system/config/po-auto-download/template/status',
    }))
    expect(backendFileDownload).toHaveBeenCalledWith(expect.objectContaining({
      path: '/api/system/config/po-auto-download/template/download',
      fallbackFilename: 'po-auto-download-template.xlsx',
    }))
  })

  it('prefers the packaged main-process remote endpoint over build-time defaults', async () => {
    const getRemoteBackendUrl = vi.fn().mockResolvedValue('https://configured.example.test/tos/desktop-api/')
    stubWindow({ getRemoteBackendUrl })

    await expect(getBackendBaseUrl(
      'remote',
      '/api/process-history/records',
    )).resolves.toBe('https://configured.example.test/tos/desktop-api')
  })

  it('surfaces packaged remote-mode configuration errors without falling back to localhost', async () => {
    const startBackendServer = vi.fn()
    const getBackendUrl = vi.fn()
    const getRemoteBackendUrl = vi.fn().mockRejectedValue(
      new Error('Remote backend mode requires a valid HTTPS endpoint configuration.'),
    )
    stubWindow({ startBackendServer, getBackendUrl, getRemoteBackendUrl })

    await expect(getBackendBaseUrl(
      'remote',
      '/api/process-history/records',
    )).rejects.toThrow('Remote backend mode requires a valid HTTPS endpoint configuration.')
    expect(startBackendServer).not.toHaveBeenCalled()
    expect(getBackendUrl).not.toHaveBeenCalled()
  })

  it('uses the local backend URL in dev browser mode by default', async () => {
    stubWindow()

    await expect(getBackendBaseUrl()).resolves.toBe('http://127.0.0.1:8000')
  })

  it('honors an explicit Beijing remote target inside the Hermes desktop shell', async () => {
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'http://218.240.184.58/tos/desktop-api/')
    vi.stubGlobal('window', {
      location: {
        pathname: '/',
        protocol: 'hermes-tos:',
      },
    })

    await expect(
      getBackendBaseUrl(
        'remote',
        '/api/automation/ticket-owner-statistics/scheduler/schedules',
      ),
    ).resolves.toBe('http://218.240.184.58/tos/desktop-api')
  })

  it('prefers the configured backend URL in browser mode', async () => {
    vi.stubEnv('VITE_BACKEND_URL', 'http://127.0.0.1:9000/')
    stubWindow()

    await expect(getBackendBaseUrl()).resolves.toBe('http://127.0.0.1:9000')
  })

  it('normalizes the server /tos backend base to the desktop API path for API downloads', async () => {
    vi.stubEnv('VITE_BACKEND_URL', '/tos')
    stubWindow(undefined, '/tos/#/jane')

    await expect(
      buildBackendDownloadUrl('/api/jane/download/result.xlsx'),
    ).resolves.toBe('/tos/desktop-api/api/jane/download/result.xlsx')
  })

  it('normalizes an absolute server /tos backend base to the desktop API path for API downloads', async () => {
    vi.stubEnv('VITE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos')
    stubWindow(undefined, '/tos/#/jane')

    await expect(
      buildBackendDownloadUrl('/api/process-history/files/805/download'),
    ).resolves.toBe('https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/files/805/download')
  })

  it('uses the local Python backend URL in production browser mode by default', async () => {
    vi.stubEnv('DEV', false)
    stubWindow()

    await expect(getBackendBaseUrl()).resolves.toBe('http://127.0.0.1:8000')
  })

  it('uses the same-origin TOS desktop API backend when the browser app is served under /tos', async () => {
    stubWindow(undefined, '/tos/release-updates')

    await expect(getBackendBaseUrl()).resolves.toBe('/tos/desktop-api')
  })

  it('uses the same-origin TOS desktop API for explicit local requests under /tos', async () => {
    stubWindow(undefined, '/tos/#/web-automation/scenarios/dispatch-automation')

    await expect(
      getBackendBaseUrl('local', '/api/automation/dispatch-automation/pdf-summary/extract'),
    ).resolves.toBe('/tos/desktop-api')
  })

  it('keeps explicit local requests on the local Python backend outside /tos', async () => {
    stubWindow(undefined, '/')

    await expect(
      getBackendBaseUrl('local', '/api/automation/dispatch-automation/pdf-summary/extract'),
    ).resolves.toBe('http://127.0.0.1:8000')
  })

  it('routes loopback Web Run Monitor JSON, SSE, and downloads through the same-origin identity gateway', async () => {
    stubWindow(undefined, '/', '127.0.0.1')

    await expect(
      getBackendBaseUrl('local', '/api/admin/run-observer/monitor/conversations'),
    ).resolves.toBe('http://127.0.0.1:5174')
    await expect(
      buildBackendEventStreamUrl(
        '/api/admin/run-observer/monitor/conversations/conversation-1/turn-runs/run-1/events',
        'local',
      ),
    ).resolves.toBe(
      'http://127.0.0.1:5174/api/admin/run-observer/monitor/conversations/conversation-1/turn-runs/run-1/events',
    )
    await expect(
      buildBackendDownloadUrl(
        '/api/admin/run-observer/monitor/conversations/conversation-1/evidence/evidence-1/download',
        'local',
      ),
    ).resolves.toBe(
      'http://127.0.0.1:5174/api/admin/run-observer/monitor/conversations/conversation-1/evidence/evidence-1/download',
    )
    await expect(
      getBackendBaseUrl('local', '/api/admin/run-observer/runs'),
    ).resolves.toBe('http://127.0.0.1:8000')
    await expect(
      getBackendBaseUrl('local', '/api/admin/run-observer/assistant'),
    ).resolves.toBe('http://127.0.0.1:8000')
  })

  it('does not reroute Run Monitor requests from Electron or production builds', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        getBackendUrl: vi.fn().mockResolvedValue('http://127.0.0.1:8000/'),
      },
      location: {
        pathname: '/',
        hostname: '127.0.0.1',
        origin: 'http://127.0.0.1:5174',
      },
    })
    await expect(
      getBackendBaseUrl('local', '/api/admin/run-observer/monitor/conversations'),
    ).resolves.toBe('http://127.0.0.1:8000')

    vi.stubEnv('DEV', false)
    stubWindow(undefined, '/', '127.0.0.1')
    await expect(
      getBackendBaseUrl('local', '/api/admin/run-observer/monitor/conversations'),
    ).resolves.toBe('http://127.0.0.1:8000')
  })

  it('honors an explicit local backend URL when the app is served under /tos', async () => {
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8123/')
    stubWindow(undefined, '/tos/#/web-automation/scenarios/dispatch-automation')

    await expect(
      getBackendBaseUrl('local', '/api/automation/dispatch-automation/pdf-summary/extract'),
    ).resolves.toBe('http://127.0.0.1:8123')
  })

  it('keeps shared release updates on the local backend in hybrid browser mode by default', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8000/')
    stubWindow()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockResolvedValue('{"ok":true,"records":[],"total":0}'),
    })
    vi.stubGlobal('fetch', fetchMock)

    await requestBackendJson({ path: '/api/release-updates?limit=160' })

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/api/release-updates?limit=160',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('routes automation template downloads to the shared remote backend', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8000/')
    stubWindow()

    await expect(
      buildBackendDownloadUrl('/api/automation/templates/1/download'),
    ).resolves.toBe('https://ai.tomwell.net:56130/tos/desktop-api/api/automation/templates/1/download')
  })

  it('keeps automation templates on the local backend in loopback browser development', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_DEFAULTS', '1')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8000/')
    stubWindow(undefined, '/', '127.0.0.1')

    await expect(
      getBackendBaseUrl('default', '/api/automation/templates?moduleId=shipping-automation'),
    ).resolves.toBe('http://127.0.0.1:8000')
    await expect(
      buildBackendDownloadUrl('/api/automation/templates/1/download'),
    ).resolves.toBe('http://127.0.0.1:8000/api/automation/templates/1/download')
  })

  it('routes installer metadata and installer downloads to the remote backend in hybrid browser mode', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_DEFAULTS', '1')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8000/')
    stubWindow()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockResolvedValue('{"ok":true,"packages":[]}'),
    })
    vi.stubGlobal('fetch', fetchMock)

    await requestBackendJson({ path: '/api/system/config/installer-versions' })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/installer-versions',
      expect.objectContaining({ method: 'GET' }),
    )
    await expect(
      buildBackendDownloadUrl('/api/system/config/automation-helper/download'),
    ).resolves.toBe('https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/automation-helper/download')
    await expect(
      buildBackendDownloadUrl('/api/system/config/tos-desktop/download'),
    ).resolves.toBe('https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/tos-desktop/download')
    await expect(
      buildBackendDownloadUrl('/api/system/config/tos-desktop-full/download'),
    ).resolves.toBe('https://ai.tomwell.net:56130/tos/desktop-api/api/system/config/tos-desktop-full/download')
  })

  it('routes OC shared data APIs to the remote backend in hybrid browser mode', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_DEFAULTS', '1')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8000/')
    stubWindow()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockResolvedValue('{"items":[],"total":0}'),
    })
    vi.stubGlobal('fetch', fetchMock)

    await requestBackendJson({ path: '/api/oc-master-data/factory-capacities?page=1&page_size=50' })
    await requestBackendJson({ path: '/api/oc-available/matrix?year=2026' })

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://ai.tomwell.net:56130/tos/desktop-api/api/oc-master-data/factory-capacities?page=1&page_size=50',
      expect.objectContaining({ method: 'GET' }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://ai.tomwell.net:56130/tos/desktop-api/api/oc-available/matrix?year=2026',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('routes the persistent Delay Report ledger to the shared remote backend in hybrid mode', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_DEFAULTS', '1')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8000/')
    stubWindow()

    await expect(
      getBackendBaseUrl('default', '/api/delay-reports?page=1&page_size=50'),
    ).resolves.toBe('https://ai.tomwell.net:56130/tos/desktop-api')
  })

  it('keeps ordinary processing APIs on the local backend in hybrid browser mode', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8000/')
    stubWindow()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockResolvedValue('{"ok":true}'),
    })
    vi.stubGlobal('fetch', fetchMock)

    await requestBackendJson({ method: 'POST', path: '/api/jane/process', body: { dryRun: true } })

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/api/jane/process',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('allows request callers to explicitly select the remote backend', async () => {
    vi.stubEnv('VITE_BACKEND_ROUTING_MODE', 'hybrid')
    vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://ai.tomwell.net:56130/tos/desktop-api/')
    vi.stubEnv('VITE_LOCAL_BACKEND_URL', 'http://127.0.0.1:8000/')
    stubWindow()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockResolvedValue('{"ok":true}'),
    })
    vi.stubGlobal('fetch', fetchMock)

    await requestBackendJson({
      path: '/api/jane/process',
      backendTarget: 'remote',
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://ai.tomwell.net:56130/tos/desktop-api/api/jane/process',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('pins blob downloads to the explicitly selected storage backend', async () => {
    stubWindow()
    const blob = new Blob(['source workbook'])
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      blob: vi.fn().mockResolvedValue(blob),
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      requestBackendBlob(
        '/api/automation/inspection-report-auto-download/batches/irad-1/source/download',
        'default',
        'http://218.240.184.58/tos/desktop-api',
      ),
    ).resolves.toBe(blob)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://218.240.184.58/tos/desktop-api/api/automation/inspection-report-auto-download/batches/irad-1/source/download',
      expect.objectContaining({ method: 'GET', credentials: 'include' }),
    )
  })

  it('streams secure remote Electron multipart uploads through the main process', async () => {
    const backendMultipartRequest = vi.fn(async (request: ElectronBackendMultipartRequest) => {
      const filePart = request.parts.find((part) => part.kind === 'file')
      expect(filePart?.kind).toBe('file')
      if (!filePart || filePart.kind !== 'file') throw new Error('missing file part')
      const chunks: number[] = []
      while (true) {
        const chunk = await filePart.readChunk(3)
        if (!chunk) break
        chunks.push(...new Uint8Array(chunk))
      }
      expect(new TextDecoder().decode(new Uint8Array(chunks))).toBe('workbook')
      request.onProgress?.(100)
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        bodyText: '{"success":true}',
      }
    })
    const xhrMock = vi.fn()
    const onProgress = vi.fn()
    stubWindow({ backendMultipartRequest })
    vi.stubGlobal('XMLHttpRequest', xhrMock)
    const formData = new FormData()
    formData.append('mode', 'strict')
    formData.append('files', new File(['workbook'], 'source.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }))

    await expect(postFormData<{ success: boolean }>({
      path: '/api/eric/process',
      formData,
      onProgress,
      baseUrl: 'https://tos.example.test/tos/desktop-api',
    })).resolves.toEqual({ success: true })

    expect(xhrMock).not.toHaveBeenCalled()
    expect(onProgress).toHaveBeenCalledWith(100)
    const request = backendMultipartRequest.mock.calls[0]?.[0]
    expect(request.path).toBe('/api/eric/process')
    expect(request.parts).toEqual(expect.arrayContaining([
      { kind: 'field', name: 'mode', value: 'strict' },
      expect.objectContaining({
        kind: 'file', name: 'files', fileIndex: 0, filename: 'source.xlsx', size: 8,
      }),
    ]))
    expect(JSON.stringify(request).toLowerCase()).not.toContain('authorization')
    expect(JSON.stringify(request)).not.toContain('tos.example.test')
  })

  it('keeps local and Web multipart uploads on XHR with credentials enabled', async () => {
    const instances: FakeXmlHttpRequest[] = []
    class FakeXmlHttpRequest {
      withCredentials = false
      status = 200
      responseText = '{"success":true}'
      upload: {
        onprogress: ((event: ProgressEvent) => void) | null
        onload: (() => void) | null
      } = { onprogress: null, onload: null }
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      onabort: (() => void) | null = null
      openedUrl = ''

      constructor() {
        instances.push(this)
      }

      open(_method: string, url: string): void {
        this.openedUrl = url
      }

      send(_body: FormData): void {
        this.upload.onload?.()
        this.onload?.()
      }

      abort(): void {
        this.onabort?.()
      }
    }
    stubWindow()
    vi.stubGlobal('XMLHttpRequest', FakeXmlHttpRequest)

    await expect(postFormData<{ success: boolean }>({
      path: '/api/eric/process',
      formData: new FormData(),
      baseUrl: 'http://127.0.0.1:8000',
    })).resolves.toEqual({ success: true })

    expect(instances).toHaveLength(1)
    expect(instances[0].withCredentials).toBe(true)
    expect(instances[0].openedUrl).toBe('http://127.0.0.1:8000/api/eric/process')
  })

  it('keeps the HTTP status on Web multipart upload errors', async () => {
    class ForbiddenXmlHttpRequest {
      withCredentials = false
      status = 403
      responseText = '{"detail":"无权上传此文件"}'
      upload = {
        onprogress: null as ((event: ProgressEvent) => void) | null,
        onload: null as (() => void) | null,
      }
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      onabort: (() => void) | null = null

      open(): void {}

      send(): void {
        this.upload.onload?.()
        this.onload?.()
      }

      abort(): void {
        this.onabort?.()
      }
    }
    stubWindow()
    vi.stubGlobal('XMLHttpRequest', ForbiddenXmlHttpRequest)

    await expect(postFormData({
      path: '/api/eric/process',
      formData: new FormData(),
      baseUrl: 'http://127.0.0.1:8000',
    })).rejects.toMatchObject({ message: '无权上传此文件', status: 403 })
  })

  it('streams secure remote Electron blobs through the bounded main-process transport', async () => {
    const body = new TextEncoder().encode('archived workbook').buffer
    const backendBlobRequest = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      bodyText: '',
      body,
      byteLength: body.byteLength,
    })
    const fetchMock = vi.fn()
    stubWindow({ backendBlobRequest })
    vi.stubGlobal('fetch', fetchMock)

    const blob = await requestBackendBlob(
      '/api/process-history/files/file-1/download',
      'remote',
      'https://tos.example.test/tos/desktop-api',
    )

    expect(await blob.text()).toBe('archived workbook')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(backendBlobRequest).toHaveBeenCalledWith(expect.objectContaining({
      method: 'GET',
      path: '/api/process-history/files/file-1/download',
    }))
  })

  it('saves secure remote Electron downloads in the main process without renderer blobs or paths', async () => {
    const backendFileDownload = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {},
      bodyText: '',
      filename: 'result.xlsx',
      byteLength: 42,
    })
    const fetchMock = vi.fn()
    stubWindow({ backendFileDownload })
    vi.stubGlobal('fetch', fetchMock)

    await downloadUrlAsFile(
      'https://tos.example.test/tos/desktop-api/api/process-history/files/file-1/download',
      'result.xlsx',
    )

    expect(fetchMock).not.toHaveBeenCalled()
    expect(backendFileDownload).toHaveBeenCalledWith(expect.objectContaining({
      path: '/api/process-history/files/file-1/download',
      fallbackFilename: 'result.xlsx',
    }))
    const serializedRequest = JSON.stringify(backendFileDownload.mock.calls[0]?.[0])
    expect(serializedRequest).not.toContain('tos.example.test')
    expect(serializedRequest).not.toMatch(/[A-Z]:\\/i)
  })

  it('forwards only the allowlisted batch-download JSON shape to the remote Electron file channel', async () => {
    const backendFileDownload = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {},
      bodyText: '',
      filename: 'TOS-files.zip',
      byteLength: 42,
    })
    const fetchMock = vi.fn()
    stubWindow({ backendFileDownload })
    vi.stubGlobal('fetch', fetchMock)

    await requestBackendFileDownload('/api/download-center/files/batch-download', {
      backendTarget: 'remote',
      baseUrl: 'https://tos.example.test/tos/desktop-api',
      fallbackFilename: 'TOS-files.zip',
      method: 'POST',
      body: { fileIds: [4, 9] },
    })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(backendFileDownload).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST',
      path: '/api/download-center/files/batch-download',
      body: { fileIds: [4, 9] },
      fallbackFilename: 'TOS-files.zip',
    }))
  })

  it('triggers the shared login reset when an Electron batch download returns 401', async () => {
    const backendFileDownload = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ detail: '登录状态已失效' }),
    })
    const clearIdentitySession = vi.fn().mockResolvedValue({ success: true })
    const unauthorizedHandler = vi.fn()
    setControlPlaneUnauthorizedHandler(unauthorizedHandler)
    stubWindow({ backendFileDownload, clearIdentitySession })

    await expect(requestBackendFileDownload('/api/download-center/files/batch-download', {
      baseUrl: 'https://tos.example.test/tos/desktop-api',
      method: 'POST',
      body: { fileIds: [9] },
    })).rejects.toMatchObject({ message: '登录状态已失效', status: 401 })
    await Promise.resolve()

    expect(clearIdentitySession).toHaveBeenCalledOnce()
    expect(unauthorizedHandler).toHaveBeenCalledOnce()
  })

  it('keeps the HTTP status on remote Electron binary download errors', async () => {
    const backendFileDownload = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ detail: '结果文件不存在' }),
    })
    stubWindow({ backendFileDownload })

    await expect(downloadUrlAsFile(
      'https://tos.example.test/tos/desktop-api/api/process-history/files/file-1/download',
      'result.xlsx',
    )).rejects.toMatchObject({ message: '结果文件不存在', status: 404 })
  })

  it('routes secure remote Electron JSON requests through the main process without renderer credentials', async () => {
    const backendJsonRequest = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ records: [{ id: 7 }] }),
    })
    const fetchMock = vi.fn()
    stubWindow({ backendJsonRequest })
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestBackendJson<{ records: Array<{ id: number }> }>({
      method: 'POST',
      path: '/api/process-history/records',
      body: { moduleId: 'jane' },
      timeoutMs: 4567,
      baseUrl: 'https://tos.example.test/tos/desktop-api',
    })).resolves.toEqual({ records: [{ id: 7 }] })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(backendJsonRequest).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/process-history/records',
      body: { moduleId: 'jane' },
      timeoutMs: 4567,
    })
    const serializedRequest = JSON.stringify(backendJsonRequest.mock.calls[0]?.[0])
    expect(serializedRequest.toLowerCase()).not.toContain('authorization')
    expect(serializedRequest.toLowerCase()).not.toContain('cookie')
    expect(serializedRequest).not.toContain('tos.example.test')
  })

  it('keeps Electron loopback JSON requests on the existing direct local transport', async () => {
    const backendJsonRequest = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockResolvedValue('{"ok":true}'),
    })
    stubWindow({ backendJsonRequest })
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestBackendJson({
      path: '/api/health',
      baseUrl: 'http://127.0.0.1:8000',
    })).resolves.toEqual({ ok: true })

    expect(backendJsonRequest).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/api/health',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('keeps secure remote Web JSON requests on the browser fetch transport', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockResolvedValue('{"ok":true}'),
    })
    stubWindow()
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestBackendJson({
      path: '/api/health',
      baseUrl: 'https://tos.example.test/tos/desktop-api',
    })).resolves.toEqual({ ok: true })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://tos.example.test/tos/desktop-api/api/health',
      expect.objectContaining({ method: 'GET', credentials: 'include' }),
    )
  })

  it('uses browser credentials and triggers the shared login reset on Web 401 responses', async () => {
    const unauthorizedHandler = vi.fn()
    setControlPlaneUnauthorizedHandler(unauthorizedHandler)
    stubWindow()
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      detail: '登录状态已失效',
    }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestBackendJson({
      path: '/api/process-history/records',
      baseUrl: 'https://tos.example.test/tos/desktop-api',
    })).rejects.toMatchObject({ message: '登录状态已失效', status: 401 })
    await Promise.resolve()

    expect(fetchMock).toHaveBeenCalledWith(
      'https://tos.example.test/tos/desktop-api/api/process-history/records',
      expect.objectContaining({ credentials: 'include' }),
    )
    expect(unauthorizedHandler).toHaveBeenCalledOnce()
  })

  it('refuses insecure remote Electron JSON bases instead of bypassing the authenticated IPC transport', async () => {
    const backendJsonRequest = vi.fn()
    const fetchMock = vi.fn()
    stubWindow({ backendJsonRequest })
    vi.stubGlobal('fetch', fetchMock)

    await expect(requestBackendJson({
      path: '/api/health',
      baseUrl: 'http://218.240.184.58/tos/desktop-api',
    })).rejects.toThrow('HTTPS /tos/desktop-api')

    expect(backendJsonRequest).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves FastAPI 401 details returned through the Electron transport', async () => {
    const backendJsonRequest = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ detail: '登录状态已失效' }),
    })
    const clearIdentitySession = vi.fn().mockResolvedValue({ success: true })
    const unauthorizedHandler = vi.fn()
    setControlPlaneUnauthorizedHandler(unauthorizedHandler)
    stubWindow({ backendJsonRequest, clearIdentitySession })

    await expect(requestBackendJson({
      path: '/api/process-history/records',
      baseUrl: 'https://tos.example.test/tos/desktop-api',
    })).rejects.toMatchObject({ message: '登录状态已失效', status: 401 })
    await Promise.resolve()

    expect(clearIdentitySession).toHaveBeenCalledOnce()
    expect(unauthorizedHandler).toHaveBeenCalledOnce()
  })

  it('returns fallback text for non-Error failures', () => {
    expect(readErrorMessage('network failed', 'fallback message')).toBe(
      'fallback message',
    )
  })

  it('formats FastAPI validation details', () => {
    expect(
      readResponseMessage({
        detail: [
          {
            loc: ['body', 'price_files'],
            msg: 'Field required',
          },
        ],
      }),
    ).toBe('缺少必传字段 price_files')
  })

  it('reads a structured FastAPI detail message', () => {
    expect(readResponseMessage({
      detail: {
        message: '部分 PDF 无法可靠识别。',
        details: [{ fileName: 'SO 001.pdf' }],
      },
    })).toBe('部分 PDF 无法可靠识别。')
  })

  it('turns FastAPI API 404 into an actionable backend compatibility message', () => {
    expect(
      readResponseMessage(
        { detail: 'Not Found' },
        { status: 404, path: '/api/draft-packing-compare/process' },
      ),
    ).toBe('当前后端版本缺少此接口，请重启 TOS 或等待后端切换完成')
  })

  it('turns fetch network failures into a localized backend connection message', async () => {
    stubWindow()
    const path = '/api/release-updates?limit=160'
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    await expect(
      requestBackendJson({ path }),
    ).rejects.toThrow('无法连接 TOS 后端服务')
  })

  it('turns non-JSON backend responses into an actionable message', async () => {
    expect(
      buildNonJsonResponseMessage({
        status: 500,
        path: '/api/run-shipping-file',
        preview: '<html>executor crashed</html>',
      }),
    ).toContain('接口返回内容不是系统可识别的 JSON（HTTP 500，接口：/api/run-shipping-file）')
  })

  it('turns malformed successful JSON responses into an actionable backend response message', async () => {
    stubWindow()
    const path = '/api/automation/credentials/po-auto-download'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: vi.fn().mockResolvedValue('null{"ok":true}'),
    }))

    await expect(
      requestBackendJson({ method: 'PUT', path, body: { username: 'user', password: 'test-password' } }),
    ).rejects.toThrow(`接口返回内容不是系统可识别的 JSON（HTTP 200，接口：${path}）`)
    await expect(
      requestBackendJson({ method: 'PUT', path, body: { username: 'user', password: 'test-password' } }),
    ).rejects.not.toThrow(/JSON\.parse|unexpected non-whitespace/i)
  })

  it('turns missing installer downloads into an error without navigating away', async () => {
    stubWindow()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      detail: 'TOS 自动化助手安装包未上传，请先生成并上传到 MinIO。',
    }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    })))

    await expect(
      downloadUrlAsFile(
        'http://127.0.0.1:8000/api/system/config/automation-helper/download',
        'TOS-Automation-Helper-Setup.exe',
      ),
    ).rejects.toThrow('TOS 自动化助手安装包未上传')
  })

  it('opens large installer downloads through the browser download manager without fetching the file as a blob', async () => {
    const fetchMock = vi.fn()
    const anchor = {
      href: '',
      rel: '',
      download: '',
      style: { display: '' },
      click: vi.fn(),
      remove: vi.fn(),
    }
    const documentMock = {
      createElement: vi.fn(() => anchor),
      body: { append: vi.fn() },
    }
    vi.stubGlobal('document', documentMock)
    vi.stubGlobal('fetch', fetchMock)

    await openUrlAsBrowserDownload(
      '/tos/desktop-api/api/system/config/automation-helper/download',
      'TOS-Automation-Helper-Setup.exe',
    )

    expect(fetchMock).not.toHaveBeenCalled()
    expect(documentMock.createElement).toHaveBeenCalledWith('a')
    expect(anchor.download).toBe('TOS-Automation-Helper-Setup.exe')
    expect(anchor.style.display).toBe('none')
    expect(anchor.click).toHaveBeenCalledTimes(1)
    expect(anchor.remove).toHaveBeenCalledTimes(1)
  })

  it('routes large remote Electron downloads through the main process instead of an anchor', async () => {
    const backendFileDownload = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {},
      bodyText: '',
      filename: 'TOS-Desktop-Setup.exe',
    })
    const anchor = { click: vi.fn() }
    const documentMock = {
      createElement: vi.fn(() => anchor),
      body: { append: vi.fn() },
    }
    stubWindow({ backendFileDownload })
    vi.stubGlobal('document', documentMock)

    await openUrlAsBrowserDownload(
      '/tos/desktop-api/api/system/config/tos-desktop/download',
      'TOS-Desktop-Setup.exe',
    )

    expect(documentMock.createElement).not.toHaveBeenCalled()
    expect(backendFileDownload).toHaveBeenCalledWith(expect.objectContaining({
      path: '/api/system/config/tos-desktop/download',
      fallbackFilename: 'TOS-Desktop-Setup.exe',
    }))
  })

  it('rejects failed remote Electron installer downloads instead of reporting success', async () => {
    const backendFileDownload = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ detail: '登录状态已失效' }),
    })
    stubWindow({ backendFileDownload })

    await expect(openUrlAsBrowserDownload(
      '/tos/desktop-api/api/system/config/tos-desktop/download',
      'TOS-Desktop-Setup.exe',
    )).rejects.toThrow('登录状态已失效')
  })

  it('reports status and path when an error response is not JSON', async () => {
    stubWindow()
    const path = '/api/automation/credentials/po-auto-download'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: vi.fn().mockResolvedValue('upstream temporarily unavailable'),
    }))

    await expect(
      requestBackendJson({ method: 'PUT', path, body: { username: 'user', password: 'test-password' } }),
    ).rejects.toThrow(`接口返回内容不是系统可识别的 JSON（HTTP 500，接口：${path}）`)
  })

  it('stops JSON requests when a required local backend version is stale', async () => {
    stubWindow({
      getBackendUrl: vi.fn().mockResolvedValue('http://127.0.0.1:8000/'),
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue('{"version":"0.9.8-beta.3.17"}'),
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      requestBackendJson({ path: '/api/release-updates?limit=160', requireRuntimeVersion: true }),
    ).rejects.toThrow(
      `当前后端版本未更新：后端为 0.9.8-beta.3.17，前端为 ${fallbackAppVersion}，请重启本地后端。`,
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/',
      { method: 'GET', credentials: 'include' },
    )
  })

  it('stops form uploads before XMLHttpRequest when a required local backend version is stale', async () => {
    stubWindow({
      getBackendUrl: vi.fn().mockResolvedValue('http://127.0.0.1:8000/'),
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: vi.fn().mockResolvedValue('{"version":"0.9.8-beta.3.17"}'),
    })
    const xhrMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('XMLHttpRequest', xhrMock)

    await expect(
      postFormData({
        path: '/api/tms-finance/work-sales/process',
        formData: new FormData(),
        requireRuntimeVersion: true,
      }),
    ).rejects.toThrow(
      `当前后端版本未更新：后端为 0.9.8-beta.3.17，前端为 ${fallbackAppVersion}，请重启本地后端。`,
    )
    expect(xhrMock).not.toHaveBeenCalled()
  })

  it('identifies backend version mismatch messages', () => {
    expect(
      isBackendVersionMismatchMessage(
        `当前后端版本未更新：后端为 0.9.8-beta.3.17，前端为 ${fallbackAppVersion}，请重启本地后端。`,
      ),
    ).toBe(true)
    expect(isBackendVersionMismatchMessage('处理失败，请重试')).toBe(false)
  })
})
