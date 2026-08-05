import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  downloadDownloadCenterFile,
  downloadDownloadCenterFiles,
  fetchAutomationRunsFromDownloadCenter,
  fetchDownloadCenterActivities,
  fetchDownloadCenterFiles,
} from './downloadCenterApi'

const originalFetch = globalThis.fetch
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')

afterEach(() => {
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

  it('starts a single file through the browser native download flow', async () => {
    const anchor = { href: '', rel: '', download: '', click: vi.fn(), remove: vi.fn() }
    prepareRemoteBackend()
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: { append: vi.fn() },
        createElement: vi.fn(() => anchor),
      },
    })
    globalThis.fetch = vi.fn(async () => {
      throw new Error('single-file native download must not buffer through fetch')
    }) as typeof fetch

    await downloadDownloadCenterFile({
      downloadPath: '/api/download-center/files/9/download',
      fileName: 'result.xlsx',
    })

    expect(anchor.href).toBe('https://tos.example.test/desktop-api/api/download-center/files/9/download')
    expect(anchor.download).toBe('result.xlsx')
    expect(anchor.click).toHaveBeenCalledOnce()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('submits selected files through a native browser POST download', async () => {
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
    globalThis.fetch = vi.fn(async () => {
      throw new Error('batch native download must not buffer through fetch')
    }) as typeof fetch

    const selectedIds = Array.from({ length: 439 }, (_, index) => index + 1)
    await downloadDownloadCenterFiles([...selectedIds, 12])

    expect(form.action).toBe('https://tos.example.test/desktop-api/api/download-center/files/batch-download')
    expect(form.method).toBe('POST')
    expect(form.target).toBe(targetFrame.name)
    expect(targetFrame.name).toMatch(/^download-center-/)
    expect(inputs.map((input) => Number(input.value))).toEqual(selectedIds)
    expect(inputs.every((input) => input.name === 'fileId' && input.type === 'hidden')).toBe(true)
    expect(form.submit).toHaveBeenCalledOnce()
    expect(globalThis.fetch).not.toHaveBeenCalled()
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
