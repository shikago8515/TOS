import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestBackendJsonMock } = vi.hoisted(() => ({
  requestBackendJsonMock: vi.fn(),
}))

vi.mock('../../shared/api/backendClient', () => ({
  requestBackendJson: requestBackendJsonMock,
}))

import {
  fetchDownloadCenterRetentionPreview,
  fetchDownloadCenterRetentionStatus,
  runDownloadCenterRetentionNow,
  updateDownloadCenterRetentionSettings,
} from './downloadCenterRetentionApi'

beforeEach(() => {
  requestBackendJsonMock.mockReset()
})

describe('administrator download center retention client', () => {
  it('keeps every retention request on the authoritative remote administrator boundary', async () => {
    requestBackendJsonMock
      .mockResolvedValueOnce({ settings: {}, preview: {} })
      .mockResolvedValueOnce({ settings: {}, preview: {} })
      .mockResolvedValueOnce({ settings: {} })
      .mockResolvedValueOnce({ status: 'dry-run' })

    const settings = {
      enabled: true,
      retentionDays: 60,
      scanIntervalSeconds: 3600,
      batchSize: 500,
      dryRun: true,
    }
    await fetchDownloadCenterRetentionStatus()
    await fetchDownloadCenterRetentionPreview()
    await updateDownloadCenterRetentionSettings(settings)
    await runDownloadCenterRetentionNow()

    expect(requestBackendJsonMock.mock.calls).toEqual([
      [{ path: '/api/download-center/retention/status', backendTarget: 'remote' }],
      [{ path: '/api/download-center/retention/preview', backendTarget: 'remote' }],
      [{
        method: 'PUT',
        path: '/api/download-center/retention/settings',
        body: settings,
        backendTarget: 'remote',
      }],
      [{
        method: 'POST',
        path: '/api/download-center/retention/run',
        backendTarget: 'remote',
      }],
    ])
  })
})
