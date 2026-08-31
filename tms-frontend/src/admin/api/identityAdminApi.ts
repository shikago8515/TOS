import { isTosRoleCode, type TosRoleCode } from '../../domain/accessControl'
import { requestControlPlaneJson } from '../../shared/api/controlPlaneClient'
import {
  normalizeIdentityUser,
  readArray,
  readNumber,
  readString,
  type IdentityUser,
} from '../../features/auth/authTypes'

export interface IdentityUserQuery {
  keyword?: string
  tenantId?: string
  roleCode?: string
  enabled?: boolean
  status?: string
  page: number
  pageSize: number
}

export interface IdentityUserPage {
  items: IdentityUser[]
  page: number
  pageSize: number
  total: number
}

export interface IdentityAdminDevice {
  bindingId: string
  tenantId: string
  userId: string
  username: string
  deviceId: string
  deviceLabel: string
  platform: string
  appVersion: string
  status: string
  boundAt: string
  lastSeenAt: string
  revokedAt: string
}

export interface IdentityAdminDevicePage {
  items: IdentityAdminDevice[]
  page: number
  pageSize: number
  total: number
}

export interface IdentityUserCreateRequest {
  username: string
  email: string
  displayName: string
  tenantId: string
  roleCodes: TosRoleCode[]
  workspaceCodes: string[]
  initialPassword: string
}

export interface IdentityUserUpdateRequest {
  username: string
  email: string
  displayName: string
  tenantId: string
  roleCodes: TosRoleCode[]
  workspaceCodes: string[]
  version: number
}

export interface IdentityTenant {
  id: string
  code: string
  name: string
  type: string
  enabled: boolean
  createdAt: string
  version: number
}

export interface IdentityTenantWriteRequest {
  code: string
  name: string
  type: string
}

export interface IdentityTenantUpdateRequest {
  code: string
  name: string
  version: number
}

export interface IdentityRole {
  code: TosRoleCode
  name: string
  permissions: string[]
}

export interface IdentityWorkspace {
  code: string
  name: string
}

export interface IdentityCloudDriveGroupMember {
  userId: string
  username: string
  email: string
  displayName: string
  role: 'OWNER' | 'MEMBER'
  enabled: boolean
  cloudDriveReady: boolean
  cloudDriveUserId: string
  avatarUpdatedAt: string
}

export interface IdentityCloudDriveGroup {
  id: string
  name: string
  description: string
  ownerUserId: string
  enabled: boolean
  version: number
  members: IdentityCloudDriveGroupMember[]
  createdAt: string
  updatedAt: string
}

export interface IdentityCloudDriveGroupCreateRequest {
  name: string
  description: string
  memberUserIds: string[]
}

export interface IdentityCloudDriveGroupUpdateRequest extends IdentityCloudDriveGroupCreateRequest {
  enabled: boolean
  version: number
}

export interface IdentityUserApprovalRequest {
  approved: boolean
  tenantId: string
  roleCodes: TosRoleCode[]
  workspaceCodes: string[]
  reason: string
  version: number
}

export async function fetchIdentityUsers(query: IdentityUserQuery): Promise<IdentityUserPage> {
  const params = new URLSearchParams({
    page: String(query.page),
    pageSize: String(query.pageSize),
  })
  if (query.keyword?.trim()) params.set('keyword', query.keyword.trim())
  if (query.tenantId?.trim()) params.set('tenantId', query.tenantId.trim())
  if (query.roleCode?.trim()) params.set('roleCode', query.roleCode.trim())
  if (typeof query.enabled === 'boolean') params.set('enabled', String(query.enabled))
  if (query.status?.trim()) params.set('status', query.status.trim())

  const response = await requestControlPlaneJson<unknown>({
    path: `/api/v1/admin/users?${params.toString()}`,
  })
  const item = response && typeof response === 'object' ? response as Record<string, unknown> : {}
  return {
    items: readArray(item.items).map(normalizeIdentityUser),
    page: readNumber(item.page) || query.page,
    pageSize: readNumber(item.pageSize) || query.pageSize,
    total: readNumber(item.total),
  }
}

