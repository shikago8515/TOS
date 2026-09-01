import { describe, expect, it, vi } from 'vitest'

import { TrustedDeviceHelperRequestError } from '../api/trustedDeviceHelperClient'
import {
  armAutomaticTrustedDeviceBinding,
  resumeAutomaticTrustedDeviceBinding,
  type AutomaticBindingDependencies,
} from './automaticTrustedDeviceBinding'

function createStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const values = new Map<string, string>()
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => { values.delete(key) },
  }
}

function unboundStatus() {
  return {
    state: 'UNBOUND',
    bound: false,
    evidenceConnected: false,
    runObserverInstanceId: '',
    boundUserId: '',
    device: null,
    pairing: null,
  }
}

function dependencies(overrides: Partial<AutomaticBindingDependencies> = {}) {
  let clock = 100
  return {
    now: () => clock,
    delay: async (milliseconds: number) => { clock += milliseconds },
    fetchStatus: vi.fn(async () => unboundStatus()),
    createPairing: vi.fn(async () => ({
      userCode: 'ABCD-2345',
      verificationUrl: '',
      expiresAt: '2026-09-01T01:00:00Z',
    })),
    approvePairing: vi.fn(async () => ({
      pairingId: 'pairing-1',
      userCode: 'ABCD-2345',
      deviceLabel: 'TOS 小助手',
      platform: 'win32',
      appVersion: '1.0.0',
      status: 'APPROVED' as const,
      expiresAt: '2026-09-01T01:00:00Z',
    })),
    completePairing: vi.fn(async () => ({
      ...unboundStatus(),
      state: 'BOUND',
      bound: true,
      boundUserId: 'user-1',
    })),
    ...overrides,
  } satisfies AutomaticBindingDependencies
}

describe('automatic trusted-device binding', () => {
  it('uses the authenticated approval flow and completes the local binding without a page', async () => {
    const storage = createStorage()
    const deps = dependencies()

    expect(armAutomaticTrustedDeviceBinding('user-1', { storage, dependencies: deps })).toBe(true)
    const result = await resumeAutomaticTrustedDeviceBinding('user-1', {
      storage,
      dependencies: deps,
    })

    expect(result).toEqual({ status: 'bound' })
    expect(deps.createPairing).toHaveBeenCalledOnce()
    expect(deps.approvePairing).toHaveBeenCalledWith('approve', 'ABCD-2345', 'user-1')
    expect(deps.completePairing).toHaveBeenCalledOnce()
  })

  it('waits for the downloaded helper to be installed and started', async () => {
    const storage = createStorage()
    const deps = dependencies()
    vi.mocked(deps.fetchStatus)
      .mockRejectedValueOnce(new TrustedDeviceHelperRequestError('unavailable', '尚未启动'))
      .mockResolvedValueOnce({
        ...unboundStatus(),
        state: 'BOUND',
        bound: true,
        boundUserId: 'user-2',
      })

    armAutomaticTrustedDeviceBinding('user-2', { storage, dependencies: deps })
    const result = await resumeAutomaticTrustedDeviceBinding('user-2', {
      storage,
      dependencies: deps,
    })

    expect(result).toEqual({ status: 'bound' })
    expect(deps.fetchStatus).toHaveBeenCalledTimes(2)
    expect(deps.createPairing).not.toHaveBeenCalled()
  })

  it('repairs a helper bound to a different account instead of reporting a false success', async () => {
    const storage = createStorage()
    const deps = dependencies({
      fetchStatus: vi.fn(async () => ({
        ...unboundStatus(),
        state: 'BOUND',
        bound: true,
        boundUserId: 'user-old',
      })),
      completePairing: vi.fn(async () => ({
        ...unboundStatus(),
        state: 'BOUND',
        bound: true,
        boundUserId: 'user-new',
      })),
    })

    armAutomaticTrustedDeviceBinding('user-new', { storage, dependencies: deps })
    const result = await resumeAutomaticTrustedDeviceBinding('user-new', {
      storage,
      dependencies: deps,
    })

    expect(result).toEqual({ status: 'bound' })
    expect(deps.createPairing).toHaveBeenCalledOnce()
    expect(deps.approvePairing).toHaveBeenCalledOnce()
    expect(deps.completePairing).toHaveBeenCalledOnce()
  })

  it('does not take over a helper already bound to another account', async () => {
    const storage = createStorage()
    const deps = dependencies({
      createPairing: vi.fn(async () => {
        throw new TrustedDeviceHelperRequestError('failed', '已绑定其他账号', {
          code: 'HELPER_ALREADY_BOUND',
          status: 409,
        })
      }),
    })

    armAutomaticTrustedDeviceBinding('user-3', { storage, dependencies: deps })
    const result = await resumeAutomaticTrustedDeviceBinding('user-3', {
      storage,
      dependencies: deps,
    })

    expect(result).toEqual({ status: 'conflict', message: '已绑定其他账号' })
    expect(deps.approvePairing).not.toHaveBeenCalled()
  })

  it('does not resume another account download intent', () => {
    const storage = createStorage()
    const deps = dependencies()
    armAutomaticTrustedDeviceBinding('user-owner', { storage, dependencies: deps })

    expect(resumeAutomaticTrustedDeviceBinding('user-other', {
      storage,
      dependencies: deps,
    })).toBeNull()
  })
})
