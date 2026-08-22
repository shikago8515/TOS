import {
  tosRoleCodes,
  type TosRoleCode,
} from '../../../domain/accessControl'
import type {
  IdentityRole,
  IdentityTenant,
} from '../../api/identityAdminApi'

export function isFactoryTenant(tenant: Pick<IdentityTenant, 'type'> | null | undefined): boolean {
  return tenant?.type.trim().toUpperCase() === 'FACTORY'
}

export function getAllowedRolesForTenant(
  tenant: IdentityTenant | null | undefined,
  roles: readonly IdentityRole[],
): IdentityRole[] {
  if (!tenant) return []
  const allowedCodes: readonly TosRoleCode[] = isFactoryTenant(tenant)
    ? [tosRoleCodes.factoryCloud]
    : [tosRoleCodes.tosBusiness, tosRoleCodes.platformAdmin]
  return roles.filter((role) => allowedCodes.includes(role.code))
}

export function getDefaultRoleForTenant(
  tenant: IdentityTenant | null | undefined,
): TosRoleCode | '' {
  if (!tenant) return ''
  return isFactoryTenant(tenant) ? tosRoleCodes.factoryCloud : tosRoleCodes.tosBusiness
}

export function roleSelectionMatchesTenant(
  tenant: IdentityTenant | null | undefined,
  roleCodes: readonly TosRoleCode[],
): boolean {
  if (!tenant || roleCodes.length !== 1) return false
  const selected = roleCodes[0]
  return isFactoryTenant(tenant)
    ? selected === tosRoleCodes.factoryCloud
    : selected === tosRoleCodes.tosBusiness || selected === tosRoleCodes.platformAdmin
}
