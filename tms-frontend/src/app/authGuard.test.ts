import { describe, expect, it } from 'vitest'
import type { RouteMeta } from 'vue-router'

import { tosPermissions, tosRoleCodes } from '../domain/accessControl'
import type { IdentityUser } from '../features/auth/authTypes'
import {
  canUserAccessRouteMeta,
  decideAuthNavigation,
  getDefaultAuthenticatedPath,
  getPostLoginPath,
  readSafeInternalRedirect,
  type AuthNavigationTarget,
} from './authGuard'

function identityUser(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    id: 'user-1',
    username: 'jessica',
    email: 'jessica@example.test',
    displayName: 'Jessica',
    tenantId: 'tenant-1',
    tenantName: 'TOS',
    tenantType: 'BUSINESS',
    roleCodes: [tosRoleCodes.tosBusiness],
    permissions: [tosPermissions.portalUse],
    workspaceCodes: ['jessica'],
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

function target(
  name: string,
  meta: RouteMeta = {},
  fullPath = `/${name}`,
): AuthNavigationTarget {
  return { name, meta, fullPath }
}

describe('authGuard', () => {
  it('selects the default route in password, admin, monitor, portal, and cloud-drive priority order', () => {
    expect(getDefaultAuthenticatedPath(identityUser({ mustChangePassword: true }))).toBe('/change-password')
    expect(getDefaultAuthenticatedPath(identityUser({
      roleCodes: [tosRoleCodes.platformAdmin],
      permissions: [tosPermissions.portalUse, tosPermissions.userManage],
    }))).toBe('/admin')
    expect(getDefaultAuthenticatedPath(identityUser({
      permissions: [tosPermissions.runMonitorView],
    }))).toBe('/admin/run-monitor')
    expect(getDefaultAuthenticatedPath(identityUser())).toBe('/')
    expect(getDefaultAuthenticatedPath(identityUser({
      permissions: [tosPermissions.cloudDriveOpen],
    }))).toBe('/cloud-drive')
    expect(getDefaultAuthenticatedPath(identityUser({
      permissions: [tosPermissions.userManage],
    }))).toBe('/admin')
    expect(getDefaultAuthenticatedPath(identityUser({ permissions: [] }))).toBe('/forbidden')
  })

  it('keeps administrators in the admin frontend even when login carries a root redirect', () => {
    const administrator = identityUser({
      roleCodes: [tosRoleCodes.platformAdmin],
      permissions: [tosPermissions.portalUse, tosPermissions.cloudDriveOpen, tosPermissions.userManage],
    })
    expect(getPostLoginPath(administrator, '/')).toBe('/admin')
    expect(getPostLoginPath(identityUser(), '/jane')).toBe('/jane')
  })

  it('allows public routes and redirects an authenticated login visit to the user default', () => {
    expect(decideAuthNavigation(target('register', { public: true }), {
      initialized: false,
      user: null,
    })).toBe(true)
    expect(decideAuthNavigation(target('login', { public: true }), {
      initialized: true,
      user: identityUser({ permissions: [tosPermissions.cloudDriveOpen] }),
    })).toBe('/cloud-drive')
  })

  it('redirects an uninitialized session to login with the internal target', () => {
    expect(decideAuthNavigation(target('home', {
      requiredPermission: tosPermissions.portalUse,
    }, '/?from=tab'), {
      initialized: false,
      user: null,
    })).toEqual({
      name: 'login',
      query: { redirect: '/?from=tab' },
    })
  })

  it('enforces a required password change before protected navigation', () => {
    const user = identityUser({ mustChangePassword: true })
    expect(decideAuthNavigation(target('home', {
      requiredPermission: tosPermissions.portalUse,
    }), { initialized: true, user })).toEqual({ name: 'change-password' })
    expect(decideAuthNavigation(target('change-password', { authenticatedOnly: true }), {
      initialized: true,
      user,
    })).toBe(true)
  })

  it('allows only routes covered by the required permission', () => {
    const user = identityUser()
    expect(decideAuthNavigation(target('home', {
      requiredPermission: tosPermissions.portalUse,
    }), { initialized: true, user })).toBe(true)
    expect(decideAuthNavigation(target('account-management', {
      requiredPermission: tosPermissions.userManage,
    }), { initialized: true, user })).toEqual({ name: 'forbidden' })
    expect(decideAuthNavigation(target('missing-meta'), {
      initialized: true,
      user,
    })).toEqual({ name: 'forbidden' })
  })

  it('keeps a cloud-only factory account inside the cloud-drive entry', () => {
    const factoryUser = identityUser({
      tenantType: 'FACTORY',
      roleCodes: [tosRoleCodes.factoryCloud],
      permissions: [tosPermissions.cloudDriveOpen],
    })
    expect(decideAuthNavigation(target('home', {
      requiredPermission: tosPermissions.portalUse,
    }), { initialized: true, user: factoryUser })).toEqual({ name: 'cloud-drive' })
    expect(decideAuthNavigation(target('personal-profile', {
      authenticatedOnly: true,
    }), { initialized: true, user: factoryUser })).toBe(true)
  })

  it('checks route metadata consistently for menus and tabs', () => {
    const user = identityUser()
    expect(canUserAccessRouteMeta({ public: true }, user)).toBe(true)
    expect(canUserAccessRouteMeta({ authenticatedOnly: true }, user)).toBe(true)
    expect(canUserAccessRouteMeta({ requiredPermission: tosPermissions.portalUse }, user)).toBe(true)
    expect(canUserAccessRouteMeta({ requiredPermission: tosPermissions.userManage }, user)).toBe(false)
    expect(canUserAccessRouteMeta({}, user)).toBe(false)
  })

  it('accepts only internal redirect paths', () => {
    expect(readSafeInternalRedirect(' /cloud-drive?source=login ')).toBe('/cloud-drive?source=login')
    expect(readSafeInternalRedirect('https://identity.example.test')).toBe('')
    expect(readSafeInternalRedirect('//identity.example.test')).toBe('')
    expect(readSafeInternalRedirect('/\\identity.example.test')).toBe('')
    expect(readSafeInternalRedirect('/home\nadmin')).toBe('')
    expect(readSafeInternalRedirect({ path: '/home' })).toBe('')
  })
})
