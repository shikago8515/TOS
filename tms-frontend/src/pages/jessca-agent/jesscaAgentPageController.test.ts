import { describe, expect, it } from 'vitest'

import type { JesscaAgentRun } from './jesscaAgentApi'
import {
  JesscaAgentRequestCoordinator,
  buildJesscaAgentConfirmationFileNames,
  limitJesscaAgentUploadFiles,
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

  it('uses persisted public input names for restored confirmation and fresh File names during the same visit', () => {
    expect(buildJesscaAgentConfirmationFileNames(run, {
      invoices: [],
      referenceFiles: [],
      tcInvoiceFiles: [],
    })).toEqual(['invoice-a.xlsx', 'reference.xlsx', 'tc-invoice.pdf'])

    expect(buildJesscaAgentConfirmationFileNames(run, {
      invoices: [new File(['a'], 'new-invoice.xlsx')],
      referenceFiles: [new File(['b'], 'new-reference.xlsx')],
      tcInvoiceFiles: [new File(['c'], 'new-tc.pdf')],
    })).toEqual(['new-invoice.xlsx', 'new-reference.xlsx', 'new-tc.pdf'])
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