export async function fetchIdentityAdminDevices(query: {
  tenantId?: string
  userId?: string
  status?: string
  page?: number
  pageSize?: number
} = {}): Promise<IdentityAdminDevicePage> {
  const page = query.page || 1
  const pageSize = query.pageSize || 100
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) })
  if (query.tenantId?.trim()) params.set('tenantId', query.tenantId.trim())
  if (query.userId?.trim()) params.set('userId', query.userId.trim())
  if (query.status?.trim()) params.set('status', query.status.trim())
  const response = await requestControlPlaneJson<unknown>({
    path: `/api/v1/admin/devices?${params.toString()}`,
  })
  const item = response && typeof response === 'object' ? response as Record<string, unknown> : {}
  const items = readArray(item.items).map(normalizeAdminDevice).filter((device) => device.deviceId)
  return {
    items,
    page: readNumber(item.page) || page,
    pageSize: readNumber(item.pageSize) || pageSize,
    total: readNumber(item.total),
  }
}

export async function createIdentityUser(
  request: IdentityUserCreateRequest,
): Promise<IdentityUser> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/admin/users',
    body: request,
  })
  return normalizeIdentityUser(response)
}

export async function updateIdentityUser(
  userId: string,
  request: IdentityUserUpdateRequest,
): Promise<IdentityUser> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'PUT',
    path: `/api/v1/admin/users/${encodeURIComponent(userId)}`,
    body: request,
  })
  return normalizeIdentityUser(response)
}

export async function updateIdentityUserStatus(
  userId: string,
  enabled: boolean,
  version: number,
): Promise<IdentityUser> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'PATCH',
    path: `/api/v1/admin/users/${encodeURIComponent(userId)}/status`,
    body: { enabled, version },
  })
  return normalizeIdentityUser(response)
}

export async function resetIdentityUserPassword(
  userId: string,
  temporaryPassword: string,
  version: number,
): Promise<void> {
  await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: `/api/v1/admin/users/${encodeURIComponent(userId)}/reset-password`,
    body: { temporaryPassword, version },
  })
}

export async function approveIdentityUser(
  userId: string,
  request: IdentityUserApprovalRequest,
): Promise<IdentityUser> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: `/api/v1/admin/users/${encodeURIComponent(userId)}/approval`,
    body: request,
  })
  return normalizeIdentityUser(response)
}

export async function fetchIdentityTenants(): Promise<IdentityTenant[]> {
  const response = await requestControlPlaneJson<unknown>({
    path: '/api/v1/admin/tenants',
  })
  return normalizeListResponse(response).map(normalizeTenant)
}

export async function createIdentityTenant(
  request: IdentityTenantWriteRequest,
): Promise<IdentityTenant> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/admin/tenants',
    body: request,
  })
  return normalizeTenant(response)
}

export async function updateIdentityTenant(
  tenantId: string,
  request: IdentityTenantUpdateRequest,
): Promise<IdentityTenant> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'PUT',
    path: `/api/v1/admin/tenants/${encodeURIComponent(tenantId)}`,
    body: request,
  })
  return normalizeTenant(response)
}

export async function updateIdentityTenantStatus(
  tenantId: string,
  enabled: boolean,
  version: number,
): Promise<IdentityTenant> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'PATCH',
    path: `/api/v1/admin/tenants/${encodeURIComponent(tenantId)}/status`,
    body: { enabled, version },
  })
  return normalizeTenant(response)
}

export async function deleteIdentityTenant(
  tenantId: string,
  version: number,
): Promise<void> {
  await requestControlPlaneJson<unknown>({
    method: 'DELETE',
    path: `/api/v1/admin/tenants/${encodeURIComponent(tenantId)}?version=${encodeURIComponent(String(version))}`,
  })
}

