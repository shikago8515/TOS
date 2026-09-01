const trustedDeviceHelperBaseUrl = 'http://127.0.0.1:3210'

export interface LocalTrustedDeviceContext {
  deviceId: string
  deviceLabel: string
  platform: string
  appVersion: string
}

export interface LocalTrustedDevicePairing {
  userCode: string
  verificationUrl: string
  expiresAt: string
}

export interface LocalTrustedDeviceStatus {
  state: string
  bound: boolean
  evidenceConnected: boolean
  runObserverInstanceId: string
  boundUserId: string
  device: LocalTrustedDeviceContext | null
  pairing: LocalTrustedDevicePairing | null
}

export class TrustedDeviceHelperRequestError extends Error {
  readonly kind: 'unavailable' | 'unsupported' | 'failed'
  readonly code: string
  readonly status: number
  readonly reason: string

  constructor(
    kind: TrustedDeviceHelperRequestError['kind'],
    message: string,
    options: { code?: string; status?: number; reason?: string } = {},
  ) {
    super(message)
    this.name = 'TrustedDeviceHelperRequestError'
    this.kind = kind
    this.code = options.code || ''
    this.status = options.status || 0
    this.reason = options.reason || ''
  }
}

export async function fetchLocalTrustedDeviceStatus(
  options: { timeoutMs?: number } = {},
): Promise<LocalTrustedDeviceStatus> {
  const payload = await requestTrustedDeviceHelper(
    '/api/trusted-device/status',
    { method: 'GET' },
    options.timeoutMs,
  )
  return normalizeStatus(payload)
}

export async function createLocalTrustedDevicePairing(): Promise<LocalTrustedDevicePairing> {
  const payload = await requestTrustedDeviceHelper('/api/trusted-device/pairing', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  return normalizePairing(record(payload.pairing) || payload, true) as LocalTrustedDevicePairing
}

export async function completeLocalTrustedDevicePairing(): Promise<LocalTrustedDeviceStatus> {
  const payload = await requestTrustedDeviceHelper('/api/trusted-device/pairing/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  return normalizeStatus(payload)
}

function normalizeStatus(payload: Record<string, unknown>): LocalTrustedDeviceStatus {
  const deviceValue = record(payload.device)
  const pairingValue = record(payload.pairing)
  return {
    state: text(payload.state).toUpperCase(),
    bound: payload.bound === true,
    evidenceConnected: payload.evidenceConnected === true,
    runObserverInstanceId: safeInstanceId(payload.runObserverInstanceId),
    boundUserId: safeUserId(payload.boundUserId),
    device: deviceValue ? normalizeDevice(deviceValue) : null,
    pairing: pairingValue ? normalizePairing(pairingValue, false) : null,
  }
}

async function requestTrustedDeviceHelper(
  pathname: string,
  init: RequestInit,
  requestedTimeoutMs = 4_000,
): Promise<Record<string, unknown>> {
  const controller = new AbortController()
  const timeoutMs = Math.min(4_000, Math.max(100, Math.trunc(requestedTimeoutMs || 4_000)))
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${trustedDeviceHelperBaseUrl}${pathname}`, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      signal: controller.signal,
    })
    const value: unknown = await response.json().catch(() => null)
    const payload = record(value)
    const code = text(payload?.code)
    const reason = safeReason(payload?.reason) || safeReason(payload?.message)
    if (response.status === 404) {
      throw new TrustedDeviceHelperRequestError(
        'unsupported',
        '当前小助手版本不支持账号绑定，请下载并安装最新版。',
        { code, status: response.status, reason },
      )
    }
    if (!response.ok) {
      if (response.status === 409 && code === 'HELPER_ALREADY_BOUND') {
        throw new TrustedDeviceHelperRequestError(
          'failed',
          '本机小助手仍在使用其他账号，请退出旧账号并重新启动小助手后再试。',
          { code, status: response.status, reason },
        )
      }
      throw new TrustedDeviceHelperRequestError(
        'failed',
        `小助手暂时无法生成配对码（HTTP ${response.status}），请稍后重试。`,
        { code, status: response.status, reason },
      )
    }
    if (!payload) {
      throw new TrustedDeviceHelperRequestError('failed', '小助手返回的数据无效，请更新后重试。')
    }
    return payload
  } catch (error) {
    if (error instanceof TrustedDeviceHelperRequestError) throw error
    if (isAbortError(error)) {
      throw new TrustedDeviceHelperRequestError('unavailable', '连接本机小助手超时，请确认小助手已启动。')
    }
    throw new TrustedDeviceHelperRequestError(
      'unavailable',
      '未检测到正在运行的本机小助手。请先启动小助手；如果尚未安装，请下载最新版。',
    )
  } finally {
    globalThis.clearTimeout(timeout)
  }
}

function normalizeDevice(value: Record<string, unknown>): LocalTrustedDeviceContext {
  return {
    deviceId: text(value.deviceId),
    deviceLabel: text(value.deviceLabel) || 'TOS 小助手',
    platform: text(value.platform),
    appVersion: text(value.appVersion),
  }
}

function normalizePairing(
  value: Record<string, unknown>,
  required: boolean,
): LocalTrustedDevicePairing | null {
  const userCode = normalizeUserCode(value.userCode)
  if (!userCode) {
    if (!required) return null
    throw new TrustedDeviceHelperRequestError('failed', '小助手没有返回有效配对码，请更新后重试。')
  }
  return {
    userCode,
    verificationUrl: httpUrl(value.verificationUrl),
    expiresAt: text(value.expiresAt),
  }
}

function normalizeUserCode(value: unknown): string {
  const compact = text(value).replace(/[\s-]/g, '').toUpperCase()
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(compact)) return ''
  return `${compact.slice(0, 4)}-${compact.slice(4)}`
}

function safeInstanceId(value: unknown): string {
  const normalized = text(value)
  return /^[A-Za-z0-9._:-]{8,128}$/.test(normalized) ? normalized : ''
}

function safeUserId(value: unknown): string {
  const normalized = text(value)
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized)
    ? normalized
    : ''
}

function httpUrl(value: unknown): string {
  const raw = text(value)
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : ''
  } catch {
    return ''
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function safeReason(value: unknown): string {
  return text(value).replace(/[\r\n\t\p{Cc}]/gu, ' ').slice(0, 256)
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}
