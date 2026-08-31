import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestControlPlaneJsonMock } = vi.hoisted(() => ({
  requestControlPlaneJsonMock: vi.fn(),
}))

vi.mock('../../shared/api/controlPlaneClient', () => ({
  requestControlPlaneJson: requestControlPlaneJsonMock,
}))

import {
  decideDevicePairing,
  normalizeDeviceUserCode,
  previewDevicePairing,
} from './devicePairingApi'

describe('device pairing API', () => {
  beforeEach(() => requestControlPlaneJsonMock.mockReset())

  it('normalizes only the non-ambiguous eight-character user code', () => {
    expect(normalizeDeviceUserCode('abcd-2345')).toBe('ABCD-2345')
    expect(normalizeDeviceUserCode('ABCI-2345')).toBe('')
    expect(normalizeDeviceUserCode('ABCD-234')).toBe('')
  })

  it('previews and approves without exposing a token to the browser', async () => {
    requestControlPlaneJsonMock
      .mockResolvedValueOnce({ status: 'PENDING' })
      .mockResolvedValueOnce({ status: 'APPROVED' })
    const preview = await previewDevicePairing('abcd2345')
    const approval = await decideDevicePairing('approve', 'ABCD-2345')

    expect(preview.status).toBe('PENDING')
    expect(approval.status).toBe('APPROVED')

    expect(requestControlPlaneJsonMock).toHaveBeenNthCalledWith(1, {
      path: '/api/v1/device-pairings/authorization?userCode=ABCD-2345',
    })
    expect(requestControlPlaneJsonMock).toHaveBeenNthCalledWith(2, {
      method: 'POST',
      path: '/api/v1/device-pairings/approve',
      body: { userCode: 'ABCD-2345' },
    })
  })
})
