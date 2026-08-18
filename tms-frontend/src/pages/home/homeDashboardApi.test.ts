import { beforeEach, describe, expect, it, vi } from 'vitest'

import { requestControlPlaneJson } from '../../shared/api/controlPlaneClient'
import { fetchHomeDashboard } from './homeDashboardApi'

vi.mock('../../shared/api/controlPlaneClient', () => ({
  requestControlPlaneJson: vi.fn(),
}))

describe('homeDashboardApi', () => {
  beforeEach(() => {
    vi.mocked(requestControlPlaneJson).mockReset()
    vi.mocked(requestControlPlaneJson).mockResolvedValue({ generatedAt: '2026-08-12T00:00:00Z' })
  })

  it('queries the Java insight endpoint with server-side filters', async () => {
    await fetchHomeDashboard({
      rangeDays: 90,
      personId: 'jessica',
      moduleId: 'invoice-compare',
    })

    expect(requestControlPlaneJson).toHaveBeenCalledWith({
      path: '/api/v1/insights/home?rangeDays=90&personId=jessica&moduleId=invoice-compare',
    })
  })

  it('does not call either Python home data endpoint', async () => {
    await fetchHomeDashboard({ rangeDays: 30 })

    const request = vi.mocked(requestControlPlaneJson).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/v1/insights/home?rangeDays=30')
    expect(request?.path).not.toContain('/download-center/')
    expect(request?.path).not.toContain('/process-history/')
  })
})
