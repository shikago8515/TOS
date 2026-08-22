import { requestControlPlaneJson } from '../../shared/api/controlPlaneClient'
import {
  normalizeMarkAllNotificationsReadResponse,
  normalizePersonalNotificationFeed,
} from './notificationModel'
import type {
  MarkAllNotificationsReadResponse,
  PersonalNotificationFeed,
} from './notificationTypes'

export async function fetchPersonalNotifications(options: {
  unreadOnly?: boolean
  limit?: number
  cursor?: string
} = {}): Promise<PersonalNotificationFeed> {
  const unreadOnly = options.unreadOnly === true
  const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 30)))
  const searchParams = new URLSearchParams({
    unreadOnly: String(unreadOnly),
    limit: String(limit),
  })
  const cursor = options.cursor?.trim()
  if (cursor) searchParams.set('cursor', cursor)
  const response = await requestControlPlaneJson<unknown>({
    path: `/api/v1/notifications?${searchParams.toString()}`,
  })
  return normalizePersonalNotificationFeed(response)
}

export async function markPersonalNotificationRead(notificationId: string): Promise<void> {
  await requestControlPlaneJson<void>({
    method: 'POST',
    path: `/api/v1/notifications/${encodeURIComponent(notificationId)}/read`,
  })
}

export async function markAllPersonalNotificationsRead(): Promise<MarkAllNotificationsReadResponse> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/notifications/read-all',
  })
  return normalizeMarkAllNotificationsReadResponse(response)
}
