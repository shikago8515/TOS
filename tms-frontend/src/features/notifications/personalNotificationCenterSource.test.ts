import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const componentSource = readFileSync(new URL('./PersonalNotificationCenter.vue', import.meta.url), 'utf8')
const apiSource = readFileSync(new URL('./notificationApi.ts', import.meta.url), 'utf8')

describe('PersonalNotificationCenter source contract', () => {
  it('provides a real personal inbox with unread and read-state controls', () => {
    expect(componentSource).toContain('<ElPopover')
    expect(componentSource).toContain('personal-notification-trigger__badge')
    expect(componentSource).toContain('activeFilter === \'unread\'')
    expect(componentSource).toContain('markAllPersonalNotificationsRead')
    expect(componentSource).toContain('markPersonalNotificationRead')
  })

  it('keeps the notification popover concise', () => {
    expect(componentSource).not.toContain('PERSONAL INBOX')
    expect(componentSource).not.toContain('仅你可见')
    expect(componentSource).not.toContain('账号隔离')
    expect(componentSource).not.toContain('工厂文件上传、任务完成或异常时')
    expect(componentSource).not.toContain('personal-notification-item__meta')
    expect(componentSource).not.toContain('sourceLabel(item.sourceType)')
  })

  it('loads a bounded first page and continues with an opaque cursor', () => {
    expect(componentSource).toContain('const FEED_PAGE_SIZE = 12')
    expect(componentSource).toContain('async function loadMore()')
    expect(componentSource).toContain('cursor: nextCursor.value')
    expect(apiSource).toContain("searchParams.set('cursor', cursor)")
  })

  it('never sends a recipient identity from the browser', () => {
    expect(apiSource).toContain("path: '/api/v1/notifications/read-all'")
    expect(apiSource).not.toContain('userId')
    expect(apiSource).not.toContain('tenantId')
  })

  it('subscribes to isolated realtime signals and delegates native desktop notifications to Electron', () => {
    expect(componentSource).toContain('startNotificationStream')
    expect(componentSource).toContain('onNotificationSignal')
    expect(componentSource).toContain("item.sourceType !== 'FACTORY_FILE_UPLOAD'")
    expect(componentSource).toContain('showDesktopNotification')
    expect(componentSource).toContain("buildControlPlaneUrl('/api/v1/notifications/stream')")
  })
})
