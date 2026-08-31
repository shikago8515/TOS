// @vitest-environment jsdom

import { createApp, nextTick, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  askGlobalRunObserverAssistant: vi.fn(),
  requestGlobalRunObserverEvidence: vi.fn(),
}))

vi.mock('../../../api/runObserverApi', () => apiMocks)

import type { GlobalRunAssistantAnswer, RunObserverRun } from '../runMonitorTypes'
import GlobalRunAssistantPanel from './GlobalRunAssistantPanel.vue'

const canonicalRunKey = 'a'.repeat(64)
let mountedApps: App<Element>[] = []

function runFixture(): RunObserverRun {
  return {
    canonicalRunKey,
    sourceSystem: 'tos',
    environment: 'desktop',
    instanceId: 'helper-a',
    deviceId: 'device-a',
    workspaceId: 'workspace-a',
    runId: 'run-a',
    attemptId: 'attempt-a',
    moduleId: 'packing-list',
    batchId: '',
    tenantId: 'tenant-a',
    organizationId: '',
    ownerUserId: 'user-jane',
    ownerName: 'Jane',
    sequence: 1,
    status: 'failed',
    message: '下载超时',
    progressPercent: null,
    currentStepId: '',
    currentStepName: '下载箱单',
    startedAt: '2026-08-28T01:00:00Z',
    finishedAt: '2026-08-28T01:02:00Z',
    lastEventAt: '2026-08-28T01:02:00Z',
    lastHeartbeatAt: '',
    errorFingerprint: 'timeout',
    outcomeCategory: 'technical_failure',
    completionReason: 'timeout',
    failureDomain: 'technical',
    initiator: 'user',
    analysisPolicy: 'automatic',
    analysisReason: '',
    completedCount: null,
    missingCount: null,
    totalCount: null,
    businessStatus: 'not_applicable',
    businessNote: '',
    businessReviewedBy: '',
    businessReviewedByName: '',
    businessReviewedAt: '',
  }
}

function answerFixture(overrides: Partial<GlobalRunAssistantAnswer> = {}): GlobalRunAssistantAnswer {
  return {
    text: 'Jane 最近共有 2 次运行，其中 1 次需要关注。',
    requiresDisambiguation: false,
    candidates: [],
    requester: { userId: 'admin-a', name: 'Admin' },
    subject: {
      userId: 'user-jane', name: 'Jane', latestRunAt: '2026-08-28T01:02:00Z',
      deviceIds: ['device-a'], workspaceIds: ['workspace-a'],
    },
    range: { start: '2026-08-21T00:00:00Z', end: '2026-08-28T00:00:00Z' },
    summary: {
      ok: true,
      tenantId: 'tenant-a', userId: 'user-jane',
      range: { start: '2026-08-21T00:00:00Z', end: '2026-08-28T00:00:00Z' },
      totalRuns: 2, failureRuns: 1,
      statusCounts: { success: 1, failed: 1 },
      topFailureModules: [{ moduleId: 'packing-list', count: 1 }],
      topFingerprints: [{ fingerprint: 'timeout', count: 1 }],
      recentFailures: [runFixture()],
    },
    runs: [runFixture()],
    toolTrace: [
      { tool: 'resolve_user', status: 'succeeded', count: 1, failureRuns: null },
      { tool: 'aggregate_user_failures', status: 'succeeded', count: null, failureRuns: 1 },
    ],
    ...overrides,
  }
}

function mount(canRequestEvidence: boolean): void {
  const root = document.createElement('div')
  document.body.append(root)
  const app = createApp(GlobalRunAssistantPanel, { canRequestEvidence })
  app.mount(root)
  mountedApps.push(app)
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await nextTick()
  await new Promise((resolve) => window.setTimeout(resolve, 0))
  await nextTick()
}

function click(element: Element | null): void {
  if (!element) throw new Error('Expected clickable element')
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  if (!element) throw new Error('Expected input element')
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  document.body.innerHTML = ''
  apiMocks.askGlobalRunObserverAssistant.mockReset()
  apiMocks.requestGlobalRunObserverEvidence.mockReset()
})

afterEach(() => {
  mountedApps.forEach((app) => app.unmount())
  mountedApps = []
  document.body.innerHTML = ''
})

