import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { tosPermissions, tosRoleCodes } from '../../domain/accessControl'
import type { IdentityUser } from '../../features/auth/authTypes'

const authApiMocks = vi.hoisted(() => ({
  changeIdentityPassword: vi.fn(),
  fetchAuthCapabilities: vi.fn(),
  fetchCurrentIdentity: vi.fn(),
  initializeIdentityCsrf: vi.fn(),
  loginAccount: vi.fn(),
  logoutAccount: vi.fn(),
}))
const clientMocks = vi.hoisted(() => ({
  clearControlPlaneSession: vi.fn(),
}))

vi.mock('../../features/auth/authApi', () => authApiMocks)
vi.mock('../../shared/api/controlPlaneClient', () => ({
  clearControlPlaneSession: clientMocks.clearControlPlaneSession,
  ControlPlaneHttpError: class ControlPlaneHttpError extends Error {
    status: number
    constructor(message: string, options: { status?: number } = {}) {
      super(message)
      this.status = options.status ?? 0
    }
  },
}))

import { useAuthStore } from './authStore'
import { useKeepAliveStore } from './keepAliveStore'
import { useTabsStore } from './tabsStore'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function createMemoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    removeItem: vi.fn((key: string) => values.delete(key)),
    clear: vi.fn(() => values.clear()),
  }
}

