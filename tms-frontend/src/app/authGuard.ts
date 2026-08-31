import type { RouteLocationRaw, RouteMeta } from 'vue-router'

import { tosPermissions, type TosPermissionCode } from '../domain/accessControl'
import type { IdentityUser } from '../features/auth/authTypes'

export interface AuthNavigationTarget {
  fullPath: string
  name?: unknown
  meta: RouteMeta
}

export interface AuthNavigationSession {
  initialized: boolean
  user: IdentityUser | null
}

export function getDefaultAuthenticatedPath(user: IdentityUser): string {
  if (user.mustChangePassword) {
    return '/change-password'
  }
  if (user.permissions.includes(tosPermissions.userManage)) {
    return '/admin'
  }
  if (user.permissions.includes(tosPermissions.runMonitorView)) {
    return '/admin/run-monitor'
  }
  if (user.permissions.includes(tosPermissions.portalUse)) {
    return '/'
  }
  if (user.permissions.includes(tosPermissions.cloudDriveOpen)) {
    return '/cloud-drive'
  }
  return '/forbidden'
}

export function getPostLoginPath(user: IdentityUser, redirectValue: unknown): string {
  const defaultPath = getDefaultAuthenticatedPath(user)
  if (user.mustChangePassword || user.permissions.includes(tosPermissions.userManage)) {
    return defaultPath
  }
  return readSafeInternalRedirect(redirectValue) || defaultPath
}

export function decideAuthNavigation(
  target: AuthNavigationTarget,
  session: AuthNavigationSession,
): true | RouteLocationRaw {
  const routeName = typeof target.name === 'string' ? target.name : ''
  const user = session.user

  if (target.meta.public === true) {
    if (user && ['login', 'register', 'forgot-password'].includes(routeName)) {
      return getDefaultAuthenticatedPath(user)
    }
    return true
  }

  if (!session.initialized || !user) {
    return {
      name: 'login',
      query: target.fullPath && target.fullPath !== '/login' ? { redirect: target.fullPath } : undefined,
    }
  }

  if (user.mustChangePassword && routeName !== 'change-password') {
    return { name: 'change-password' }
  }

  if (routeName === 'change-password' || target.meta.authenticatedOnly === true) {
    return true
  }

  const requiredPermission = target.meta.requiredPermission
  if (typeof requiredPermission !== 'string') {
    return { name: 'forbidden' }
  }

  if (user.permissions.includes(requiredPermission as TosPermissionCode)) {
    return true
  }

  if (
    user.permissions.includes(tosPermissions.cloudDriveOpen)
    && !user.permissions.includes(tosPermissions.portalUse)
  ) {
    return { name: 'cloud-drive' }
  }

  return { name: 'forbidden' }
}

export function canUserAccessRouteMeta(meta: RouteMeta, user: IdentityUser): boolean {
  if (meta.public === true || meta.authenticatedOnly === true) {
    return true
  }
  return typeof meta.requiredPermission === 'string'
    && user.permissions.includes(meta.requiredPermission as TosPermissionCode)
}

export function readSafeInternalRedirect(value: unknown): string {
  if (typeof value !== 'string') return ''
  const normalized = value.trim()
  if (
    !normalized.startsWith('/')
    || normalized.startsWith('//')
    || normalized.includes('\\')
    || Array.from(normalized).some((character) => character.charCodeAt(0) < 32)
  ) {
    return ''
  }
  return normalized
}
