import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../shared/api/backendClient'
import {
  confirmSampleAutomationPdfSummary,
  extractSampleAutomationPdfs,
  findSamplePdfCartonTotalMismatches,
  hasBlockingSamplePdfIssues,
  recalculateSamplePdfRows,
  type SamplePdfSourceSummary,
  type SamplePdfSummaryRow,
} from './sampleAutomationPdfApi'

vi.mock('../../shared/api/backendClient', () => ({
  postFormData: vi.fn(),
  requestBackendBlob: vi.fn(),
  requestBackendJson: vi.fn(),
}))

describe('sampleAutomationPdfApi', () => {
  beforeEach(() => {
    vi.mocked(postFormData).mockReset()
    vi.mocked(requestBackendBlob).mockReset()
    vi.mocked(requestBackendJson).mockReset()
  })

  it('uploads every PDF under the stable multipart field in user-selected order', async () => {
    vi.mocked(postFormData).mockResolvedValue({ ok: true, rows: [], sources: [], summary: {} })
    const first = new File(['first'], 'SO 659.pdf', { type: 'application/pdf' })
    const second = new File(['second'], 'SO 660.pdf', { type: 'application/pdf' })

    await extractSampleAutomationPdfs([first, second])

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/automation/dispatch-automation/pdf-summary/extract')
    expect(request?.backendTarget).toBe('local')
    expect(request?.formData.getAll('pdf_files')).toEqual([first, second])
  })

  it('posts edited rows and all original PDFs only when confirmation is requested', async () => {
    vi.mocked(postFormData).mockResolvedValue({ ok: true })
    const file = new File(['pdf'], 'SO 660.pdf', { type: 'application/pdf' })
    const rows = [row('source-a', '0902806223', '3')]

    await confirmSampleAutomationPdfSummary({
      files: [file],
      rows,
      runId: 'run-1',
      batchName: 'SO batch',
    })

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/automation/dispatch-automation/pdf-summary/confirm')
    expect(request?.backendTarget).toBe('local')
    expect(request?.formData.get('run_id')).toBe('run-1')
    expect(request?.formData.get('batch_name')).toBe('SO batch')
    expect(request?.formData.getAll('pdf_files')).toEqual([file])
    expect(JSON.parse(String(request?.formData.get('rows_json')))[0].purchaseOrder).toBe('0902806223')
  })

  it('starts a new equipment batch at every non-empty carton marker, including inside one PDF', () => {
    const rows = recalculateSamplePdfRows([
      row('source-a', '0902806223', '3'),
      row('source-a', '0902806246', ''),
      row('source-a', '0902806254', '3'),
      row('source-b', '4501909911', '1'),
      row('source-b', '4501909926', ''),
    ])

    expect(rows.map((item) => item.changeEquipmentId)).toEqual([
      '1111', '1111', '1112', '1113', '1113',
    ])
    expect(hasBlockingSamplePdfIssues(rows)).toBe(false)
  })

  it('recalculates all downstream IDs when a user changes a blank carton to a batch start', () => {
    const initial = recalculateSamplePdfRows([
      row('source-a', '0902806223', '3'),
      row('source-a', '0902806246', ''),
      row('source-b', '4501909911', '2'),
    ])
    initial[1]!.noOfCarton = '1'

    const edited = recalculateSamplePdfRows(initial)

    expect(edited.map((item) => item.changeEquipmentId)).toEqual(['1111', '1112', '1113'])
  })

  it('blocks a PDF whose first detail row has no carton marker', () => {
    const rows = recalculateSamplePdfRows([
      row('source-a', '0902806223', ''),
      row('source-a', '0902806246', '3'),
    ])

    expect(rows[0]?.changeEquipmentId).toBe('')
    expect(rows[0]?.issues.map((item) => item.code)).toContain('missing-batch-start')
    expect(hasBlockingSamplePdfIssues(rows)).toBe(true)
  })

  it('detects edited carton totals that no longer match the source PDF Shipping Totals', () => {
    const rows = recalculateSamplePdfRows([
      row('source-a', '0902806223', '3'),
      row('source-a', '0902806246', '2'),
      row('source-b', '4501909911', '1'),
    ])
    const sources = [source('source-a', 6), source('source-b', 1)]

    expect(findSamplePdfCartonTotalMismatches(rows, sources)).toEqual([{
      sourceId: 'source-a',
      sourceFile: 'source-a.pdf',
      expected: 6,
      actual: 5,
    }])

    rows[1]!.noOfCarton = '3'
    expect(findSamplePdfCartonTotalMismatches(rows, sources)).toEqual([])
  })
})

function row(sourceId: string, purchaseOrder: string, noOfCarton: string): SamplePdfSummaryRow {
  return {
    rowId: `${sourceId}-${purchaseOrder}`,
    purchaseOrder,
    changeEquipmentId: '',
    noOfCarton,
    sourceId,
    sourceFile: `${sourceId}.pdf`,
    sourcePage: 1,
    sourceRow: 1,
    issues: [],
    needsReview: false,
  }
}

function source(sourceId: string, expected: number): SamplePdfSourceSummary {
  return {
    sourceId,
    fileName: `${sourceId}.pdf`,
    fileIndex: 1,
    sha256: 'sha256',
    pageCount: 1,
    rowCount: 1,
    batchCount: 1,
    changeEquipmentIds: ['1111'],
    cartonTotalChecks: [{ page: 1, expected, extracted: expected, matched: true }],
  }
}
