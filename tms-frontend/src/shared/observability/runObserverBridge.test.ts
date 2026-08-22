import { beforeEach, describe, expect, it, vi } from 'vitest'

const backendMocks = vi.hoisted(() => ({
  requestBackendJson: vi.fn(async (_request: { body: Record<string, unknown>; path: string }) => ({ ok: true })),
}))

vi.mock('../api/backendClient', () => backendMocks)

import {
  recordRunFinishedFailOpen,
  recordRunStartedFailOpen,
} from './runObserverBridge'

describe('runObserverBridge', () => {
  beforeEach(() => {
    backendMocks.requestBackendJson.mockClear()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: {
          getRunObserverContext: vi.fn(async () => ({
            success: true,
            instanceId: 'tos-helper-test-instance',
            helperVersion: '1.0.0',
          })),
        },
        location: { pathname: '/' },
      },
    })
  })

  it('serializes start, safe stored artifacts, and terminal with stable sequences', async () => {
    const start = recordRunStartedFailOpen({
      runId: 'run-123',
      moduleId: 'packing-list-auto-download',
      startedAt: '2026-08-13T01:00:00.000Z',
    })
    const finish = recordRunFinishedFailOpen({
      run: {
        runId: 'run-123',
        moduleId: 'packing-list-auto-download',
        finishedAt: '2026-08-13T01:05:00.000Z',
      },
      status: 'success',
      message: 'completed',
      result: { attemptId: 'attempt-123' },
      resultFiles: [{
        id: 88,
        originalFilename: 'preview.pdf',
        fileRole: 'result_pdf',
        fileSize: 4096,
        contentType: 'application/pdf',
        sha256: 'c'.repeat(64),
      }, {
        id: 27,
        originalFilename: '..\\result.xlsx',
        fileRole: 'result_excel',
        fileSize: 2048,
        sha256: 'a'.repeat(64),
        // These internal fields model the backend response and must never enter the event payload.
        bucket: 'private-bucket',
        objectKey: 'private/object.xlsx',
        downloadPath: '/api/automation/run-files/27/download?sign=secret',
      } as never, {
        id: 3,
        originalFilename: 'summary.json',
        fileRole: 'result_json',
        fileSize: 64,
        sha256: 'b'.repeat(64),
      }],
    })

    await Promise.all([start, finish])

    const bodies = backendMocks.requestBackendJson.mock.calls.map(([request]) => request.body)
    expect(bodies.map(body => body.type)).toEqual([
      'run.started',
      'run.artifact',
      'run.artifact',
      'run.succeeded',
    ])
    expect(bodies.map(body => body.sequence)).toEqual([0, 1, 2, 3])
    expect(bodies[1]?.payload).toEqual({
      fileId: '3',
      artifactRef: 'tos-download-center:file:3',
      displayName: 'summary.json',
      role: 'result_json',
      contentType: 'application/octet-stream',
      size: 64,
      sha256: 'b'.repeat(64),
      adminPath: '/admin/download-center?view=files',
    })
    expect(bodies[2]?.payload).toEqual({
      fileId: '27',
      artifactRef: 'tos-download-center:file:27',
      displayName: 'result.xlsx',
      role: 'result_excel',
      contentType: 'application/octet-stream',
      size: 2048,
      sha256: 'a'.repeat(64),
      adminPath: '/admin/download-center?view=files',
    })
    expect(JSON.stringify(bodies.slice(1, 3))).not.toMatch(/bucket|objectKey|signed|sign=|downloadPath/)
    expect(bodies.every(body => body.instanceId === 'tos-helper-test-instance')).toBe(true)
  })

  it('uploads bounded local diagnostics before a failed terminal event', async () => {
    const collectRunDiagnostic = vi.fn(async (_input: {
      artifacts?: Array<Record<string, unknown>>
      attemptId: string
      moduleId: string
      runId: string
      trigger: string
    }) => ({
      success: true,
      bundle: {
        bundleId: 'bundle-1234',
        logs: [{ message: 'run-456 failed at step 2' }],
      },
    }))
    const acknowledgeRunDiagnostic = vi.fn(async () => ({ success: true }))
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: {
          acknowledgeRunDiagnostic,
          collectRunDiagnostic,
          getRunObserverContext: vi.fn(async () => ({
            success: true,
            instanceId: 'tos-helper-test-instance',
            helperVersion: '1.0.0',
          })),
          listPendingRunDiagnostics: vi.fn(async () => []),
        },
        location: { pathname: '/' },
      },
    })

    await recordRunFinishedFailOpen({
      run: { runId: 'run-456', moduleId: 'shipping' },
      status: 'failed',
      message: 'failed',
      result: { attemptId: 'attempt-456', failedStepId: 'step-2' },
      resultFiles: [{
        id: 92,
        originalFilename: 'failure-report.pdf',
        fileRole: 'result_pdf',
        fileSize: 100,
        contentType: 'application/pdf',
      }, {
        id: 91,
        originalFilename: 'failure.xlsx',
        fileRole: 'result',
        fileSize: 99,
      }],
    })

    expect(collectRunDiagnostic).toHaveBeenCalledWith(expect.objectContaining({
      attemptId: 'attempt-456',
      moduleId: 'shipping',
      runId: 'run-456',
      trigger: 'failed',
    }))
    expect(collectRunDiagnostic.mock.calls[0]?.[0]?.artifacts).toEqual([{
      fileId: '91',
      name: 'failure.xlsx',
      role: 'result',
      sha256: '',
      size: 99,
    }])
    expect(backendMocks.requestBackendJson.mock.calls.map(([request]) => request.path)).toEqual([
      '/api/run-observer/events',
      '/api/run-observer/diagnostic-bundles',
      '/api/run-observer/events',
    ])
    const eventBodies = backendMocks.requestBackendJson.mock.calls
      .map(([request]) => request)
      .filter(request => request.path === '/api/run-observer/events')
      .map(request => request.body)
    expect(eventBodies.map(body => body.type)).toEqual(['run.artifact', 'run.failed'])
    expect(eventBodies.map(body => body.sequence)).toEqual([1, 2])
    expect(acknowledgeRunDiagnostic).toHaveBeenCalledWith('bundle-1234')
  })

  it('maps a user stop to canceled and skips failure diagnostics', async () => {
    const collectRunDiagnostic = vi.fn()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: {
          collectRunDiagnostic,
          getRunObserverContext: vi.fn(async () => ({
            success: true,
            instanceId: 'tos-helper-test-instance',
            helperVersion: '1.0.0',
          })),
          listPendingRunDiagnostics: vi.fn(async () => []),
        },
        location: { pathname: '/' },
      },
    })

    await recordRunFinishedFailOpen({
      run: { runId: 'run-user-stop', moduleId: 'inspection-report' },
      status: 'interrupted',
      message: '用户已停止本机执行器',
      result: { checkpoint: { stopRequested: true } },
    })

    expect(collectRunDiagnostic).not.toHaveBeenCalled()
    const terminal = backendMocks.requestBackendJson.mock.calls.at(-1)?.[0]?.body
    if (!terminal) throw new Error('missing terminal event')
    expect(terminal.type).toBe('run.canceled')
    expect(terminal.payload).toMatchObject({
      initiator: 'user',
      failureDomain: 'none',
      completionReason: 'user_stopped',
    })
  })

  it('records business missing counts without collecting a technical bundle', async () => {
    const collectRunDiagnostic = vi.fn()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: {
          collectRunDiagnostic,
          getRunObserverContext: vi.fn(async () => ({
            success: true,
            instanceId: 'tos-helper-test-instance',
            helperVersion: '1.0.0',
          })),
          listPendingRunDiagnostics: vi.fn(async () => []),
        },
        location: { pathname: '/' },
      },
    })

    await recordRunFinishedFailOpen({
      run: { runId: 'run-business-partial', moduleId: 'dispatch' },
      status: 'partial',
      message: '8 个已完成，2 个业务单号未找到',
      result: {
        completedDispatchCount: 8,
        notFoundDispatchCount: 2,
        totalDispatchCount: 10,
        failureDomain: 'business',
        completionReason: 'business_data_missing',
      },
    })

    expect(collectRunDiagnostic).not.toHaveBeenCalled()
    const terminal = backendMocks.requestBackendJson.mock.calls.at(-1)?.[0]?.body
    if (!terminal) throw new Error('missing terminal event')
    expect(terminal.type).toBe('run.partial')
    expect(terminal.payload).toMatchObject({
      failureDomain: 'business',
      completionReason: 'business_data_missing',
      completedCount: 8,
      missingCount: 2,
      totalCount: 10,
    })
  })

  it('collects diagnostics when rows are missing but no business reason is declared', async () => {
    const collectRunDiagnostic = vi.fn(async () => ({ success: false }))
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: {
          collectRunDiagnostic,
          getRunObserverContext: vi.fn(async () => ({
            success: true,
            instanceId: 'tos-helper-test-instance',
            helperVersion: '1.0.0',
          })),
          listPendingRunDiagnostics: vi.fn(async () => []),
        },
        location: { pathname: '/' },
      },
    })

    await recordRunFinishedFailOpen({
      run: { runId: 'run-unknown-partial', moduleId: 'dispatch' },
      status: 'partial',
      message: '8 个已完成，2 个原因不明确',
      result: { completedCount: 8, missingCount: 2, totalCount: 10 },
    })

    expect(collectRunDiagnostic).toHaveBeenCalledTimes(1)
    const terminal = backendMocks.requestBackendJson.mock.calls.at(-1)?.[0]?.body
    if (!terminal) throw new Error('missing terminal event')
    expect(terminal.payload).toMatchObject({
      failureDomain: 'unknown',
      completedCount: 8,
      missingCount: 2,
      totalCount: 10,
    })
    expect((terminal.payload as Record<string, unknown>).completionReason).toBeUndefined()
  })
})
