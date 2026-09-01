import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestControlPlaneJson } = vi.hoisted(() => ({
  requestControlPlaneJson: vi.fn(),
}))

vi.mock('./controlPlaneClient', () => ({ requestControlPlaneJson }))

import {
  decideDevicePairing,
  normalizeDeviceUserCode,
} from './trustedDevicePairingClient'

describe('trusted device pairing control-plane client', () => {
  beforeEach(() => requestControlPlaneJson.mockReset())

  it('normalizes the short code before sending it', () => {
    expect(normalizeDeviceUserCode('abcd 2345')).toBe('ABCD-2345')
    expect(normalizeDeviceUserCode('invalid')).toBe('')
  })

  it('pins automatic approval to the authenticated user that started the download', async () => {
    requestControlPlaneJson.mockResolvedValue({ status: 'APPROVED' })

    await decideDevicePairing(
      'approve',
      'abcd2345',
      '4ee1235e-d97c-4be5-b751-6c093e343b2d',
    )

    expect(requestControlPlaneJson).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/v1/device-pairings/approve',
      body: {
        userCode: 'ABCD-2345',
        expectedUserId: '4ee1235e-d97c-4be5-b751-6c093e343b2d',
      },
    })
  })
})