function identityUser(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    id: 'user-1',
    username: 'tos.user',
    email: 'tos.user@example.test',
    displayName: 'TOS User',
    tenantId: 'hq-1',
    tenantName: 'Headquarters',
    tenantType: 'HEADQUARTERS',
    roleCodes: [tosRoleCodes.tosBusiness],
    permissions: [tosPermissions.portalUse, tosPermissions.cloudDriveOpen],
    workspaceCodes: [],
    mustChangePassword: false,
    status: 'ACTIVE',
    enabled: true,
    lockedUntil: '',
    lastLoginAt: '',
    createdAt: '',
    version: 1,
    ...overrides,
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage())
  setActivePinia(createPinia())
  vi.clearAllMocks()
  authApiMocks.fetchAuthCapabilities.mockResolvedValue({
    registrationEnabled: false,
    passwordResetEnabled: true,
    emailCodeLoginEnabled: true,
    oidcEnabled: false,
    oidcProviderLabel: '',
    oidcAuthorizationPath: '',
  })
  authApiMocks.initializeIdentityCsrf.mockResolvedValue(undefined)
  clientMocks.clearControlPlaneSession.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('authStore', () => {
  it('restores the Cookie session through /me without a persisted access token', async () => {
    const user = identityUser()
    authApiMocks.fetchCurrentIdentity.mockResolvedValue(user)
    const store = useAuthStore()

    await store.bootstrap()

    expect(store.isAuthenticated).toBe(true)
    expect(store.user).toEqual(user)
    expect(store.defaultRoute).toBe('/')
    expect(authApiMocks.fetchAuthCapabilities).toHaveBeenCalledOnce()
    expect(store.capabilities).toEqual({
      registrationEnabled: false,
      passwordResetEnabled: true,
      emailCodeLoginEnabled: true,
      oidcEnabled: false,
      oidcProviderLabel: '',
      oidcAuthorizationPath: '',
    })
    expect(useTabsStore().activeUserId).toBe(user.id)
    expect(useKeepAliveStore().activeUserId).toBe(user.id)
  })

  it('ignores a bearer field returned to the renderer and only applies the user', async () => {
    const user = identityUser({
      roleCodes: [tosRoleCodes.factoryCloud],
      permissions: [tosPermissions.cloudDriveOpen],
      tenantType: 'FACTORY',
    })
    authApiMocks.loginAccount.mockResolvedValue({
      accessToken: 'one-time-memory-token',
      tokenType: 'Bearer',
      user,
    })
    const store = useAuthStore()

    await store.login({ username: 'factory.user', password: 'secret-value' })

    expect(store.defaultRoute).toBe('/cloud-drive')
    expect(store.isCloudOnly).toBe(true)
    expect(authApiMocks.initializeIdentityCsrf).toHaveBeenCalledWith(true)
  })

  it('forces the password-change route and clears user-scoped UI state on logout', async () => {
    const user = identityUser({ mustChangePassword: true })
    authApiMocks.loginAccount.mockResolvedValue({ user })
    authApiMocks.logoutAccount.mockResolvedValue(undefined)
    const store = useAuthStore()
    await store.login({ username: user.username, password: 'secret-value' })
    expect(store.defaultRoute).toBe('/change-password')

    await store.logout()

    expect(store.isAuthenticated).toBe(false)
    expect(store.defaultRoute).toBe('/login')
    expect(clientMocks.clearControlPlaneSession).toHaveBeenCalled()
    expect(useTabsStore().activeUserId).toBe('')
    expect(useKeepAliveStore().activeUserId).toBe('')
  })

  it('applies the same authenticated state after an email-code login', async () => {
    const user = identityUser()
    authApiMocks.loginAccount.mockResolvedValue({ user })
    const store = useAuthStore()

    await store.login({
      method: 'emailCode',
      email: user.email,
      code: '123456',
      rememberMe: false,
    })

    expect(store.isAuthenticated).toBe(true)
    expect(store.user).toEqual(user)
    expect(authApiMocks.loginAccount).toHaveBeenCalledWith({
      method: 'emailCode',
      email: user.email,
      code: '123456',
      rememberMe: false,
    })
    expect(authApiMocks.initializeIdentityCsrf).toHaveBeenCalledWith(true)
  })

  it('renegotiates CSRF after password change rotates the authenticated session', async () => {
    const user = identityUser({ mustChangePassword: true })
    const changedUser = identityUser({ mustChangePassword: false, version: 2 })
    authApiMocks.loginAccount.mockResolvedValue({ user })
    authApiMocks.changeIdentityPassword.mockResolvedValue({ user: changedUser })
    const store = useAuthStore()
    await store.login({ username: user.username, password: 'secret-value' })
    authApiMocks.initializeIdentityCsrf.mockClear()

    await store.changePassword({
      currentPassword: 'secret-value',
      newPassword: 'new-secret-value',
    })

    expect(authApiMocks.initializeIdentityCsrf).toHaveBeenCalledWith(true)
    expect(store.user).toEqual(changedUser)
  })

  it('keeps logout fail-closed when remote revocation fails and blocks later session restore', async () => {
    const user = identityUser()
    authApiMocks.loginAccount.mockResolvedValue({ user })
    authApiMocks.logoutAccount.mockRejectedValue(new Error('network unavailable'))
    const clearSession = deferred<void>()
    clientMocks.clearControlPlaneSession.mockReturnValueOnce(clearSession.promise)
    const store = useAuthStore()
    await store.login({ username: user.username, password: 'secret-value' })

    let logoutCompleted = false
    const logoutPromise = store.logout().then(() => {
      logoutCompleted = true
    })
    await Promise.resolve()

    expect(store.isAuthenticated).toBe(false)
    expect(store.sessionRestoreBlocked).toBe(true)
    expect(logoutCompleted).toBe(false)

    clearSession.reject(new Error('main-process clear rejected'))
    await expect(logoutPromise).resolves.toBeUndefined()

    setActivePinia(createPinia())
    clientMocks.clearControlPlaneSession.mockResolvedValue(undefined)
    authApiMocks.fetchCurrentIdentity.mockResolvedValue(user)
    const reloadedStore = useAuthStore()
    await reloadedStore.bootstrap()

    expect(reloadedStore.status).toBe('anonymous')
    expect(reloadedStore.sessionRestoreBlocked).toBe(true)
    expect(authApiMocks.fetchCurrentIdentity).not.toHaveBeenCalled()

    authApiMocks.loginAccount.mockResolvedValue({ user })
    await reloadedStore.login({ username: user.username, password: 'secret-value' })
    expect(reloadedStore.isAuthenticated).toBe(true)
    expect(reloadedStore.sessionRestoreBlocked).toBe(false)
  })

  it('does not let a stale password-change response restore the user after logout', async () => {
    const user = identityUser({ mustChangePassword: true })
    authApiMocks.loginAccount.mockResolvedValue({ user })
    authApiMocks.logoutAccount.mockResolvedValue(undefined)
    const passwordChange = deferred<{ user: IdentityUser }>()
    authApiMocks.changeIdentityPassword.mockReturnValue(passwordChange.promise)
    const store = useAuthStore()
    await store.login({ username: user.username, password: 'secret-value' })

    const changePromise = store.changePassword({
      currentPassword: 'secret-value',
      newPassword: 'new-secret-value',
    })
    await store.logout()
    passwordChange.resolve({ user: identityUser({ mustChangePassword: false }) })

    await expect(changePromise).rejects.toThrow('密码修改请求已取消')
    expect(store.status).toBe('anonymous')
    expect(store.user).toBeNull()
    expect(clientMocks.clearControlPlaneSession).toHaveBeenCalledTimes(2)
  })

  it('does not let a stale password-change response overwrite a newer bootstrap result', async () => {
    const user = identityUser({ mustChangePassword: true, version: 1 })
    const refreshedUser = identityUser({ mustChangePassword: false, version: 2 })
    authApiMocks.loginAccount.mockResolvedValue({ user })
    const passwordChange = deferred<{ user: IdentityUser }>()
    authApiMocks.changeIdentityPassword.mockReturnValue(passwordChange.promise)
    authApiMocks.fetchCurrentIdentity.mockResolvedValue(refreshedUser)
    const store = useAuthStore()
    await store.login({ username: user.username, password: 'secret-value' })

    const changePromise = store.changePassword({
      currentPassword: 'secret-value',
      newPassword: 'new-secret-value',
    })
    await store.bootstrap(true)
    passwordChange.resolve({ user: identityUser({ mustChangePassword: true, version: 1 }) })

    await expect(changePromise).rejects.toThrow('密码修改请求已取消')
    expect(store.user).toEqual(refreshedUser)
    expect(store.status).toBe('authenticated')
  })
})