describe('GlobalRunAssistantPanel', () => {
  it('asks without a selected run and renders grounded summary, runs, and tool trace', async () => {
    apiMocks.askGlobalRunObserverAssistant.mockResolvedValue(answerFixture())
    mount(false)

    const example = [...document.querySelectorAll('.global-assistant__examples button')]
      .find((button) => button.textContent?.includes('Jane 最近七天有什么错误')) || null
    click(example)
    await flushUi()

    expect(apiMocks.askGlobalRunObserverAssistant).toHaveBeenCalledWith({
      question: 'Jane 最近七天有什么错误',
      userId: undefined,
      deviceId: undefined,
      workspaceId: undefined,
      dateFrom: undefined,
      dateTo: undefined,
    })
    expect(document.body.textContent).toContain('Jane 最近共有 2 次运行')
    expect(document.body.textContent).toContain('packing-list · 1 次')
    expect(document.body.textContent).toContain('下载超时')
    expect(document.body.textContent).toContain('汇总错误')
    expect(document.querySelector('.evidence-trigger')).toBeNull()
  })

  it('renders ambiguous candidates and repeats the same question with the chosen user', async () => {
    apiMocks.askGlobalRunObserverAssistant
      .mockResolvedValueOnce(answerFixture({
        text: '匹配到多个用户，请先确认。',
        requiresDisambiguation: true,
        candidates: [
          { userId: 'jane-a', name: 'Jane A', latestRunAt: '', deviceIds: ['a'], workspaceIds: [] },
          { userId: 'jane-b', name: 'Jane B', latestRunAt: '', deviceIds: ['b'], workspaceIds: [] },
        ],
        subject: null,
        summary: null,
        runs: [],
      }))
      .mockResolvedValueOnce(answerFixture())
    mount(false)

    setValue(document.querySelector('[data-testid="global-question"]'), 'Jane 最近七天有什么错误')
    await nextTick()
    click(document.querySelector('[data-testid="global-submit"]'))
    await flushUi()
    click(document.querySelector('.candidate-button'))
    await flushUi()

    expect(apiMocks.askGlobalRunObserverAssistant).toHaveBeenCalledTimes(2)
    expect(apiMocks.askGlobalRunObserverAssistant.mock.calls[1][0]).toMatchObject({
      question: 'Jane 最近七天有什么错误',
      userId: 'jane-a',
    })
  })

  it('shows explicit evidence controls only with permission and queues a bounded request', async () => {
    apiMocks.askGlobalRunObserverAssistant.mockResolvedValue(answerFixture())
    apiMocks.requestGlobalRunObserverEvidence.mockResolvedValue({
      ok: true, requestId: 'evidence-1', status: 'queued', reason: '',
    })
    mount(true)

    click(document.querySelector('.global-assistant__examples button'))
    await flushUi()
    click(document.querySelector('.evidence-trigger'))
    await nextTick()
    setValue(document.querySelector('[data-testid="evidence-purpose"]'), '排查箱单下载超时')
    await nextTick()
    click(document.querySelector('[data-testid="evidence-submit"]'))
    await flushUi()

    expect(apiMocks.requestGlobalRunObserverEvidence).toHaveBeenCalledWith({
      canonicalRunKey,
      userId: 'user-jane',
      purpose: '排查箱单下载超时',
      component: 'packing-list',
      query: undefined,
      maxLines: 500,
      maxBytes: 262_144,
    })
    expect(document.body.textContent).toContain('请求已排队（evidence-1）')
  })

  it('does not report a rejected evidence response as queued', async () => {
    apiMocks.askGlobalRunObserverAssistant.mockResolvedValue(answerFixture())
    apiMocks.requestGlobalRunObserverEvidence.mockResolvedValue({
      ok: false, requestId: '', status: 'rejected', reason: 'run_not_found',
    })
    mount(true)

    click(document.querySelector('.global-assistant__examples button'))
    await flushUi()
    click(document.querySelector('.evidence-trigger'))
    await nextTick()
    setValue(document.querySelector('[data-testid="evidence-purpose"]'), '排查箱单下载超时')
    await nextTick()
    click(document.querySelector('[data-testid="evidence-submit"]'))
    await flushUi()

    expect(document.body.textContent).toContain('对应运行已不存在')
    expect(document.body.textContent).not.toContain('请求已排队（')
  })
})
