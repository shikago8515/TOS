import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildBackendDownloadUrl,
  postFormData,
  requestBackendJson,
} from '../../shared/api/backendClient'
import {
  buildJesscaAgentResultDownloadUrl,
  cancelJesscaAgentRun,
  confirmJesscaAgentRun,
  createJesscaAgentRun,
  getJesscaAgentHealth,
  getJesscaAgentRun,
  planJesscaAgentRun,
} from './jesscaAgentApi'

vi.mock('../../shared/api/backendClient', () => ({
  buildBackendDownloadUrl: vi.fn(),
  postFormData: vi.fn(),
  requestBackendJson: vi.fn(),
}))

describe('jesscaAgentApi', () => {
  beforeEach(() => {
    vi.mocked(buildBackendDownloadUrl).mockReset()
    vi.mocked(postFormData).mockReset()
    vi.mocked(requestBackendJson).mockReset()
  })

  it('sends repeated upload fields with the Agent create request to the local runtime', async () => {
    vi.mocked(postFormData).mockResolvedValue({ runId: 'a'.repeat(32), status: 'draft' })
    const invoice = new File(['invoice'], 'invoice.xlsx')
    const secondInvoice = new File(['invoice-2'], 'invoice-2.xlsx')
    const reference = new File(['reference'], 'reference.xlsx')
    const tcInvoice = new File(['tc'], 'tc.pdf')
    const secondTcInvoice = new File(['tc-2'], 'tc-2.pdf')
    const onProgress = vi.fn()

    await createJesscaAgentRun({
      goal: '核对发票',
      invoices: [invoice, secondInvoice],
      referenceFile: reference,
      tcInvoiceFiles: [tcInvoice, secondTcInvoice],
    }, onProgress)

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request).toMatchObject({
      path: '/api/agent/jessca/runs',
      onProgress,
      backendTarget: 'local',
      requireRuntimeVersion: true,
    })
    expect(request?.formData.get('goal')).toBe('核对发票')
    expect(request?.formData.getAll('invoices')).toEqual([invoice, secondInvoice])
    expect(request?.formData.get('reference_file')).toBe(reference)
    expect(request?.formData.getAll('tc_invoice_files')).toEqual([tcInvoice, secondTcInvoice])
  })

  it('does not append an optional reference file when it is absent', async () => {
    vi.mocked(postFormData).mockResolvedValue({ runId: 'a'.repeat(32), status: 'draft' })
    await createJesscaAgentRun({
      goal: '检查输入',
      invoices: [new File(['invoice'], 'invoice.xlsx')],
    })

    expect(vi.mocked(postFormData).mock.calls[0]?.[0].formData.has('reference_file')).toBe(false)
  })

  it('uses the frozen local JSON contract for health, planning, state, confirmation, and cancellation', async () => {
    vi.mocked(requestBackendJson).mockResolvedValue({})
    const runId = 'b'.repeat(32)

    await getJesscaAgentHealth()
    await planJesscaAgentRun(runId)
    await getJesscaAgentRun(runId)
    await confirmJesscaAgentRun(runId, 3, 'one-time-token')
    await cancelJesscaAgentRun(runId)

    expect(vi.mocked(requestBackendJson).mock.calls.map(([request]) => request)).toEqual([
      { path: '/api/agent/jessca/health', backendTarget: 'local', requireRuntimeVersion: true },
      { method: 'POST', path: `/api/agent/jessca/runs/${runId}/plan`, timeoutMs: 30_000, backendTarget: 'local', requireRuntimeVersion: true },
      { path: `/api/agent/jessca/runs/${runId}`, backendTarget: 'local', requireRuntimeVersion: true },
      { method: 'POST', path: `/api/agent/jessca/runs/${runId}/confirm`, body: { planVersion: 3, confirmationToken: 'one-time-token' }, backendTarget: 'local', requireRuntimeVersion: true },
      { method: 'POST', path: `/api/agent/jessca/runs/${runId}/cancel`, backendTarget: 'local', requireRuntimeVersion: true },
    ])
  })

  it('builds result downloads from the trusted run endpoint instead of a model URL', async () => {
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue('http://127.0.0.1:8000/download')

    await expect(buildJesscaAgentResultDownloadUrl('c'.repeat(32))).resolves.toBe('http://127.0.0.1:8000/download')
    expect(buildBackendDownloadUrl).toHaveBeenCalledWith(`/api/agent/jessca/runs/${'c'.repeat(32)}/download`, 'local')
  })
})
