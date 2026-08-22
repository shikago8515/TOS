import {
  isTosPermissionCode,
  isTosRoleCode,
  type TosPermissionCode,
  type TosRoleCode,
} from '../../domain/accessControl'

export interface IdentityUser {
  id: string
  username: string
  email: string
  displayName: string
  tenantId: string
  tenantName: string
  tenantType: string
  roleCodes: TosRoleCode[]
  permissions: TosPermissionCode[]
  workspaceCodes: string[]
  mustChangePassword: boolean
  status: IdentityUserStatus
  enabled: boolean
  lockedUntil: string
  lastLoginAt: string
  createdAt: string
  version: number
}

export type IdentityUserStatus = 'PENDING' | 'ACTIVE' | 'REJECTED'

export interface LoginRequest {
  username: string
  password: string
  rememberMe?: boolean
}

export interface EmailCodeLoginRequest {
  method: 'emailCode'
  email: string
  code: string
  rememberMe?: boolean
}

export type AuthLoginRequest = LoginRequest | EmailCodeLoginRequest

export interface LoginResponse {
  expiresAt?: string
  user: IdentityUser
}

export interface ChangePasswordRequest {
  currentPassword: string
  newPassword: string
  verificationCode?: string
  rememberMe?: boolean
}

export interface AuthCapabilities {
  registrationEnabled: boolean
  passwordResetEnabled: boolean
  emailCodeLoginEnabled: boolean
  oidcEnabled: boolean
  oidcProviderLabel: string
  oidcAuthorizationPath: string
}

export const safeDefaultAuthCapabilities: AuthCapabilities = {
  registrationEnabled: false,
  passwordResetEnabled: true,
  emailCodeLoginEnabled: false,
  oidcEnabled: false,
  oidcProviderLabel: '',
  oidcAuthorizationPath: '',
}

export function normalizeAuthCapabilities(value: unknown): AuthCapabilities {
  const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const oidcProviderLabel = readString(item.oidcProviderLabel).slice(0, 80)
  const oidcAuthorizationPath = readString(item.oidcAuthorizationPath)
  const validOidcPath = /^\/oauth2\/authorization\/[a-z0-9][a-z0-9-]{1,31}$/.test(
    oidcAuthorizationPath,
  )
  const oidcEnabled = item.oidcEnabled === true && Boolean(oidcProviderLabel) && validOidcPath
  return {
    registrationEnabled: item.registrationEnabled === true,
    passwordResetEnabled: item.passwordResetEnabled !== false,
    emailCodeLoginEnabled: item.emailCodeLoginEnabled === true,
    oidcEnabled,
    oidcProviderLabel: oidcEnabled ? oidcProviderLabel : '',
    oidcAuthorizationPath: oidcEnabled ? oidcAuthorizationPath : '',
  }
}

export function isEmailCodeLoginRequest(request: AuthLoginRequest): request is EmailCodeLoginRequest {
  return 'method' in request && request.method === 'emailCode'
}

export function normalizeIdentityUser(value: unknown): IdentityUser {
  const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    id: readString(item.id),
    username: readString(item.username),
    email: readString(item.email),
    displayName: readString(item.displayName) || readString(item.username),
    tenantId: readString(item.tenantId),
    tenantName: readString(item.tenantName),
    tenantType: readString(item.tenantType),
    roleCodes: readArray(item.roleCodes).filter(isTosRoleCode),
    permissions: readArray(item.permissions).filter(isTosPermissionCode),
    workspaceCodes: readArray(item.workspaceCodes).map(readString).filter(Boolean),
    mustChangePassword: item.mustChangePassword === true,
    status: normalizeIdentityUserStatus(item.status),
    enabled: item.enabled !== false,
    lockedUntil: readString(item.lockedUntil),
    lastLoginAt: readString(item.lastLoginAt),
    createdAt: readString(item.createdAt),
    version: readNumber(item.version),
  }
}

function normalizeIdentityUserStatus(value: unknown): IdentityUserStatus {
  return value === 'PENDING' || value === 'REJECTED' ? value : 'ACTIVE'
}

export function normalizeLoginResponse(value: unknown): LoginResponse {
  const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    expiresAt: readString(item.expiresAt) || undefined,
    user: normalizeIdentityUser(item.user),
  }
}

export function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function readNumber(value: unknown): number {
  const numberValue = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numberValue) ? numberValue : 0
}

export function readArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
