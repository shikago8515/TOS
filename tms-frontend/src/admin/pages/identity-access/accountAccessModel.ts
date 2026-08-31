import {
  tosPermissions,
  tosRoleCodes,
  type TosPermissionCode,
  type TosRoleCode,
} from '../../../domain/accessControl'
import type { IdentityRole } from '../../api/identityAdminApi'

export interface PermissionDefinition {
  code: TosPermissionCode
  labelKey: string
}

export interface SystemRoleDefinition {
  code: TosRoleCode
  labelKey: string
  organizationKey: string
}

export interface SystemRoleAccess extends SystemRoleDefinition {
  permissions: ReadonlySet<string>
  configured: boolean
}

export const permissionDefinitions: readonly PermissionDefinition[] = [
  {
    code: tosPermissions.portalUse,
    labelKey: 'account.permissions.portalUse.label',
  },
  {
    code: tosPermissions.cloudDriveOpen,
    labelKey: 'account.permissions.cloudDriveOpen.label',
  },
  {
    code: tosPermissions.userManage,
    labelKey: 'account.permissions.userManage.label',
  },
  {
    code: tosPermissions.runMonitorView,
    labelKey: 'account.permissions.runMonitorView.label',
  },
  {
    code: tosPermissions.runMonitorEvidenceRead,
    labelKey: 'account.permissions.runMonitorEvidenceRead.label',
  },
  {
    code: tosPermissions.deviceSelfManage,
    labelKey: 'account.permissions.deviceSelfManage.label',
  },
]

export const systemRoleDefinitions: readonly SystemRoleDefinition[] = [
  {
    code: tosRoleCodes.platformAdmin,
    labelKey: 'account.roles.platformAdmin',
    organizationKey: 'account.organizationTypes.headquarters',
  },
  {
    code: tosRoleCodes.tosBusiness,
    labelKey: 'account.roles.tosBusiness',
    organizationKey: 'account.organizationTypes.headquarters',
  },
  {
    code: tosRoleCodes.factoryCloud,
    labelKey: 'account.roles.factoryCloud',
    organizationKey: 'account.organizationTypes.factory',
  },
]

export function buildSystemRoleAccess(roles: readonly IdentityRole[]): SystemRoleAccess[] {
  return systemRoleDefinitions.map((definition) => {
    const configuredRole = roles.find((role) => role.code === definition.code)
    return {
      ...definition,
      permissions: new Set(configuredRole?.permissions ?? []),
      configured: Boolean(configuredRole),
    }
  })
}

export function countFactoryTenants(
  tenants: readonly { type: string; enabled: boolean }[],
): number {
  return tenants.filter(
    (tenant) => tenant.enabled && tenant.type.trim().toUpperCase() === 'FACTORY',
  ).length
}
