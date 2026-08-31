import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestControlPlaneJsonMock } = vi.hoisted(() => ({ requestControlPlaneJsonMock: vi.fn() }))
vi.mock('../../shared/api/controlPlaneClient', () => ({ requestControlPlaneJson: requestControlPlaneJsonMock }))

import { fetchProfileTrustedDevices, revokeProfileTrustedDevice } from './profileDeviceApi'

describe('profile trusted device API', () => {
  beforeEach(() => requestControlPlaneJsonMock.mockReset())

  it('keeps only public device fields', async () => {
    requestControlPlaneJsonMock.mockResolvedValue([{
      bindingId: 'binding-1', deviceId: 'device-1', deviceLabel: 'Office PC',
      platform: 'win32', appVersion: '1.0.0', status: 'ACTIVE', helperToken: 'secret',
    }])
    const devices = await fetchProfileTrustedDevices()
    expect(devices).toHaveLength(1)
    expect(devices[0]).not.toHaveProperty('helperToken')
  })

  it('encodes the binding id and keeps revoke as a CSRF-protected POST', async () => {
    await revokeProfileTrustedDevice('binding/id')
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST', path: '/api/v1/profile/devices/binding%2Fid/revoke',
    })
  })
})
