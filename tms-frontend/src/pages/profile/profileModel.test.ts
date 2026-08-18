import { describe, expect, it } from 'vitest'

import {
  activityLabel,
  activityResourceLabel,
  normalizeFactoryNotificationPreferences,
  normalizeProfileActivities,
  normalizeProfileOverview,
  normalizeProfileSessions,
  permissionLabel,
  profileAccountStatus,
  profileInitials,
  roleLabel,
  sessionDeviceLabel,
} from './profileModel'

describe('profileModel', () => {
  it('normalizes the authenticated profile without inventing account fields', () => {
    const profile = normalizeProfileOverview({
      id: 'user-1',
      username: 'factory.user',
      email: 'factory.user@example.test',
      displayName: 'Factory User',
      tenantName: 'Dongguan Factory',
      roleCodes: ['FACTORY_CLOUD', 7],
      permissions: ['cloud.drive.open', null],
      activeSessionCount: -3,
      enabled: true,
    })

    expect(profile.id).toBe('user-1')
    expect(profile.roleCodes).toEqual(['FACTORY_CLOUD'])
    expect(profile.permissions).toEqual(['cloud.drive.open'])
    expect(profile.activeSessionCount).toBe(0)
    expect(profile.lastLoginAt).toBe('')
  })

  it('drops malformed sessions and never exposes undeclared token properties', () => {
    const sessions = normalizeProfileSessions([
      {
        id: 'session-1',
        clientType: 'electron',
        sourceIp: '10.0.0.1',
        accessToken: 'must-not-flow',
        current: true,
      },
      { id: '', clientType: 'BROWSER' },
    ])

    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({ id: 'session-1', clientType: 'ELECTRON', current: true })
    expect(sessions[0]).not.toHaveProperty('accessToken')
  })

  it('maps stable identity codes to operational Chinese labels', () => {
    expect(roleLabel('PLATFORM_ADMIN')).toBe('平台管理员')
    expect(permissionLabel('cloud.drive.open')).toBe('访问共享云盘')
    expect(activityLabel('PROFILE_SESSION_REVOKED')).toBe('撤销了一台设备的会话')
    expect(activityLabel('LOGIN_BLOCKED')).toBe('登录被安全策略阻止')
    expect(activityLabel('AUTH_LOGIN_SUCCESS')).toBe('登录成功')
    expect(activityLabel('REGISTRATION_SUBMITTED')).toBe('提交了账号注册申请')
    expect(activityResourceLabel('SESSION')).toBe('会话')
    expect(profileInitials('Jessica Yuan', 'jessica')).toBe('JE')
    expect(sessionDeviceLabel({ clientType: 'BROWSER', userAgent: 'Mozilla Chrome/127' })).toBe('Google Chrome')
  })

  it('derives the visible account status from the real enabled and approval state', () => {
    expect(profileAccountStatus({ enabled: true, status: 'ACTIVE' })).toEqual({
      label: '账号正常',
      type: 'success',
    })
    expect(profileAccountStatus({ enabled: true, status: 'PENDING' })).toEqual({
      label: '待审批',
      type: 'warning',
    })
    expect(profileAccountStatus({ enabled: false, status: 'ACTIVE' })).toEqual({
      label: '已停用',
      type: 'danger',
    })
  })

  it('keeps only complete activity rows', () => {
    expect(normalizeProfileActivities([
      { id: 'audit-1', actionCode: 'LOGIN_SUCCEEDED', resultCode: 'SUCCESS' },
      { actionCode: 'LOGIN_FAILED' },
    ])).toEqual([
      expect.objectContaining({ id: 'audit-1', actionCode: 'LOGIN_SUCCEEDED' }),
    ])
  })

  it('normalizes per-user factory and email notification preferences', () => {
    expect(normalizeFactoryNotificationPreferences({
      factories: [
        { id: 'factory-1', code: 'DG', name: '东莞工厂', selected: true },
        { id: '', code: 'INVALID', name: '无效工厂', selected: true },
      ],
      emailEnabled: true,
      recipientUserId: 'must-not-flow',
    })).toEqual({
      factories: [{ id: 'factory-1', code: 'DG', name: '东莞工厂', selected: true }],
      emailEnabled: true,
    })
  })
})
