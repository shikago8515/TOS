import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchLocalTrustedDeviceStatus: vi.fn(),
  requestBackendJson: vi.fn(async () => ({ ok: true })),
}))

vi.mock('../api/backendClient', () => ({
  requestBackendJson: mocks.requestBackendJson,
}))

vi.mock('../api/trustedDeviceHelperClient', () => ({
  fetchLocalTrustedDeviceStatus: mocks.fetchLocalTrustedDeviceStatus,
}))

describe('runObserverBridge Web helper attribution', () => {
  beforeEach(() => {
    vi.resetModules()
    mocks.fetchLocalTrustedDeviceStatus.mockReset()
    mocks.requestBackendJson.mockClear()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        electronAPI: undefined,
        location: { hostname: 'portal.example.test', pathname: '/tos/automation' },
      },
    })
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: vi.fn(() => 'tos-browser-existing-instance'),
        setItem: vi.fn(),
      },
    })
  })

  it('uses the connected bound helper public context with a short loopback timeout', async () => {
    mocks.fetchLocalTrustedDeviceStatus.mockResolvedValue({
      state: 'AUTHORIZED',
      bound: true,
      evidenceConnected: true,
      runObserverInstanceId: 'tos-helper-public-instance',
      device: {
        deviceId: 'device-a',
        deviceLabel: 'Office PC',
        platform: 'win32',
        appVersion: '1.0.0-beta.4.20',
      },
      pairing: null,
    })
    const { recordRunStartedFailOpen } = await import('./runObserverBridge')

    await recordRunStartedFailOpen({ runId: 'run-web-bound', moduleId: 'shipping' })

    expect(mocks.fetchLocalTrustedDeviceStatus).toHaveBeenCalledWith({ timeoutMs: 350 })
    expect(mocks.requestBackendJson).toHaveBeenCalledWith(expect.objectContaining({
      path: '/api/run-observer/events',
      body: expect.objectContaining({
        instanceId: 'tos-helper-public-instance',
        deviceId: 'device-a',
      }),
    }))
  })

  it('keeps the existing browser context when the helper is absent or not evidence-connected', async () => {
    mocks.fetchLocalTrustedDeviceStatus.mockResolvedValue({
      state: 'AUTHORIZED',
      bound: true,
      evidenceConnected: false,
      runObserverInstanceId: 'tos-helper-public-instance',
      device: {
        deviceId: 'device-a',
        deviceLabel: 'Office PC',
        platform: 'win32',
        appVersion: '1.0.0-beta.4.20',
      },
      pairing: null,
    })
    const { recordRunStartedFailOpen } = await import('./runObserverBridge')

    await recordRunStartedFailOpen({ runId: 'run-web-unbound', moduleId: 'shipping' })

    expect(mocks.requestBackendJson).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({
        instanceId: 'tos-browser-existing-instance',
        deviceId: '',
      }),
    }))
  })
})
