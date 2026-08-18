import { tosPermissions, type TosPermissionCode } from './accessControl'
import type { TosModuleDefinition } from './moduleCatalog'

export function getModuleRequiredPermission(module: TosModuleDefinition): TosPermissionCode {
  return module.requiredPermission ?? tosPermissions.portalUse
}

export function canAccessModule(
  module: TosModuleDefinition,
  permissions: ReadonlySet<TosPermissionCode>,
): boolean {
  return module.stage !== 'placeholder' && permissions.has(getModuleRequiredPermission(module))
}

export function shouldShowModuleInSidebar(
  module: TosModuleDefinition,
  permissions: ReadonlySet<TosPermissionCode>,
): boolean {
  if (module.id === 'settings' || module.id === 'automation-templates') {
    return false
  }
  return canAccessModule(module, permissions)
}
