import { describe, expect, it } from 'vitest'

import type { JesscaAgentPlanResponse, JesscaAgentRun } from './jesscaAgentApi'
import {
  applyJesscaAgentPlan,
  applyJesscaAgentRun,
  beginJesscaAgentConfirmation,
  buildAgentStatusMessage,
  canCancelRun,
  clearJesscaAgentConfirmation,
  canConfirmRun,
  canGeneratePlan,
  createInitialJesscaAgentPageState,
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

function createConfirmableState() {
  return applyJesscaAgentPlan(createInitialJesscaAgentPageState(), {
    run: awaitingRun,
    planVersion: awaitingRun.planVersion,
    confirmationToken: 'one-time-token',
  })
}

describe('jesscaAgentModel', () => {
  it('enables confirmation only for a sidecar credential matching the current plan version', () => {
    const state = createConfirmableState()

    expect(canConfirmRun(state)).toBe(true)
    expect(canConfirmRun({ ...state })).toBe(false)
    expect(canConfirmRun(applyJesscaAgentPlan(createInitialJesscaAgentPageState(), {
      run: awaitingRun,
      planVersion: 2,
    }))).toBe(false)
    expect(canConfirmRun(applyJesscaAgentPlan(createInitialJesscaAgentPageState(), {
      run: awaitingRun,
      planVersion: 1,
      confirmationToken: 'one-time-token',
    }))).toBe(false)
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
    for (const status of ['planning', 'running', 'succeeded', 'failed', 'cancelled'] as const) {
      expect(canGeneratePlan({
        ...createInitialJesscaAgentPageState(),
        run: { ...awaitingRun, status },
      })).toBe(false)
    }
  })

  it('keeps credentials private when a new matching plan replaces an old plan', () => {
    const response: JesscaAgentPlanResponse = {
      run: { ...awaitingRun, planVersion: 3 },
      planVersion: 3,
      confirmationToken: 'new-token',
    }
    const state = applyJesscaAgentPlan(createConfirmableState(), response)

    expect(canConfirmRun(state)).toBe(true)
    expect(Object.keys(state)).not.toContain('confirmationToken')
    expect(Object.keys(state)).not.toContain('confirmationPlanVersion')
    expect(JSON.stringify(state)).not.toContain('new-token')
    expect(JSON.stringify({ ...state })).not.toContain('new-token')
  })

  it('consumes the sidecar token before confirmation so a repeated submission is blocked', () => {
    const preparedState = createConfirmableState()
    const attempt = beginJesscaAgentConfirmation(preparedState)

    expect(attempt?.credential.confirmationToken).toBe('one-time-token')
    expect(attempt?.state.isSubmitting).toBe(true)
    expect(canConfirmRun(preparedState)).toBe(false)
    expect(canConfirmRun(attempt?.state ?? createInitialJesscaAgentPageState())).toBe(false)
  })

  it('clears a confirmation credential before a failed planning request synchronizes an old awaiting Run', () => {
    const state = createConfirmableState()

    clearJesscaAgentConfirmation(state)

    expect(canConfirmRun(state)).toBe(false)
    expect(canConfirmRun(applyJesscaAgentRun(state, { ...awaitingRun }))).toBe(false)
  })

  it('reports blocked, confirmable, and restored confirmation states correctly', () => {
    const blockedRun: JesscaAgentRun = {
      ...awaitingRun,
      status: 'blocked',
      plan: {
        action: 'jessca_invoice_check',
        status: 'blocked',
        requiredInputs: ['invoice', 'reference'],
        missingInputs: ['reference'],
        summary: '缺少参考表',
        warnings: [],
      },
    }
    const restoredState = applyJesscaAgentRun(createInitialJesscaAgentPageState(), awaitingRun)

    expect(buildAgentStatusMessage(blockedRun)).toContain('参考表')
    expect(buildAgentStatusMessage(createConfirmableState())).toContain('可以确认')
    expect(buildAgentStatusMessage(restoredState)).toContain('重新生成计划')
  })

  it('continues a fresh credential through a same-version GET state refresh', () => {
    const refreshedState = applyJesscaAgentRun(createConfirmableState(), { ...awaitingRun })

    expect(canConfirmRun(refreshedState)).toBe(true)
    expect(buildAgentStatusMessage(refreshedState)).toContain('可以确认')
    expect(canConfirmRun(applyJesscaAgentRun(createConfirmableState(), {
      ...awaitingRun,
      planVersion: 3,
    }))).toBe(false)
  })

  it('does not retain credentials for blocked plans, plans without tokens, or plan-version mismatches', () => {
    const blockedRun: JesscaAgentRun = { ...awaitingRun, status: 'blocked' }
    expect(canConfirmRun(applyJesscaAgentPlan(createInitialJesscaAgentPageState(), {
      run: blockedRun,
      planVersion: 2,
      confirmationToken: 'one-time-token',
    }))).toBe(false)
    expect(canConfirmRun(applyJesscaAgentPlan(createInitialJesscaAgentPageState(), {
      run: awaitingRun,
      planVersion: 2,
    }))).toBe(false)
    expect(canConfirmRun(applyJesscaAgentPlan(createInitialJesscaAgentPageState(), {
      run: awaitingRun,
      planVersion: 1,
      confirmationToken: 'one-time-token',
    }))).toBe(false)
  })

  it('stops polling at every terminal status and clears credentials for terminal or incompatible states', () => {
    expect(shouldPollJesscaAgentRun({ ...awaitingRun, status: 'planning' })).toBe(true)
    expect(shouldPollJesscaAgentRun(awaitingRun)).toBe(false)
    for (const status of ['succeeded', 'failed', 'cancelled'] as const) {
      expect(isTerminalAgentRunStatus(status)).toBe(true)
      expect(canConfirmRun(applyJesscaAgentRun(createConfirmableState(), {
        ...awaitingRun,
        status,
      }))).toBe(false)
    }
    expect(canConfirmRun(applyJesscaAgentRun(createConfirmableState(), {
      ...awaitingRun,
      status: 'blocked',
    }))).toBe(false)
  })

  it('normalizes only controlled public errors without leaking arbitrary error messages', () => {
    for (const message of [
      'D:\\private\\token.txt',
      '<html>gateway token=secret</html>',
      'Bearer secret-token',
    ]) {
      expect(normalizeJesscaAgentError(new Error(message))).toBe('请求失败，请稍后重试。')
    }
    expect(normalizeJesscaAgentError(new Error('运行状态或确认信息已过期。'))).toBe(
      '运行状态或确认信息已过期。',
    )
    expect(normalizeJesscaAgentError(new Error('Jessca Agent 当前不可用，请稍后重试。'))).toBe(
      'Jessca Agent 当前不可用，请稍后重试。',
    )
    expect(normalizeJesscaAgentError({ detail: '运行状态或确认信息已过期。' })).toBe(
      '请求失败，请稍后重试。',
    )
    expect(normalizeJesscaAgentError({ message: 'Bearer secret-token' })).toBe(
      '请求失败，请稍后重试。',
    )
    expect(normalizeJesscaAgentError(null)).toBe('请求失败，请稍后重试。')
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
