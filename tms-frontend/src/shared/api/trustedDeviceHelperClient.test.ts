import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createLocalTrustedDevicePairing,
  fetchLocalTrustedDeviceStatus,
  TrustedDeviceHelperRequestError,
} from './trustedDeviceHelperClient'

afterEach(() => vi.unstubAllGlobals())

describe('trusted device local helper client', () => {
  it('reads public binding state without inventing online presence', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      state: 'bound',
      bound: true,
      evidenceConnected: true,
      runObserverInstanceId: 'tos-helper-public-instance',
      device: { deviceId: 'pc-1', deviceLabel: 'Office PC', platform: 'win32', appVersion: '1.2.3' },
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchLocalTrustedDeviceStatus()).resolves.toEqual({
      state: 'BOUND',
      bound: true,
      evidenceConnected: true,
      runObserverInstanceId: 'tos-helper-public-instance',
      device: { deviceId: 'pc-1', deviceLabel: 'Office PC', platform: 'win32', appVersion: '1.2.3' },
      pairing: null,
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3210/api/trusted-device/status',
      expect.objectContaining({ method: 'GET', credentials: 'omit', cache: 'no-store' }),
    )
  })

  it('generates or reuses a pairing code through the local helper', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      userCode: 'abcd2345',
      verificationUrl: 'https://tos.example/settings/devices/pair?userCode=ABCD-2345',
      expiresAt: '2026-08-29T16:00:00Z',
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(createLocalTrustedDevicePairing()).resolves.toMatchObject({
      userCode: 'ABCD-2345',
      expiresAt: '2026-08-29T16:00:00Z',
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3210/api/trusted-device/pairing',
      expect.objectContaining({ method: 'POST', body: '{}', credentials: 'omit' }),
    )
  })

  it('maps a missing or old helper to a safe non-blocking instruction', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(createLocalTrustedDevicePairing()).rejects.toMatchObject({
      kind: 'unavailable',
      message: expect.stringContaining('请先启动小助手'),
    } satisfies Partial<TrustedDeviceHelperRequestError>)
  })

  it('preserves the stable already-bound conflict without offering an unsafe transfer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: false,
      code: 'HELPER_ALREADY_BOUND',
      message: '本机小助手已经绑定账号，请先在个人主页撤销后再重新连接。',
    }), { status: 409 })))

    await expect(createLocalTrustedDevicePairing()).rejects.toMatchObject({
      kind: 'failed',
      code: 'HELPER_ALREADY_BOUND',
      status: 409,
      reason: '本机小助手已经绑定账号，请先在个人主页撤销后再重新连接。',
      message: '本机小助手已绑定其他账号；请先用原账号撤销或执行安全换绑。',
    } satisfies Partial<TrustedDeviceHelperRequestError>)
  })
})
