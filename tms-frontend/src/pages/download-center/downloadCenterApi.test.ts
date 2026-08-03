import { afterEach, describe, expect, it, vi } from 'vitest'

import {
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

  it('downloads selected files through one batch archive request', async () => {
    const requests: Array<{ input: string; init?: RequestInit }> = []
    const anchor = { href: '', rel: '', download: '', click: vi.fn(), remove: vi.fn() }
    prepareRemoteBackend()
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        body: { append: vi.fn() },
        createElement: vi.fn(() => anchor),
      },
    })
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ input: String(input), init })
      return new Response(new Blob(['zip-content'], { type: 'application/zip' }), { status: 200 })
    }) as typeof fetch
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:download-center')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)

    const selectedIds = Array.from({ length: 439 }, (_, index) => index + 1)
    await downloadDownloadCenterFiles([...selectedIds, 12])

    expect(requests[0]?.input).toContain('/api/download-center/files/batch-download')
    expect(requests[0]?.input).not.toContain('fileIds=')
    expect(requests[0]?.init?.method).toBe('POST')
    expect(requests[0]?.init?.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({ fileIds: selectedIds })
    expect(anchor.download).toMatch(/^TOS-download-center-\d{8}-\d{6}\.zip$/)
    expect(anchor.click).toHaveBeenCalledOnce()
  })
})

function prepareRemoteBackend(): void {
  vi.stubEnv('VITE_REMOTE_BACKEND_URL', 'https://tos.example.test/desktop-api/')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { pathname: '/' }, setTimeout: globalThis.setTimeout },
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
