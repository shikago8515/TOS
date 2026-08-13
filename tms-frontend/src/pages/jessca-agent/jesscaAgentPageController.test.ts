import { describe, expect, it } from 'vitest'

import type { JesscaAgentRun } from './jesscaAgentApi'
import {
  JesscaAgentRequestCoordinator,
  buildJesscaAgentConfirmationFileNames,
  limitJesscaAgentUploadFiles,
  recoverJesscaAgentPlanFailure,
} from './jesscaAgentPageController'

const run = {
  runId: 'a'.repeat(32),
  status: 'awaiting_confirmation',
  goal: '核对发票',
  planVersion: 1,
  inputs: [
    { inputId: 'invoice-1', role: 'invoice', originalName: 'invoice-a.xlsx', sizeBytes: 1, sha256: 'a' },
    { inputId: 'reference-1', role: 'reference', originalName: 'reference.xlsx', sizeBytes: 1, sha256: 'b' },
    { inputId: 'tc-1', role: 'tc_invoice', originalName: 'tc-invoice.pdf', sizeBytes: 1, sha256: 'c' },
  ],
  inspection: null,
  plan: null,
  modelName: null,
  modelDurationMs: null,
  repairCount: 0,
  result: null,
  publicError: null,
  createdAt: '2026-08-13T00:00:00Z',
  updatedAt: '2026-08-13T00:00:00Z',
} satisfies JesscaAgentRun

describe('JesscaAgent page controller', () => {
  it('keeps only one polling request in flight and rejects an earlier response after a newer operation', () => {
    const coordinator = new JesscaAgentRequestCoordinator()
    const firstPoll = coordinator.beginPolling(run.runId)

    expect(firstPoll).not.toBeNull()
    expect(coordinator.beginPolling(run.runId)).toBeNull()

    const replan = coordinator.begin(run.runId)
    expect(coordinator.isCurrent(firstPoll!)).toBe(false)
    expect(coordinator.isCurrent(replan)).toBe(true)
    expect(coordinator.beginPolling(run.runId)).not.toBeNull()
    coordinator.finishPolling(firstPoll!)
    expect(coordinator.beginPolling(run.runId)).toBeNull()
  })

  it('rejects out-of-order polling results after the run reaches a terminal state', () => {
    const coordinator = new JesscaAgentRequestCoordinator()
    const runningPoll = coordinator.beginPolling(run.runId)

    coordinator.invalidate()

    expect(coordinator.isCurrent(runningPoll!)).toBe(false)
  })

  it('invalidates recovery and polling work after unmount', () => {
    const coordinator = new JesscaAgentRequestCoordinator()
    const recovery = coordinator.begin(run.runId)
    const polling = coordinator.beginPolling(run.runId)

    coordinator.dispose()

    expect(coordinator.isCurrent(recovery)).toBe(false)
    expect(coordinator.isCurrent(polling!)).toBe(false)
    expect(coordinator.beginPolling(run.runId)).toBeNull()
  })

  it('keeps a restored Run confirmation list identical to its public inputs', () => {
    expect(buildJesscaAgentConfirmationFileNames(run)).toEqual([
      'invoice-a.xlsx',
      'reference.xlsx',
      'tc-invoice.pdf',
    ])
  })

  it('invalidates a delayed recovery ticket when either a goal or file change starts a new input set', () => {
    const coordinator = new JesscaAgentRequestCoordinator()
    const delayedRecovery = coordinator.begin(run.runId)

    coordinator.invalidate()
    expect(coordinator.isCurrent(delayedRecovery)).toBe(false)

    const delayedRecoveryAfterGoalChange = coordinator.begin(run.runId)
    coordinator.invalidate()
    expect(coordinator.isCurrent(delayedRecoveryAfterGoalChange)).toBe(false)
  })

  it('recovers the backend failed Run after a planning error and requires the invoice fallback', async () => {
    const coordinator = new JesscaAgentRequestCoordinator()
    const planningTicket = coordinator.begin(run.runId)

    const result = await recoverJesscaAgentPlanFailure({
      coordinator,
      planningTicket,
      getRun: async () => ({ ...run, status: 'failed', publicError: '本地模型服务不可用，请稍后重试。' }),
    })

    expect(result).toMatchObject({ fallbackNeeded: true, run: { status: 'failed' } })
  })

  it.each(['awaiting_confirmation', 'draft', 'blocked'] as const)(
    'keeps the invoice fallback locked when planning failed but GET returns %s',
    async (status) => {
      const coordinator = new JesscaAgentRequestCoordinator()

      await expect(recoverJesscaAgentPlanFailure({
        coordinator,
        planningTicket: coordinator.begin(run.runId),
        getRun: async () => ({ ...run, status }),
      })).resolves.toMatchObject({ fallbackNeeded: true, run: { status } })
    },
  )

  it('requires the invoice fallback when a planning failure cannot be synchronized', async () => {
    const coordinator = new JesscaAgentRequestCoordinator()

    await expect(recoverJesscaAgentPlanFailure({
      coordinator,
      planningTicket: coordinator.begin(run.runId),
      getRun: async () => { throw new Error('network unavailable') },
    })).resolves.toEqual({ fallbackNeeded: true, run: null })
  })

  it('does not apply a planning failure recovery after newer input replaces its Run', async () => {
    const coordinator = new JesscaAgentRequestCoordinator()
    const planningTicket = coordinator.begin(run.runId)

    const result = await recoverJesscaAgentPlanFailure({
      coordinator,
      planningTicket,
      getRun: async () => {
        coordinator.invalidate()
        return { ...run, status: 'failed' }
      },
    })

    expect(result).toEqual({ fallbackNeeded: false, run: null })
  })

  it('caps invoice and TC INV selections at twenty files before an API request is possible', () => {
    const files = Array.from({ length: 21 }, (_, index) => new File(['x'], `${index}.xlsx`))

    expect(limitJesscaAgentUploadFiles('invoice', files)).toMatchObject({
      files: [],
      errorMessage: '发票文件最多选择 20 个，请减少后重试。',
    })
    expect(limitJesscaAgentUploadFiles('tc-invoice', files)).toMatchObject({
      files: [],
      errorMessage: 'TC INV PDF 最多选择 20 个，请减少后重试。',
    })
  })
})
