import { describe, expect, it } from 'vitest'

import { tosPermissions, type TosPermissionCode } from './accessControl'
import {
  canAccessModule,
  getModuleRequiredPermission,
  shouldShowModuleInSidebar,
} from './moduleAccess'
import type { TosModuleDefinition } from './moduleCatalog'

function moduleDefinition(overrides: Partial<TosModuleDefinition> = {}): TosModuleDefinition {
  return {
    id: 'home',
    path: '/',
    routeName: 'home',
    title: 'Home',
    titleEn: 'Home',
    navLabel: 'Home',
    navLabelEn: 'Home',
    group: 'home',
    category: 'system',
    stage: 'production',
    description: '',
    descriptionEn: '',
    order: 1,
    ...overrides,
  }
}

function permissions(...values: TosPermissionCode[]): ReadonlySet<TosPermissionCode> {
  return new Set(values)
}

describe('moduleAccess', () => {
  it('defaults catalog modules to the TOS portal permission', () => {
    expect(getModuleRequiredPermission(moduleDefinition())).toBe(tosPermissions.portalUse)
    expect(canAccessModule(moduleDefinition(), permissions(tosPermissions.portalUse))).toBe(true)
    expect(canAccessModule(moduleDefinition(), permissions(tosPermissions.cloudDriveOpen))).toBe(false)
  })

  it('honors an explicit module permission', () => {
    const cloudDrive = moduleDefinition({
      id: 'cloud-drive',
      path: '/cloud-drive',
      routeName: 'cloud-drive',
      requiredPermission: tosPermissions.cloudDriveOpen,
    })
    expect(getModuleRequiredPermission(cloudDrive)).toBe(tosPermissions.cloudDriveOpen)
    expect(canAccessModule(cloudDrive, permissions(tosPermissions.cloudDriveOpen))).toBe(true)
    expect(canAccessModule(cloudDrive, permissions(tosPermissions.portalUse))).toBe(false)
  })

  it('never exposes placeholder modules', () => {
    expect(canAccessModule(
      moduleDefinition({ stage: 'placeholder' }),
      permissions(tosPermissions.portalUse),
    )).toBe(false)
  })

  it('keeps settings and automation templates out of the regular sidebar', () => {
    const portalPermissions = permissions(tosPermissions.portalUse)
    expect(shouldShowModuleInSidebar(moduleDefinition({ id: 'settings' }), portalPermissions)).toBe(false)
    expect(shouldShowModuleInSidebar(
      moduleDefinition({ id: 'automation-templates' }),
      portalPermissions,
    )).toBe(false)
    expect(shouldShowModuleInSidebar(moduleDefinition({ id: 'home' }), portalPermissions)).toBe(true)
  })
})
