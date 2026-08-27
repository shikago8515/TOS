import { describe, expect, it } from 'vitest'
import {
  buildLocalAutomationScheduleRequestBody,
  buildLocalAutomationScheduleRequestPayload,
  computeLocalAutomationNextRunAt,
  describeLocalAutomationSchedule,
} from './localAutomationSchedule'

describe('localAutomationSchedule', () => {
  it('moves a passed daily time to the next local day', () => {
    const after = new Date(2026, 7, 21, 10, 30, 0)
    const next = new Date(computeLocalAutomationNextRunAt({
      cadence: 'daily',
      runTime: '09:15',
      weekdays: [1, 2, 3, 4, 5],
    }, after))

    expect(next.getFullYear()).toBe(2026)
    expect(next.getMonth()).toBe(7)
    expect(next.getDate()).toBe(22)
    expect(next.getHours()).toBe(9)
    expect(next.getMinutes()).toBe(15)
  })

  it('selects the next configured weekday', () => {
    const friday = new Date(2026, 7, 21, 10, 30, 0)
    const next = new Date(computeLocalAutomationNextRunAt({
      cadence: 'weekly',
      runTime: '08:00',
      weekdays: [1, 3],
    }, friday))

    expect(next.getDay()).toBe(1)
    expect(next.getDate()).toBe(24)
    expect(next.getHours()).toBe(8)
  })

  it('describes daily and weekly plans in user-facing language', () => {
    expect(describeLocalAutomationSchedule({
      cadence: 'daily',
      runTime: '7:05',
      weekdays: [],
    })).toBe('每天 07:05')
    expect(describeLocalAutomationSchedule({
      cadence: 'weekly',
      runTime: '18:30',
      weekdays: [1, 5],
    })).toBe('周一、周五 18:30')
  })

  it('builds a schedule without workbook fields for a no-Excel module', async () => {
    const body = await buildLocalAutomationScheduleRequestBody({
      automationId: 'ticket-owner-statistics',
      automationTitle: '统计 ticket 归属 自动化',
      routePath: '/web-automation/scenarios/ticket-owner-statistics',
      scheduleName: '每天统计 ticket',
      cadence: 'daily',
      runTime: '8:05',
      sourceFileMode: 'none',
      appId: 'microsoft-login-n8n-demo',
      executorPath: '/api/run-ticket-owner-statistics',
      credentials: { username: 'user@example.com', password: 'secret' },
    })

    expect(body.sourceFileMode).toBe('none')
    expect(body.runTime).toBe('08:05')
    expect(body).not.toHaveProperty('sourceFileName')
    expect(body).not.toHaveProperty('sourceFileBase64')
  })

  it('rejects a required-file schedule without an Excel workbook', async () => {
    await expect(buildLocalAutomationScheduleRequestBody({
      automationId: 'shipping-automation',
      automationTitle: 'VENT',
      routePath: '/web-automation/scenarios/shipping-automation',
      scheduleName: 'VENT 定时任务',
      cadence: 'daily',
      runTime: '09:00',
      sourceFileMode: 'required',
      appId: 'shipping-automation-demo',
      executorPath: '/api/run-shipping-file',
      credentials: { username: 'user@example.com', password: 'secret' },
    })).rejects.toThrow('请选择本次定时任务使用的 Excel 文件。')
  })

  it('merges a module-specific boolean option into the scheduled executor payload', () => {
    const payload = buildLocalAutomationScheduleRequestPayload(
      { shipmentScanAction: 'remove-change-equipment-id', fillOriginDeclaration: false },
      [{ key: 'fillOriginDeclaration' }],
      { fillOriginDeclaration: true },
    )

    expect(payload).toEqual({
      shipmentScanAction: 'remove-change-equipment-id',
      fillOriginDeclaration: true,
    })
  })

  it('passes the scoped Beijing scheduled-run registration to the local helper', async () => {
    const scheduledRun = {
      backendBaseUrl: 'http://172.16.8.13/tos/desktop-api',
      scheduleId: 'schedule-yuentai-1',
      startPath: '/api/automation-executor/shipping-automation/scheduled-runs',
      capabilityToken: 'schedule-capability-token',
      capabilityExpiresAt: '2027-08-26T00:00:00Z',
      requireVisibleBrowser: true,
    }
    const body = await buildLocalAutomationScheduleRequestBody({
      scheduleId: 'schedule-yuentai-1',
      automationId: 'xinlongtai-shipping-automation',
      automationTitle: 'YUEN TAI+XO',
      routePath: '/web-automation/scenarios/xinlongtai-shipping-automation',
      scheduleName: 'YUEN TAI+XO 定时任务',
      cadence: 'daily',
      runTime: '22:00',
      sourceFileMode: 'none',
      appId: 'shipping-automation-demo',
      executorPath: '/api/run-xinlongtai-shipping-file',
      requestPayload: { requireDesktopUtilityPreflight: true },
      credentials: { username: 'user@example.com', password: 'secret' },
      scheduledRun,
    })

    expect(body.scheduleId).toBe('schedule-yuentai-1')
    expect(body.scheduledRun).toEqual(scheduledRun)
    expect(body.requestPayload).toEqual({ requireDesktopUtilityPreflight: true })
  })
})
