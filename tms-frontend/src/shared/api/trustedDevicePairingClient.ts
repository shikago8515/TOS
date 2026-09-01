import { requestControlPlaneJson } from './controlPlaneClient'

export interface DevicePairingPreview {
  pairingId: string
  userCode: string
  deviceLabel: string
  platform: string
  appVersion: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  expiresAt: string
}

export function normalizeDeviceUserCode(value: unknown): string {
  if (typeof value !== 'string') return ''
  const compact = value.replace(/[\s-]/g, '').toUpperCase()
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(compact)) return ''
  return `${compact.slice(0, 4)}-${compact.slice(4)}`
}

export async function previewDevicePairing(userCode: string): Promise<DevicePairingPreview> {
  const normalized = normalizeDeviceUserCode(userCode)
  if (!normalized) throw new Error('请输入小助手显示的 8 位配对码。')
  return requestControlPlaneJson<DevicePairingPreview>({
    path: `/api/v1/device-pairings/authorization?userCode=${encodeURIComponent(normalized)}`,
  })
}

export async function decideDevicePairing(
  decision: 'approve' | 'reject',
  userCode: string,
  expectedUserId = '',
): Promise<DevicePairingPreview> {
  const normalized = normalizeDeviceUserCode(userCode)
  if (!normalized) throw new Error('请输入小助手显示的 8 位配对码。')
  return requestControlPlaneJson<DevicePairingPreview>({
    method: 'POST',
    path: `/api/v1/device-pairings/${decision}`,
    body: {
      userCode: normalized,
      ...(expectedUserId.trim() ? { expectedUserId: expectedUserId.trim() } : {}),
    },
  })
}
