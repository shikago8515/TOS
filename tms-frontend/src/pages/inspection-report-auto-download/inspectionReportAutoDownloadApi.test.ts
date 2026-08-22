import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getBackendBaseUrl, postFormData } from '../../shared/api/backendClient'
import {
  createInspectionReportAutoDownloadBatch,
  getInspectionReportAutoDownloadStorageBackendBaseUrl,
} from './inspectionReportAutoDownloadApi'

vi.mock('../../shared/api/backendClient', () => ({
  getBackendBaseUrl: vi.fn(),
  postFormData: vi.fn(),
  requestBackendBlob: vi.fn(),
  requestBackendJson: vi.fn(),
}))

describe('inspectionReportAutoDownloadApi', () => {
  beforeEach(() => {
    vi.mocked(getBackendBaseUrl).mockReset()
    vi.mocked(postFormData).mockReset()
  })

  it('keeps batch history on the local desktop backend in hybrid mode', async () => {
    vi.mocked(getBackendBaseUrl).mockResolvedValue('http://127.0.0.1:8000/')

    await expect(
      getInspectionReportAutoDownloadStorageBackendBaseUrl(),
    ).resolves.toBe('http://127.0.0.1:8000')
    expect(getBackendBaseUrl).toHaveBeenCalledWith(
      'local',
      '/api/automation/inspection-report-auto-download/batches',
    )
  })

  it('submits the selected TradeBeyond factory and dynamic filter fields when creating a date batch', async () => {
    const factory = {
      id: 'factory-1',
      code: '1L8012',
      domainId: 'domain-1',
      refNo: '1L8012',
      name: "1L8012 DALIAN VENT D'EST LAVODO & GARMENTS CO.,LTD",
    }
    vi.mocked(postFormData).mockResolvedValue({
      batch: { batchId: 'irad-test' },
    } as never)

    await createInspectionReportAutoDownloadBatch({
      sourceMode: 'report-date',
      dateFilterMode: 'after',
      reportDateFrom: '2026-08-14',
      reportDateTo: '2026-08-21',
      inspectors: ['Sabrina Hong'],
      factories: [factory],
      filterFields: {
        reportDate: { fieldId: 'reportDate', label: 'Report Date', type: 'Date' },
        inspectors: { fieldId: 'inspectors', label: 'Inspector(s)', type: 'Text' },
        factory: { fieldId: 'factory', label: 'Factory Name', type: 'Hyperlink' },
      },
      backendBaseUrl: 'http://127.0.0.1:8000',
    })

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.formData.get('factories')).toBe(JSON.stringify([factory]))
    expect(request?.formData.get('inspectors')).toBe(JSON.stringify(['Sabrina Hong']))
    expect(request?.formData.get('date_filter_mode')).toBe('after')
    expect(request?.formData.get('filter_fields')).toContain('reportDate')
  })
})
