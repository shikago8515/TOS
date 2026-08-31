import { beforeEach, describe, expect, it, vi } from 'vitest'

import { tosRoleCodes } from '../../domain/accessControl'

const { requestControlPlaneJsonMock } = vi.hoisted(() => ({
  requestControlPlaneJsonMock: vi.fn(),
}))

vi.mock('../../shared/api/controlPlaneClient', () => ({
  requestControlPlaneJson: requestControlPlaneJsonMock,
}))

import {
  createIdentityTenant,
  createCloudDriveGroup,
  createIdentityUser,
  deleteIdentityTenant,
  fetchIdentityAdminDevices,
  fetchIdentityUsers,
  fetchCloudDriveGroups,
  fetchIdentityWorkspaces,
  resetIdentityUserPassword,
  updateIdentityTenant,
  updateIdentityTenantStatus,
  updateIdentityUser,
  updateCloudDriveGroup,
} from './identityAdminApi'

beforeEach(() => {
  requestControlPlaneJsonMock.mockReset()
})

describe('admin identityAdminApi', () => {
  it('sends every supported account filter to the Java query contract', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 })

    await fetchIdentityUsers({
      keyword: 'factory',
      tenantId: 'tenant-1',
      roleCode: tosRoleCodes.factoryCloud,
      enabled: false,
      status: 'PENDING',
      page: 1,
      pageSize: 20,
    })

    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      path: '/api/v1/admin/users?page=1&pageSize=20&keyword=factory&tenantId=tenant-1&roleCode=FACTORY_CLOUD&enabled=false&status=PENDING',
    })
  })

  it('keeps email in both administrator create and update payloads', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ id: 'user-1' })
    const createRequest = {
      username: 'factory.user',
      email: 'factory.user@example.test',
      displayName: 'Factory User',
      tenantId: 'tenant-1',
      roleCodes: [tosRoleCodes.factoryCloud],
      workspaceCodes: ['jessica', 'jane'],
      initialPassword: 'Temporary-123!',
    }
    await createIdentityUser(createRequest)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'POST',
      path: '/api/v1/admin/users',
      body: createRequest,
    })

    const updateRequest = {
      username: 'factory.user',
      email: 'new-address@example.test',
      displayName: 'Factory User',
      tenantId: 'tenant-1',
      roleCodes: [tosRoleCodes.factoryCloud],
      workspaceCodes: ['jane'],
      version: 3,
    }
    await updateIdentityUser('user-1', updateRequest)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'PUT',
      path: '/api/v1/admin/users/user-1',
      body: updateRequest,
    })
  })

  it('loads trusted helper bindings for one tenant without exposing secrets', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({
      items: [{
        bindingId: 'binding-1', tenantId: 'tenant-1', userId: 'user-jane', username: 'jane',
        deviceId: 'device-1', deviceLabel: 'Jane PC', status: 'ACTIVE',
        lastSeenAt: '2026-08-29T10:00:00Z',
      }],
      page: 1, pageSize: 100, total: 1,
    })

    await expect(fetchIdentityAdminDevices({ tenantId: 'tenant-1', page: 1, pageSize: 100 }))
      .resolves.toMatchObject({ items: [{ userId: 'user-jane', deviceId: 'device-1' }], total: 1 })
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      path: '/api/v1/admin/devices?page=1&pageSize=100&tenantId=tenant-1',
    })
  })

  it('loads the administrator workspace options from the identity service', async () => {
    requestControlPlaneJsonMock.mockResolvedValue([
      { code: 'jessica', name: 'Jessica' },
      { code: 'finance-excel', name: 'Lucia' },
    ])

    await expect(fetchIdentityWorkspaces()).resolves.toEqual([
      { code: 'jessica', name: 'Jessica' },
      { code: 'finance-excel', name: 'Lucia' },
    ])
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      path: '/api/v1/admin/workspaces',
    })
  })

  it('submits the administrator-provided temporary password and optimistic-lock version', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ id: 'user-1', version: 4 })
    await resetIdentityUserPassword('user-1', 'Temporary-123!', 3)
    expect(requestControlPlaneJsonMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/v1/admin/users/user-1/reset-password',
      body: { temporaryPassword: 'Temporary-123!', version: 3 },
    })
  })

  it('uses the versioned organization maintenance contract', async () => {
    requestControlPlaneJsonMock.mockResolvedValue({ id: 'tenant-1', version: 4 })
    const createRequest = { code: 'DG-FACTORY', name: '东莞工厂', type: 'FACTORY' }
    await createIdentityTenant(createRequest)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'POST',
      path: '/api/v1/admin/tenants',
      body: createRequest,
    })

    const updateRequest = { code: 'DG-FACTORY', name: '东莞一厂', version: 3 }
    await updateIdentityTenant('tenant-1', updateRequest)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'PUT',
      path: '/api/v1/admin/tenants/tenant-1',
      body: updateRequest,
    })

    await updateIdentityTenantStatus('tenant-1', false, 4)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'PATCH',
      path: '/api/v1/admin/tenants/tenant-1/status',
      body: { enabled: false, version: 4 },
    })

    await deleteIdentityTenant('tenant-1', 5)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'DELETE',
      path: '/api/v1/admin/tenants/tenant-1?version=5',
    })
  })

  it('uses existing user IDs for cloud-drive group membership', async () => {
    requestControlPlaneJsonMock.mockResolvedValue([])
    await fetchCloudDriveGroups()
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      path: '/api/v1/admin/cloud-drive-groups',
    })

    const createRequest = {
      name: 'TMS 共享资料',
      description: 'TMS 团队文件',
      memberUserIds: ['user-1', 'user-2'],
    }
    requestControlPlaneJsonMock.mockResolvedValue({ id: 'group-1', ...createRequest })
    await createCloudDriveGroup(createRequest)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'POST',
      path: '/api/v1/admin/cloud-drive-groups',
      body: createRequest,
    })

    const updateRequest = { ...createRequest, enabled: true, version: 2 }
    await updateCloudDriveGroup('group-1', updateRequest)
    expect(requestControlPlaneJsonMock).toHaveBeenLastCalledWith({
      method: 'PUT',
      path: '/api/v1/admin/cloud-drive-groups/group-1',
      body: updateRequest,
    })
  })
})
