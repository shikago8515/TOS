import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestControlPlaneJsonMock } = vi.hoisted(() => ({
  requestControlPlaneJsonMock: vi.fn(),
}))

vi.mock('../../shared/api/controlPlaneClient', () => ({
  requestControlPlaneJson: requestControlPlaneJsonMock,
}))

import {
  fetchPersonalNotifications,
  markAllPersonalNotificationsRead,
  markPersonalNotificationRead,
} from './notificationApi'

beforeEach(() => {
  requestControlPlaneJsonMock.mockReset()
})

describe('notificationApi', () => {
  it('uses current-subject endpoints and never sends a user id', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ items: [], unreadCount: 0, hasMore: false })

    await fetchPersonalNotifications({ unreadOnly: true, limit: 999, cursor: 'cursor/value' })

    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      path: '/api/v1/notifications?unreadOnly=true&limit=50&cursor=cursor%2Fvalue',
    })
  })

  it('encodes owned notification ids and keeps writes behind CSRF-aware POST calls', async () => {
    requestControlPlaneJsonMock.mockResolvedValueOnce(undefined)
    await markPersonalNotificationRead('notification/id')
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'POST',
      path: '/api/v1/notifications/notification%2Fid/read',
    })

    requestControlPlaneJsonMock.mockResolvedValueOnce({ markedReadCount: 2 })
    await expect(markAllPersonalNotificationsRead()).resolves.toEqual({ markedReadCount: 2 })
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'POST',
      path: '/api/v1/notifications/read-all',
    })
  })
})
