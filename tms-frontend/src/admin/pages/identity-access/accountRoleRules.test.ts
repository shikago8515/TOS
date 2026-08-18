import { describe, expect, it } from 'vitest'

import { tosRoleCodes, type TosRoleCode } from '../../../domain/accessControl'
import type { IdentityRole, IdentityTenant } from '../../api/identityAdminApi'
import {
  getAllowedRolesForTenant,
  getDefaultRoleForTenant,
  isFactoryTenant,
  roleSelectionMatchesTenant,
} from './accountRoleRules'

function tenant(type: string): IdentityTenant {
  return {
    id: `tenant-${type}`,
    code: type,
    name: type,
    type,
    enabled: true,
    createdAt: '2026-08-11T00:00:00Z',
    version: 1,
  }
}

function role(code: TosRoleCode): IdentityRole {
  return { code, name: code, permissions: [] }
}

const roles = [
  role(tosRoleCodes.platformAdmin),
  role(tosRoleCodes.tosBusiness),
  role(tosRoleCodes.factoryCloud),
]

describe('accountRoleRules', () => {
  it('recognizes factory tenants case-insensitively', () => {
    expect(isFactoryTenant(tenant(' factory '))).toBe(true)
    expect(isFactoryTenant(tenant('BUSINESS'))).toBe(false)
    expect(isFactoryTenant(null)).toBe(false)
  })

  it('limits a factory tenant to the cloud-drive role', () => {
    const factory = tenant('FACTORY')
    expect(getAllowedRolesForTenant(factory, roles).map((item) => item.code)).toEqual([
      tosRoleCodes.factoryCloud,
    ])
    expect(getDefaultRoleForTenant(factory)).toBe(tosRoleCodes.factoryCloud)
    expect(roleSelectionMatchesTenant(factory, [tosRoleCodes.factoryCloud])).toBe(true)
    expect(roleSelectionMatchesTenant(factory, [tosRoleCodes.tosBusiness])).toBe(false)
  })

  it('limits a business tenant to TOS business or platform administrator roles', () => {
    const business = tenant('BUSINESS')
    expect(getAllowedRolesForTenant(business, roles).map((item) => item.code)).toEqual([
      tosRoleCodes.platformAdmin,
      tosRoleCodes.tosBusiness,
    ])
    expect(getDefaultRoleForTenant(business)).toBe(tosRoleCodes.tosBusiness)
    expect(roleSelectionMatchesTenant(business, [tosRoleCodes.tosBusiness])).toBe(true)
    expect(roleSelectionMatchesTenant(business, [tosRoleCodes.platformAdmin])).toBe(true)
    expect(roleSelectionMatchesTenant(business, [tosRoleCodes.factoryCloud])).toBe(false)
  })

  it('rejects missing tenants, empty roles, and multiple role selections', () => {
    expect(getAllowedRolesForTenant(null, roles)).toEqual([])
    expect(getDefaultRoleForTenant(null)).toBe('')
    expect(roleSelectionMatchesTenant(null, [tosRoleCodes.tosBusiness])).toBe(false)
    expect(roleSelectionMatchesTenant(tenant('BUSINESS'), [])).toBe(false)
    expect(roleSelectionMatchesTenant(tenant('BUSINESS'), [
      tosRoleCodes.tosBusiness,
      tosRoleCodes.platformAdmin,
    ])).toBe(false)
  })
})
