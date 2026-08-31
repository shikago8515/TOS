import { describe, expect, it } from 'vitest'

import {
  analysisSuggestion,
  defaultMonitorDates,
  devicePresenceLabel,
  isDeviceRecentlySeen,
  monitorDirectoryTenantId,
  scopeFromQuery,
  scopeQuery,
  userMonitorHistoryMode,
} from './userMonitorModel'

describe('userMonitorModel', () => {
  it('loads every tenant for platform administrators while keeping tenant users scoped', () => {
    expect(monitorDirectoryTenantId({
      tenantId: 'HEADQUARTERS',
      roleCodes: ['PLATFORM_ADMIN'],
    })).toBeUndefined()
    expect(monitorDirectoryTenantId({
      tenantId: 'TMS',
      roleCodes: ['TOS_BUSINESS'],
    })).toBe('TMS')
    expect(monitorDirectoryTenantId(null)).toBeUndefined()
  })

  it('uses immutable userId and preserves monitor scope in the URL query', () => {
    const scope = scopeFromQuery({
      userId: 'user-jane', conversationId: 'conversation-1', workspace: 'jane', device: 'pc-01',
      dateFrom: '2026-08-20', dateTo: '2026-08-29',
    })
    expect(scopeQuery(scope)).toEqual({
      mode: 'users', userId: 'user-jane', conversationId: 'conversation-1', workspaceId: 'jane', deviceId: 'pc-01',
      dateFrom: '2026-08-20', dateTo: '2026-08-29',
    })
  })

  it('falls back to an inclusive seven-day local range for invalid dates', () => {
    const now = new Date(2026, 7, 29, 10, 0, 0)
    expect(defaultMonitorDates(now)).toEqual({ dateFrom: '2026-08-23', dateTo: '2026-08-29' })
    expect(scopeFromQuery({ dateFrom: 'bad' }, now)).toMatchObject({
      conversationId: '',
      dateFrom: '2026-08-23', dateTo: '2026-08-29',
    })
  })

  it('labels a helper as recently active only from an active recent lastSeenAt', () => {
    const now = Date.parse('2026-08-29T10:00:00Z')
    const recent = { status: 'ACTIVE', lastSeenAt: '2026-08-29T09:58:00Z' }
    expect(isDeviceRecentlySeen(recent, now)).toBe(true)
    expect(devicePresenceLabel([{ ...recent, deviceId: 'pc', bindingId: 'b', tenantId: 't', userId: 'u', username: 'jane', deviceLabel: 'PC', platform: '', appVersion: '', boundAt: '', revokedAt: '' }], now)).toBe('最近活跃')
    expect(isDeviceRecentlySeen({ ...recent, status: 'REVOKED' }, now)).toBe(false)
  })

  it('adds a browser history entry only when the monitored user changes', () => {
    expect(userMonitorHistoryMode('', 'user-jane')).toBe('push')
    expect(userMonitorHistoryMode('user-jane', 'user-jason')).toBe('push')
    expect(userMonitorHistoryMode('user-jane', 'user-jane')).toBe('replace')
  })

  it('suggests binding-scoped helper logs when an active helper has no runs', () => {
    expect(analysisSuggestion(null, [{ status: 'ACTIVE' }])).toContain('当前绑定会话之后')
    expect(analysisSuggestion(null, [{ status: 'ACTIVE' }])).toContain('实时校验唯一在线证据通道')
  })

  it('keeps the binding and first-run guidance when no active helper exists', () => {
    const original = '当前范围内还没有结构化运行遥测，可先确认小助手已绑定并完成一次任务。'
    expect(analysisSuggestion(null, [])).toBe(original)
    expect(analysisSuggestion(null, [{ status: 'REVOKED' }])).toBe(original)
  })
})
