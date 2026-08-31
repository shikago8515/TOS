import { requestControlPlaneJson } from '../../shared/api/controlPlaneClient'

export interface ProfileTrustedDevice {
  bindingId: string
  deviceId: string
  deviceLabel: string
  platform: string
  appVersion: string
  status: string
  boundAt: string
  lastSeenAt: string
  revokedAt: string
}

export async function fetchProfileTrustedDevices(): Promise<ProfileTrustedDevice[]> {
  const payload = await requestControlPlaneJson<unknown>({ path: '/api/v1/profile/devices' })
  if (!Array.isArray(payload)) return []
  return payload.map(normalizeDevice).filter((item): item is ProfileTrustedDevice => Boolean(item))
}

export async function revokeProfileTrustedDevice(bindingId: string): Promise<void> {
  await requestControlPlaneJson<void>({
    method: 'POST',
    path: `/api/v1/profile/devices/${encodeURIComponent(bindingId)}/revoke`,
  })
}

function normalizeDevice(value: unknown): ProfileTrustedDevice | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const bindingId = text(row.bindingId)
  const deviceId = text(row.deviceId)
  if (!bindingId || !deviceId) return null
  return {
    bindingId,
    deviceId,
    deviceLabel: text(row.deviceLabel) || 'TOS 小助手',
    platform: text(row.platform),
    appVersion: text(row.appVersion),
    status: text(row.status),
    boundAt: text(row.boundAt),
    lastSeenAt: text(row.lastSeenAt),
    revokedAt: text(row.revokedAt),
  }
}

function text(value: unknown): string { return typeof value === 'string' ? value : '' }
