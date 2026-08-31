export const tosPermissions = {
  portalUse: 'tos.portal.use',
  cloudDriveOpen: 'cloud.drive.open',
  userManage: 'iam.user.manage',
  runMonitorView: 'run.monitor.view',
  runMonitorEvidenceRead: 'run.monitor.evidence.read',
  deviceSelfManage: 'device.self.manage',
} as const

export type TosPermissionCode = (typeof tosPermissions)[keyof typeof tosPermissions]

export const tosRoleCodes = {
  platformAdmin: 'PLATFORM_ADMIN',
  tosBusiness: 'TOS_BUSINESS',
  factoryCloud: 'FACTORY_CLOUD',
} as const

export type TosRoleCode = (typeof tosRoleCodes)[keyof typeof tosRoleCodes]

const knownPermissionCodes = new Set<string>(Object.values(tosPermissions))
const knownRoleCodes = new Set<string>(Object.values(tosRoleCodes))

export function isTosPermissionCode(value: unknown): value is TosPermissionCode {
  return typeof value === 'string' && knownPermissionCodes.has(value)
}
export function isTosRoleCode(value: unknown): value is TosRoleCode {
  return typeof value === 'string' && knownRoleCodes.has(value)
}
