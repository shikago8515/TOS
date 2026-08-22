import { defineStore } from 'pinia'

import { getDefaultAuthenticatedPath } from '../authGuard'
import { tosPermissions, type TosPermissionCode } from '../../domain/accessControl'
import {
  changeIdentityPassword,
  fetchAuthCapabilities,
  fetchCurrentIdentity,
  initializeIdentityCsrf,
  loginAccount,
  logoutAccount,
  requestIdentityPasswordChangeCode,
} from '../../features/auth/authApi'
import type { PasswordChangeCodeAcceptedResponse } from '../../features/auth/authApi'
import type {
  AuthCapabilities,
  AuthLoginRequest,
  ChangePasswordRequest,
  IdentityUser,
  LoginResponse,
} from '../../features/auth/authTypes'
import { useAvatarStore } from '../../features/avatar/avatarStore'
import { safeDefaultAuthCapabilities } from '../../features/auth/authTypes'
import {
  clearControlPlaneSession,
  ControlPlaneHttpError,
} from '../../shared/api/controlPlaneClient'
import { useKeepAliveStore } from './keepAliveStore'
import { useTabsStore } from './tabsStore'

export type AuthSessionStatus = 'unknown' | 'loading' | 'authenticated' | 'anonymous'

interface AuthState {
  status: AuthSessionStatus
  user: IdentityUser | null
  errorMessage: string
  capabilities: AuthCapabilities
  sessionRestoreBlocked: boolean
}

let bootstrapPromise: Promise<void> | null = null
let sessionGeneration = 0
const SESSION_RESTORE_BLOCK_KEY = 'tos.auth.session-restore-blocked'