export async function fetchIdentityRoles(): Promise<IdentityRole[]> {
  const response = await requestControlPlaneJson<unknown>({
    path: '/api/v1/admin/roles',
  })
  return normalizeListResponse(response)
    .map((value) => {
      const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
      const code = readString(item.code)
      return {
        code,
        name: readString(item.name) || code,
        permissions: readArray(item.permissions).map(readString).filter(Boolean),
      }
    })
    .filter((role): role is IdentityRole => isTosRoleCode(role.code))
}

export async function fetchIdentityWorkspaces(): Promise<IdentityWorkspace[]> {
  const response = await requestControlPlaneJson<unknown>({
    path: '/api/v1/admin/workspaces',
  })
  return normalizeListResponse(response)
    .map((value) => {
      const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
      return {
        code: readString(item.code),
        name: readString(item.name),
      }
    })
    .filter((workspace) => Boolean(workspace.code && workspace.name))
}

export async function fetchCloudDriveGroups(): Promise<IdentityCloudDriveGroup[]> {
  const response = await requestControlPlaneJson<unknown>({
    path: '/api/v1/admin/cloud-drive-groups',
  })
  return normalizeListResponse(response).map(normalizeCloudDriveGroup).filter((group) => Boolean(group.id))
}

export async function createCloudDriveGroup(
  request: IdentityCloudDriveGroupCreateRequest,
): Promise<IdentityCloudDriveGroup> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'POST',
    path: '/api/v1/admin/cloud-drive-groups',
    body: request,
  })
  return normalizeCloudDriveGroup(response)
}

export async function updateCloudDriveGroup(
  groupId: string,
  request: IdentityCloudDriveGroupUpdateRequest,
): Promise<IdentityCloudDriveGroup> {
  const response = await requestControlPlaneJson<unknown>({
    method: 'PUT',
    path: `/api/v1/admin/cloud-drive-groups/${encodeURIComponent(groupId)}`,
    body: request,
  })
  return normalizeCloudDriveGroup(response)
}

function normalizeTenant(value: unknown): IdentityTenant {
  const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    id: readString(item.id),
    code: readString(item.code),
    name: readString(item.name),
    type: readString(item.type),
    enabled: item.enabled !== false,
    createdAt: readString(item.createdAt),
    version: readNumber(item.version),
  }
}

function normalizeCloudDriveGroup(value: unknown): IdentityCloudDriveGroup {
  const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    id: readString(item.id),
    name: readString(item.name),
    description: readString(item.description),
    ownerUserId: readString(item.ownerUserId),
    enabled: item.enabled !== false,
    version: readNumber(item.version),
    members: readArray(item.members).map((memberValue) => {
      const member = memberValue && typeof memberValue === 'object'
        ? memberValue as Record<string, unknown>
        : {}
      return {
        userId: readString(member.userId),
        username: readString(member.username),
        email: readString(member.email),
        displayName: readString(member.displayName) || readString(member.username),
        role: member.role === 'OWNER' ? 'OWNER' : 'MEMBER',
        enabled: member.enabled !== false,
        cloudDriveReady: member.cloudDriveReady === true,
        cloudDriveUserId: readString(member.cloudDriveUserId),
        avatarUpdatedAt: readString(member.avatarUpdatedAt),
      } satisfies IdentityCloudDriveGroupMember
    }).filter((member) => Boolean(member.userId)),
    createdAt: readString(item.createdAt),
    updatedAt: readString(item.updatedAt),
  }
}

function normalizeAdminDevice(value: unknown): IdentityAdminDevice {
  const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    bindingId: readString(item.bindingId),
    tenantId: readString(item.tenantId),
    userId: readString(item.userId),
    username: readString(item.username),
    deviceId: readString(item.deviceId),
    deviceLabel: readString(item.deviceLabel) || 'TOS 小助手',
    platform: readString(item.platform),
    appVersion: readString(item.appVersion),
    status: readString(item.status),
    boundAt: readString(item.boundAt),
    lastSeenAt: readString(item.lastSeenAt),
    revokedAt: readString(item.revokedAt),
  }
}

function normalizeListResponse(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return []
  return readArray((value as Record<string, unknown>).items)
}
