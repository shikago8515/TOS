import { describe, expect, it } from 'vitest'

import type { JesscaAgentPlanResponse, JesscaAgentRun } from './jesscaAgentApi'
import {
  applyJesscaAgentPlan,
  beginJesscaAgentConfirmation,
  buildAgentStatusMessage,
  canCancelRun,
  canConfirmRun,
  canGeneratePlan,
  createInitialJesscaAgentPageState,
  createJesscaAgentConfirmableRun,
  isTerminalAgentRunStatus,
  loadPersistedRunId,
  normalizeJesscaAgentError,
  savePersistedRunId,
  shouldPollJesscaAgentRun,
} from './jesscaAgentModel'

const awaitingRun: JesscaAgentRun = {
  runId: 'a'.repeat(32),
  status: 'awaiting_confirmation',
  goal: '核对发票',
  planVersion: 2,
  inputs: [],
  inspection: null,
  plan: {
    action: 'jessca_invoice_check',
    status: 'ready',
    requiredInputs: ['invoice', 'reference'],
    missingInputs: [],
    summary: '可执行',
    warnings: [],
  },
  modelName: 'qwen3.5:9b',
  modelDurationMs: 100,
  repairCount: 0,
  result: null,
  publicError: null,
  createdAt: '2026-08-13T00:00:00Z',
  updatedAt: '2026-08-13T00:00:00Z',
}

describe('jesscaAgentModel', () => {
  it('enables confirmation only for the in-memory token matching the current plan version', () => {
    const confirmableRun = createJesscaAgentConfirmableRun(awaitingRun, 'one-time-token', 2)

    expect(canConfirmRun(confirmableRun)).toBe(true)
    expect(canConfirmRun({ ...confirmableRun, confirmationToken: '' })).toBe(false)
    expect(canConfirmRun({ ...confirmableRun, planVersion: 0 })).toBe(false)
    expect(canConfirmRun(createJesscaAgentConfirmableRun(awaitingRun, 'one-time-token', 1))).toBe(false)
  })

  it('does not allow duplicate planning or cancellation after execution begins', () => {
    expect(canGeneratePlan({
      ...createInitialJesscaAgentPageState(),
      run: { ...awaitingRun, status: 'blocked' },
    })).toBe(true)
    expect(canGeneratePlan({
      ...createInitialJesscaAgentPageState(),
      run: awaitingRun,
      isSubmitting: true,
    })).toBe(false)
    expect(canCancelRun({ ...awaitingRun, status: 'running' })).toBe(false)
  })

  it('clears stale confirmation state when a new plan version is received', () => {
    const response: JesscaAgentPlanResponse = {
      run: { ...awaitingRun, planVersion: 3 },
      planVersion: 3,
      confirmationToken: 'new-token',
    }

    const state = applyJesscaAgentPlan({
      ...createInitialJesscaAgentPageState(),
      run: awaitingRun,
      confirmationToken: 'old-token',
      confirmationPlanVersion: 2,
    }, response)

    expect(state.confirmationToken).toBe('new-token')
    expect(state.confirmationPlanVersion).toBe(3)
    expect(canConfirmRun(createJesscaAgentConfirmableRun(
      state.run as JesscaAgentRun,
      state.confirmationToken,
      state.confirmationPlanVersion,
    ))).toBe(true)
  })

  it('consumes the in-memory token before confirmation so a repeated submission is blocked', () => {
    const state = beginJesscaAgentConfirmation({
      ...createInitialJesscaAgentPageState(),
      status: awaitingRun.status,
      run: awaitingRun,
      confirmationToken: 'one-time-token',
      confirmationPlanVersion: awaitingRun.planVersion,
    })

    expect(state.isSubmitting).toBe(true)
    expect(state.confirmationToken).toBe('')
    expect(canConfirmRun(createJesscaAgentConfirmableRun(
      state.run as JesscaAgentRun,
      state.confirmationToken,
      state.confirmationPlanVersion,
    ))).toBe(false)
  })

  it('reports blocked and restored confirmation states without restoring a token', () => {
    const blockedRun = {
      ...awaitingRun,
      status: 'blocked' as const,
      plan: {
        action: 'jessca_invoice_check' as const,
        status: 'blocked' as const,
        requiredInputs: ['invoice' as const, 'reference' as const],
        missingInputs: ['reference' as const],
        summary: '缺少参考表',
        warnings: [],
      },
    }

    expect(buildAgentStatusMessage(blockedRun)).toContain('参考表')
    expect(buildAgentStatusMessage(awaitingRun)).toContain('重新生成计划')
  })

  it('stops polling at every terminal status and normalizes unexpected errors', () => {
    expect(shouldPollJesscaAgentRun({ ...awaitingRun, status: 'planning' })).toBe(true)
    expect(shouldPollJesscaAgentRun(awaitingRun)).toBe(false)
    expect(isTerminalAgentRunStatus('succeeded')).toBe(true)
    expect(isTerminalAgentRunStatus('failed')).toBe(true)
    expect(isTerminalAgentRunStatus('cancelled')).toBe(true)
    expect(normalizeJesscaAgentError(new Error(' request failed '))).toBe('request failed')
    expect(normalizeJesscaAgentError(null)).toBe('Jessca Agent 请求失败，请稍后重试。')
  })

  it('persists only a valid run id through injected storage', () => {
    const entries = new Map<string, string>()
    const storage: Storage = {
      get length() { return entries.size },
      clear: () => entries.clear(),
      getItem: (key) => entries.get(key) ?? null,
      key: (index) => Array.from(entries.keys())[index] ?? null,
      removeItem: (key) => { entries.delete(key) },
      setItem: (key, value) => { entries.set(key, value) },
    }

    savePersistedRunId(storage, awaitingRun.runId)
    expect(loadPersistedRunId(storage)).toBe(awaitingRun.runId)
    storage.setItem('tos:jessca-agent:last-run-id', '../invalid')
    expect(loadPersistedRunId(storage)).toBeNull()
  })
})
