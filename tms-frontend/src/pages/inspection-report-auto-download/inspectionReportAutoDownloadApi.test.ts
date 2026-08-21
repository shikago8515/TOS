import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getBackendBaseUrl } from '../../shared/api/backendClient'
import { getInspectionReportAutoDownloadStorageBackendBaseUrl } from './inspectionReportAutoDownloadApi'

vi.mock('../../shared/api/backendClient', () => ({
  getBackendBaseUrl: vi.fn(),
  postFormData: vi.fn(),
  requestBackendBlob: vi.fn(),
  requestBackendJson: vi.fn(),
}))

describe('inspectionReportAutoDownloadApi', () => {
  beforeEach(() => {
    vi.mocked(getBackendBaseUrl).mockReset()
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
})
