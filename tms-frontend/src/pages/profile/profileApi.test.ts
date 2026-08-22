import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestControlPlaneJsonMock } = vi.hoisted(() => ({
  requestControlPlaneJsonMock: vi.fn(),
}))

vi.mock('../../shared/api/controlPlaneClient', () => ({
  requestControlPlaneJson: requestControlPlaneJsonMock,
}))

import {
  fetchFactoryNotificationPreferences,
  fetchProfileActivities,
  fetchProfileOverview,
  revokeOtherProfileSessions,
  revokeProfileSession,
  updateProfile,
  updateFactoryNotificationPreferences,
} from './profileApi'

beforeEach(() => {
  requestControlPlaneJsonMock.mockReset()
})

describe('profileApi', () => {
  it('uses current-subject endpoints with no userId query or body', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ id: 'user-1', version: 3 })

    await fetchProfileOverview()
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({ path: '/api/v1/profile' })

    await updateProfile({ displayName: 'Updated Name', version: 3 })
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'PATCH',
      path: '/api/v1/profile',
      body: { displayName: 'Updated Name', version: 3 },
    })
  })

  it('encodes the owned session id and uses POST so browser CSRF remains enforced', async () => {
    requestControlPlaneJsonMock.mockResolvedValue(undefined)
    await revokeProfileSession('session/id')
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/v1/profile/sessions/session%2Fid/revoke',
    })
  })

  it('uses dedicated revoke-others and bounded activity endpoints', async () => {
    requestControlPlaneJsonMock.mockResolvedValueOnce({ revokedCount: 2 })
    await expect(revokeOtherProfileSessions()).resolves.toEqual({ revokedCount: 2 })
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'POST',
      path: '/api/v1/profile/sessions/revoke-others',
    })

    requestControlPlaneJsonMock.mockResolvedValueOnce([])
    await fetchProfileActivities(999)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      path: '/api/v1/profile/activities?limit=50',
    })
  })

  it('reads and updates only the current user notification preferences', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ factories: [], emailEnabled: false })

    await fetchFactoryNotificationPreferences()
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      path: '/api/v1/profile/notification-preferences',
    })

    await updateFactoryNotificationPreferences({
      factoryTenantIds: ['factory-1'],
      emailEnabled: true,
    })
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'PUT',
      path: '/api/v1/profile/notification-preferences',
      body: {
        factoryTenantIds: ['factory-1'],
        emailEnabled: true,
      },
    })
  })
})
