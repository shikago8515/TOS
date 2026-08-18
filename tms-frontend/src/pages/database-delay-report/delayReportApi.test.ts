import { beforeEach, describe, expect, it, vi } from 'vitest'

import { postFormData, requestBackendBlob, requestBackendJson } from '../../shared/api/backendClient'
import {
  commitDelayReportImport,
  inspectDelayReportWorkbook,
  listDelayReports,
  previewDelayReportImport,
  saveDelayReportBatch,
} from './delayReportApi'

vi.mock('../../shared/api/backendClient', () => ({
  postFormData: vi.fn(),
  requestBackendBlob: vi.fn(),
  requestBackendJson: vi.fn(),
}))

describe('Delay Report API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(requestBackendJson).mockResolvedValue({})
    vi.mocked(postFormData).mockResolvedValue({})
    vi.mocked(requestBackendBlob).mockResolvedValue(new Blob())
  })

  it('serializes repeated ledger filters', async () => {
    await listDelayReports({
      page: 2,
      pageSize: 25,
      search: '000123',
      factoryCodes: ['1L8006', '1L8012'],
      supplierConfirmed: ['Yes'],
    })

    const path = vi.mocked(requestBackendJson).mock.calls[0]?.[0].path ?? ''
    expect(path).toContain('/api/delay-reports?')
    expect(path).toContain('page=2')
    expect(path).toContain('factory_code=1L8006')
    expect(path).toContain('factory_code=1L8012')
    expect(path).toContain('supplier_confirmed=Yes')
  })

  it('uploads the workbook through the shared API layer', async () => {
    const file = new File(['xlsx'], 'source.xlsx')
    await inspectDelayReportWorkbook(file, undefined, { sheetName: 'Delay', headerRow: 2 })

    const options = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(options?.path).toBe('/api/delay-reports/import/inspect')
    expect(options?.formData.get('excel_file')).toBe(file)
    expect(options?.formData.get('sheet_name')).toBe('Delay')
    expect(options?.formData.get('header_row')).toBe('2')
  })

  it('posts preview and commit contracts to separate endpoints', async () => {
    await previewDelayReportImport({
      upload_token: 'token',
      sheet_name: 'Delay',
      header_row: 1,
      mapping: { po_number: 1 },
      duplicate_mode: 'append',
      match_fields: [],
    })
    await commitDelayReportImport('token')

    expect(vi.mocked(requestBackendJson).mock.calls).toEqual([
      [{
        method: 'POST',
        path: '/api/delay-reports/import/preview',
        body: expect.objectContaining({ mapping: { po_number: 1 } }),
      }],
      [{ method: 'POST', path: '/api/delay-reports/import/commit', body: { upload_token: 'token' } }],
    ])
  })

  it('posts optimistic batch saves', async () => {
    const payload = { creates: [], updates: [], deletes: [] }
    await saveDelayReportBatch(payload)
    expect(requestBackendJson).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/delay-reports/batch',
      body: payload,
    })
  })
})
