import { requestControlPlaneJson } from '../../shared/api/controlPlaneClient'
import {
  normalizeProfileActivities,
  normalizeFactoryNotificationPreferences,
  normalizeProfileOverview,
  normalizeProfileSessions,
  normalizeRevokedSessions,
} from './profileModel'
import type {
  ProfileActivity,
  FactoryNotificationPreferences,
  FactoryNotificationPreferencesUpdateRequest,
  ProfileOverview,
  ProfileSession,
  ProfileUpdateRequest,
  RevokedSessionsResponse,
} from './profileTypes'

export async function fetchProfileOverview(): Promise<ProfileOverview> {
  const response = await requestControlPlaneJson<unknown>({ path: '/api/v1/profile' })
  return normalizeProfileOverview(response)
}

export async function updateProfile(request: ProfileUpdateRequest): Promise<ProfileOverview> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'PATCH',
    path: '/api/v1/profile',
    body: request,
  })
  return normalizeProfileOverview(response)
}

export async function fetchProfileSessions(): Promise<ProfileSession[]> {
  const response = await requestControlPlaneJson<unknown>({ path: '/api/v1/profile/sessions' })
  return normalizeProfileSessions(response)
}

export async function revokeProfileSession(sessionId: string): Promise<void> {
  await requestControlPlaneJson<void>({
    method: 'POST',
    path: `/api/v1/profile/sessions/${encodeURIComponent(sessionId)}/revoke`,
  })
}

export async function revokeOtherProfileSessions(): Promise<RevokedSessionsResponse> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/profile/sessions/revoke-others',
  })
  return normalizeRevokedSessions(response)
}

export async function fetchProfileActivities(limit = 20): Promise<ProfileActivity[]> {
  const boundedLimit = Math.min(50, Math.max(1, Math.trunc(limit)))
  const response = await requestControlPlaneJson<unknown>({
    path: `/api/v1/profile/activities?limit=${boundedLimit}`,
  })
  return normalizeProfileActivities(response)
}

export async function fetchFactoryNotificationPreferences(): Promise<FactoryNotificationPreferences> {
  const response = await requestControlPlaneJson<unknown>({
    path: '/api/v1/profile/notification-preferences',
  })
  return normalizeFactoryNotificationPreferences(response)
}

export async function updateFactoryNotificationPreferences(
  request: FactoryNotificationPreferencesUpdateRequest,
): Promise<FactoryNotificationPreferences> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'PUT',
    path: '/api/v1/profile/notification-preferences',
    body: request,
  })
  return normalizeFactoryNotificationPreferences(response)
}