export const useAuthStore = defineStore('auth', {
  state: (): AuthState => ({
    status: 'unknown',
    user: null,
    errorMessage: '',
    capabilities: { ...safeDefaultAuthCapabilities },
    sessionRestoreBlocked: readSessionRestoreBlock(),
  }),
  getters: {
    initialized: (state): boolean => state.status !== 'unknown' && state.status !== 'loading',
    isAuthenticated: (state): boolean => state.status === 'authenticated' && Boolean(state.user),
    permissionSet: (state): ReadonlySet<TosPermissionCode> => new Set(state.user?.permissions ?? []),
    hasPermission: (state) => (permission: TosPermissionCode): boolean => (
      Boolean(state.user?.permissions.includes(permission))
    ),
    canUsePortal: (state): boolean => Boolean(state.user?.permissions.includes(tosPermissions.portalUse)),
    canOpenCloudDrive: (state): boolean => Boolean(
      state.user?.permissions.includes(tosPermissions.cloudDriveOpen),
    ),
    canManageUsers: (state): boolean => Boolean(state.user?.permissions.includes(tosPermissions.userManage)),
    isCloudOnly: (state): boolean => Boolean(
      state.user?.permissions.includes(tosPermissions.cloudDriveOpen)
      && !state.user?.permissions.includes(tosPermissions.portalUse),
    ),
    defaultRoute: (state): string => state.user ? getDefaultAuthenticatedPath(state.user) : '/login',
    displayName: (state): string => state.user?.displayName || state.user?.username || '',
    tenantName: (state): string => state.user?.tenantName || '',
    avatarInitial: (state): string => (
      state.user?.displayName || state.user?.username || 'T'
    ).trim().slice(0, 1).toUpperCase(),
  },
  actions: {
    async bootstrap(force = false): Promise<void> {
      if (!force && this.status !== 'unknown') return
      if (bootstrapPromise && !force) return bootstrapPromise

      const generation = ++sessionGeneration
      this.status = 'loading'
      this.errorMessage = ''

      const currentBootstrap = (async () => {
        this.sessionRestoreBlocked = this.sessionRestoreBlocked || readSessionRestoreBlock()
        if (this.sessionRestoreBlocked) {
          // 显式退出后，即使服务端 Cookie 尚未撤销，也不能再通过 /me 自动恢复本地会话。
          this.clearLocalSession(true, false)
          await clearControlPlaneSession().catch(() => undefined)
          const capabilities = await fetchAuthCapabilities().catch(() => safeDefaultAuthCapabilities)
          if (generation === sessionGeneration) {
            this.capabilities = { ...capabilities }
          }
          return
        }

        try {
          const capabilities = await fetchAuthCapabilities().catch(() => safeDefaultAuthCapabilities)
          if (generation !== sessionGeneration) return
          this.capabilities = { ...capabilities }
          await initializeIdentityCsrf().catch(() => undefined)
          const user = await fetchCurrentIdentity()
          if (generation !== sessionGeneration) return
          this.applyUser(user)
        } catch (error) {
          if (generation !== sessionGeneration) return
          this.clearLocalSession(false)
          if (!(error instanceof ControlPlaneHttpError && error.status === 401)) {
            this.errorMessage = readAuthErrorMessage(error)
          }
        }
      })()
      bootstrapPromise = currentBootstrap

      try {
        await currentBootstrap
      } finally {
        if (bootstrapPromise === currentBootstrap) {
          bootstrapPromise = null
        }
      }
    },
    async login(request: AuthLoginRequest): Promise<IdentityUser> {
      const generation = ++sessionGeneration
      this.status = 'loading'
      this.errorMessage = ''
      try {
        const response = await loginAccount(request)
        if (generation !== sessionGeneration) {
          await clearSupersededTransportSession(this.sessionRestoreBlocked)
          throw new Error('登录请求已取消。')
        }
        // 登录成功会轮换服务端会话。立即为新会话协商 CSRF，避免头像等首个写请求
        // 先携带旧令牌收到一次 403，再依赖底层重试恢复。
        await initializeIdentityCsrf(true).catch(() => undefined)
        if (generation !== sessionGeneration) {
          await clearSupersededTransportSession(this.sessionRestoreBlocked)
          throw new Error('登录请求已取消。')
        }
        this.sessionRestoreBlocked = false
        persistSessionRestoreBlock(false)
        this.applyLoginResponse(response)
        return response.user
      } catch (error) {
        if (generation === sessionGeneration) {
          this.clearLocalSession(false)
          this.errorMessage = readAuthErrorMessage(error)
        }
        throw error
      }
    },
    prepareEnterpriseOidcLogin(): void {
      ++sessionGeneration
      this.sessionRestoreBlocked = false
      persistSessionRestoreBlock(false)
      this.errorMessage = ''
    },
    async changePassword(request: ChangePasswordRequest): Promise<IdentityUser> {
      const generation = ++sessionGeneration
      this.errorMessage = ''
      try {
        const response = await changeIdentityPassword(request)
        if (generation !== sessionGeneration) {
          await clearSupersededTransportSession(this.sessionRestoreBlocked)
          throw new Error('密码修改请求已取消。')
        }
        // 修改密码同样会轮换会话，后续个人主页写操作必须使用新会话的令牌。
        await initializeIdentityCsrf(true).catch(() => undefined)
        if (generation !== sessionGeneration) {
          await clearSupersededTransportSession(this.sessionRestoreBlocked)
          throw new Error('密码修改请求已取消。')
        }
        this.applyLoginResponse(response)
        return response.user
      } catch (error) {
        if (generation === sessionGeneration) {
          this.errorMessage = readAuthErrorMessage(error)
        }
        throw error
      }
    },
    async requestPasswordChangeCode(): Promise<PasswordChangeCodeAcceptedResponse> {
      this.errorMessage = ''
      try {
        return await requestIdentityPasswordChangeCode()
      } catch (error) {
        this.errorMessage = readAuthErrorMessage(error)
        throw error
      }
    },
    async logout(): Promise<void> {
      const generation = ++sessionGeneration
      this.sessionRestoreBlocked = true
      persistSessionRestoreBlock(true)
      this.errorMessage = ''
      this.clearLocalSession(true, false)

      try {
        await logoutAccount()
      } catch (_error) {
        // 远端撤销失败不能让本地重新变成已登录；恢复屏障会一直保留到下一次成功登录。
      } finally {
        if (generation === sessionGeneration) {
          await clearControlPlaneSession().catch(() => undefined)
        }
      }
    },
    handleUnauthorized(): void {
      ++sessionGeneration
      this.clearLocalSession(true)
    },
    clearLocalSession(clearScopedTabs: boolean, clearTransport = true): void {
      if (clearTransport) {
        void clearControlPlaneSession().catch(() => undefined)
      }
      if (clearScopedTabs) {
        useTabsStore().resetForLogout()
        useKeepAliveStore().resetForLogout()
      }
      useAvatarStore().reset()
      this.user = null
      this.status = 'anonymous'
    },
    applyLoginResponse(response: LoginResponse): void {
      this.applyUser(response.user)
    },
    applyUser(user: IdentityUser): void {
      const previousUserId = this.user?.id || ''
      if (previousUserId && previousUserId !== user.id) {
        useTabsStore().resetForLogout()
        useKeepAliveStore().resetForLogout()
        useAvatarStore().reset()
      }
      useKeepAliveStore().setUserScope(user.id)
      useTabsStore().setUserScope(user.id)
      this.user = user
      this.status = 'authenticated'
      this.errorMessage = ''
    },
  },
})

function readAuthErrorMessage(error: unknown): string {
  if (error instanceof ControlPlaneHttpError) return error.message
  return error instanceof Error ? error.message : '账号操作失败，请稍后重试。'
}

function readSessionRestoreBlock(): boolean {
  try {
    return typeof globalThis.localStorage !== 'undefined'
      && globalThis.localStorage.getItem(SESSION_RESTORE_BLOCK_KEY) === '1'
  } catch (_error) {
    return false
  }
}

function persistSessionRestoreBlock(blocked: boolean): void {
  try {
    if (typeof globalThis.localStorage === 'undefined') return
    if (blocked) {
      globalThis.localStorage.setItem(SESSION_RESTORE_BLOCK_KEY, '1')
    } else {
      globalThis.localStorage.removeItem(SESSION_RESTORE_BLOCK_KEY)
    }
  } catch (_error) {
    // 存储不可用时仍由当前 Pinia 实例保持 fail-closed 状态。
  }
}

async function clearSupersededTransportSession(sessionRestoreBlocked: boolean): Promise<void> {
  if (!sessionRestoreBlocked && !readSessionRestoreBlock()) return
  await clearControlPlaneSession().catch(() => undefined)
}
