import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  deleteDownloadCenterActivities,
  deleteDownloadCenterFiles,
  downloadDownloadCenterFile,
  downloadDownloadCenterFiles,
  fetchAutomationRunsFromDownloadCenter,
  fetchDownloadCenterActivities,
  fetchDownloadCenterFiles,
  fetchDownloadCenterSummary,
} from './downloadCenterApi'

const originalFetch = globalThis.fetch
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')

afterEach(() => {
  vi.useRealTimers()
  globalThis.fetch = originalFetch
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'window')
  }
  if (originalDocumentDescriptor) {
    Object.defineProperty(globalThis, 'document', originalDocumentDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'document')
  }
})

describe('downloadCenterApi', () => {
  it('queries all Excel and automation activity records when no type filter is selected', async () => {
    const requests: string[] = []
    prepareRemoteBackend()
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return jsonResponse({
        records: [
          activityRecord({ id: 'excel-1', activityType: 'excel' }),
          activityRecord({ id: 'automation-1', activityType: 'automation' }),
        ],
        pagination: { page: 1, pageSize: 20, total: 2 },
      })
    }) as typeof fetch

    const payload = await fetchDownloadCenterActivities({ page: 1, pageSize: 20 })

    expect(payload.records.map((record) => record.activityType)).toEqual(['excel', 'automation'])
    expect(requests[0]).toContain('/api/download-center/activities?')
    expect(requests[0]).not.toContain('activityType=')
  })

  it('queries the unified downloadable file view with server-side filters', async () => {
    const requests: string[] = []
    prepareRemoteBackend()
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return jsonResponse({
        files: [{
          id: 9,
          activityId: 'excel-1',
          fileName: 'result.xlsx',
          originalFilename: 'result.xlsx',
          fileType: 'Excel',
          downloadPath: '/api/download-center/files/9/download',
        }],
        pagination: { page: 2, pageSize: 50, total: 81 },
      })
    }) as typeof fetch

    const payload = await fetchDownloadCenterFiles({
      personId: 'jessica',
      fileType: 'Excel',
      storageProvider: 'minio',
      page: 2,
      pageSize: 50,
    })

    expect(payload.files[0]?.downloadPath).toBe('/api/download-center/files/9/download')
    expect(requests[0]).toContain('personId=jessica')
    expect(requests[0]).toContain('fileType=Excel')
    expect(requests[0]).toContain('storageProvider=minio')
    expect(payload.pagination.total).toBe(81)
  })

  it('retries a transient downloadable-file read failure', async () => {
    vi.useFakeTimers()
    let requestCount = 0
    prepareRemoteBackend()
    globalThis.fetch = (async () => {
      requestCount += 1
      if (requestCount === 1) {
        return new Response(JSON.stringify({ detail: '可下载文件暂时无法读取，请稍后重试。' }), {
          headers: { 'Content-Type': 'application/json' },
          status: 503,
        })
      }
      return jsonResponse({
        files: [{ id: 9, fileName: 'result.xlsx' }],
        pagination: { page: 1, pageSize: 20, total: 1 },
      })
    }) as typeof fetch

    const request = fetchDownloadCenterFiles({ page: 1, pageSize: 20 })
    await vi.runAllTimersAsync()
    const payload = await request

    expect(requestCount).toBe(2)
    expect(payload.files).toHaveLength(1)
  })

  it('uses the same filters for the summary and file list', async () => {
    const requests: string[] = []
    prepareRemoteBackend()
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return jsonResponse({
        summary: {
          totalActivities: 0,
          moduleCount: 0,
          todayNew: 0,
          downloadableFiles: 0,
          failedActivities: 0,
        },
      })
    }) as typeof fetch

    await fetchDownloadCenterSummary({
      view: 'files',
      status: 'failed',
      personId: 'jessica',
      fileType: 'PDF',
      storageProvider: 'minio',
      adminMode: true,
    })

    expect(requests[0]).toContain('view=files')
    expect(requests[0]).toContain('status=failed')
    expect(requests[0]).toContain('personId=jessica')
    expect(requests[0]).toContain('fileType=PDF')
    expect(requests[0]).toContain('storageProvider=minio')
    expect(requests[0]).toContain('admin=true')
  })

  it('marks administrator reads and sends explicit batch delete requests', async () => {
    const requests: Array<{ url: string; method: string; body: string }> = []
    prepareRemoteBackend()
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: String(init?.method || 'GET'),
        body: String(init?.body || ''),
      })
      if (String(input).includes('/activities?')) {
        return jsonResponse({ records: [], pagination: { page: 1, pageSize: 20, total: 0 } })
      }
      return jsonResponse({ deletedCount: 2 })
    }) as typeof fetch

    await fetchDownloadCenterActivities({ adminMode: true })
    await deleteDownloadCenterFiles([4, 9])
    await deleteDownloadCenterActivities(['run-4', 'run-9'])

    expect(requests[0]?.url).toContain('admin=true')
    expect(requests[1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(requests[1]?.body || '{}')).toEqual({ fileIds: [4, 9] })
    expect(requests[2]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(requests[2]?.body || '{}')).toEqual({ activityIds: ['run-4', 'run-9'] })
  })

  it('keeps module automation recovery on the new download center endpoint', async () => {
    const requests: string[] = []
    prepareRemoteBackend()
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return jsonResponse({
        records: [activityRecord({ id: 'run-1', moduleId: 'packing-list-auto-download' })],
        pagination: { page: 1, pageSize: 8, total: 1 },
      })
    }) as typeof fetch

    const payload = await fetchAutomationRunsFromDownloadCenter({
      automationId: 'packing-list-auto-download',
      pageSize: 8,
    })

    expect(payload.runs[0]?.runId).toBe('run-1')
    expect(requests[0]).toContain('moduleId=packing-list-auto-download')
    expect(requests[0]).toContain('activityType=automation')
  })

  it('preflights a single file before starting the browser native download flow', async () => {
    const anchor = { href: '', rel: '', download: '', click: vi.fn(), remove: vi.fn() }
    prepareRemoteBackend()
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: { append: vi.fn() },
        createElement: vi.fn(() => anchor),
      },
    })
    globalThis.fetch = vi.fn(async () => jsonResponse({ ok: true, fileCount: 1 })) as typeof fetch

    await downloadDownloadCenterFile({
      downloadPath: '/api/download-center/files/9/download',
      fileName: 'result.xlsx',
    })

    expect(anchor.href).toBe('https://tos.example.test/desktop-api/api/download-center/files/9/download')
    expect(anchor.download).toBe('result.xlsx')
    expect(anchor.click).toHaveBeenCalledOnce()
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://tos.example.test/desktop-api/api/download-center/files/9/download-readiness',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('preflights selected files before a native browser POST download', async () => {
    const inputs: Array<{ type: string; name: string; value: string }> = []
    const targetFrame = {
      name: '',
      hidden: false,
      setAttribute: vi.fn(),
      remove: vi.fn(),
    }
    const form = {
      action: '',
      method: '',
      target: '',
      hidden: false,
      acceptCharset: '',
      append: vi.fn((input: { type: string; name: string; value: string }) => inputs.push(input)),
      submit: vi.fn(),
      remove: vi.fn(),
    }
    prepareRemoteBackend()
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: { append: vi.fn() },
        createElement: vi.fn((tagName: string) => {
          if (tagName === 'iframe') return targetFrame
          if (tagName === 'form') return form
          return { type: '', name: '', value: '' }
        }),
      },
    })
    globalThis.fetch = vi.fn(async () => jsonResponse({ ok: true, fileCount: 439 })) as typeof fetch

    const selectedIds = Array.from({ length: 439 }, (_, index) => index + 1)
    await downloadDownloadCenterFiles([...selectedIds, 12])

    expect(form.action).toBe('https://tos.example.test/desktop-api/api/download-center/files/batch-download')
    expect(form.method).toBe('POST')
    expect(form.target).toBe(targetFrame.name)
    expect(targetFrame.name).toMatch(/^download-center-/)
    expect(inputs.map((input) => Number(input.value))).toEqual(selectedIds)
    expect(inputs.every((input) => input.name === 'fileId' && input.type === 'hidden')).toBe(true)
    expect(form.submit).toHaveBeenCalledOnce()
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://tos.example.test/desktop-api/api/download-center/files/batch-download-readiness',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ fileIds: selectedIds }),
      }),
    )
  })

  it('does not start a native download when the readiness request is unauthorized', async () => {
    const anchor = { href: '', rel: '', download: '', click: vi.fn(), remove: vi.fn() }
    prepareRemoteBackend()
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: { append: vi.fn() },
        createElement: vi.fn(() => anchor),
        cookie: '',
      },
    })
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ detail: '登录状态已失效' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch

    await expect(downloadDownloadCenterFile({
      downloadPath: '/api/download-center/files/9/download',
      fileName: 'result.xlsx',
    })).rejects.toThrow('登录状态已失效')

    expect(anchor.click).not.toHaveBeenCalled()
  })

  it('falls back to the native flow when the previous server lacks readiness', async () => {
    const anchor = { href: '', rel: '', download: '', click: vi.fn(), remove: vi.fn() }
    prepareRemoteBackend()
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: { append: vi.fn() },
        createElement: vi.fn(() => anchor),
      },
    })
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ detail: 'Not Found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch

    await downloadDownloadCenterFile({
      downloadPath: '/api/download-center/files/9/download',
      fileName: 'result.xlsx',
    })

    expect(anchor.click).toHaveBeenCalledOnce()
  })

  it('routes remote Electron single and batch downloads through the main process', async () => {
    const backendFileDownload = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: {},
      bodyText: '',
      filename: 'saved.zip',
      byteLength: 42,
    })
    const createElement = vi.fn()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: {
          backendFileDownload,
          getRemoteBackendUrl: vi.fn().mockResolvedValue('https://tos.example.test/tos/desktop-api'),
        },
        location: { pathname: '/', hostname: 'tos.example.test' },
        setTimeout: vi.fn(),
      },
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { body: { append: vi.fn() }, createElement },
    })
    globalThis.fetch = vi.fn() as typeof fetch

    await downloadDownloadCenterFile({
      downloadPath: '/api/download-center/files/9/download',
      fileName: 'result.xlsx',
    }, undefined, true)
    await downloadDownloadCenterFiles([9, 4, 9], undefined, true)

    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(createElement).not.toHaveBeenCalled()
    expect(backendFileDownload).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: 'GET',
      path: '/api/download-center/files/9/download?admin=true',
      fallbackFilename: 'result.xlsx',
    }))
    expect(backendFileDownload).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: 'POST',
      path: '/api/download-center/files/batch-download?admin=true',
      fallbackFilename: 'TOS-download-center.zip',
      body: { fileIds: [9, 4] },
    }))
    expect(JSON.stringify(backendFileDownload.mock.calls)).not.toContain('tos.example.test')
  })
})

function prepareRemoteBackend(): void {
  vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://tos.example.test/desktop-api/')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { pathname: '/' }, setTimeout: vi.fn() },
  })
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json' },
    status: 200,
  })
}

function activityRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'run-1',
    moduleId: 'shipping-automation',
    moduleName: '验货报告下载',
    personId: 'jessica',
    activityType: 'automation',
    activityTypeLabel: '浏览器自动化',
    activityName: '自动下载',
    status: 'success',
    statusLabel: '成功',
    message: '',
    technicalMessage: '',
    durationMs: 1000,
    startedAt: '2026-07-29T01:00:00',
    finishedAt: '2026-07-29T01:00:01',
    createdAt: '2026-07-29T01:00:00',
    updatedAt: '2026-07-29T01:00:01',
    startedAtBeijing: '2026-07-29 09:00:00',
    finishedAtBeijing: '2026-07-29 09:00:01',
    createdAtBeijing: '2026-07-29 09:00:00',
    updatedAtBeijing: '2026-07-29 09:00:01',
    sourceSystem: 'web-automation',
    fileCount: 1,
    downloadableFileCount: 1,
    totalFileSize: 100,
    ...overrides,
  }
}
