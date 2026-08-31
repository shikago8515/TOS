import { describe, expect, it } from 'vitest'

import { tosPermissions, tosRoleCodes } from '../../../domain/accessControl'
import type { IdentityRole } from '../../api/identityAdminApi'
import {
  buildSystemRoleAccess,
  countFactoryTenants,
  permissionDefinitions,
} from './accountAccessModel'

describe('accountAccessModel', () => {
  it('keeps the three fixed system roles in a stable operational order', () => {
    const roles: IdentityRole[] = [
      {
        code: tosRoleCodes.factoryCloud,
        name: 'Factory Cloud',
        permissions: [tosPermissions.cloudDriveOpen],
      },
      {
        code: tosRoleCodes.platformAdmin,
        name: 'Platform Admin',
        permissions: Object.values(tosPermissions),
      },
    ]

    const access = buildSystemRoleAccess(roles)

    expect(access.map((role) => role.code)).toEqual([
      tosRoleCodes.platformAdmin,
      tosRoleCodes.tosBusiness,
      tosRoleCodes.factoryCloud,
    ])
    expect(access[0]?.permissions.has(tosPermissions.userManage)).toBe(true)
    expect(access[1]?.configured).toBe(false)
    expect(access[2]?.permissions.has(tosPermissions.portalUse)).toBe(false)
  })

  it('defines each supported permission exactly once', () => {
    expect(permissionDefinitions.map((permission) => permission.code)).toEqual([
      tosPermissions.portalUse,
      tosPermissions.cloudDriveOpen,
      tosPermissions.userManage,
      tosPermissions.runMonitorView,
      tosPermissions.runMonitorEvidenceRead,
      tosPermissions.deviceSelfManage,
    ])
    expect(new Set(permissionDefinitions.map((permission) => permission.code)).size)
      .toBe(permissionDefinitions.length)
  })

  it('counts only enabled factory organizations', () => {
    expect(countFactoryTenants([
      { type: 'FACTORY', enabled: true },
      { type: ' factory ', enabled: true },
      { type: 'FACTORY', enabled: false },
      { type: 'HEADQUARTERS', enabled: true },
    ])).toBe(2)
  })
})
