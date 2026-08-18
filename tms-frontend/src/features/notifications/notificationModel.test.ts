import { describe, expect, it } from 'vitest'

import {
  formatNotificationTime,
  isSafeNotificationActionPath,
  normalizePersonalNotificationFeed,
  notificationCategoryLabel,
  notificationIconName,
} from './notificationModel'

describe('notificationModel', () => {
  it('normalizes a personal feed without trusting invalid routes or enum values', () => {
    const feed = normalizePersonalNotificationFeed({
      unreadCount: 3.9,
      hasMore: true,
      nextCursor: 'cursor-1',
      items: [
        {
          id: 'notification-1',
          category: 'FILE',
          severity: 'SUCCESS',
          title: '文件上传完成',
          message: '工厂文件已进入共享区。',
          actionPath: '/cloud-drive',
          occurredAt: '2026-08-11T01:00:00Z',
          readAt: null,
        },
        {
          id: 'notification-2',
          category: 'UNKNOWN',
          severity: 'UNKNOWN',
          title: '不安全跳转',
          message: '客户端必须再次校验操作路径。',
          actionPath: 'https://evil.example',
          occurredAt: 'invalid',
        },
        { id: '', title: '', message: '' },
      ],
    })

    expect(feed.unreadCount).toBe(3)
    expect(feed.hasMore).toBe(true)
    expect(feed.nextCursor).toBe('cursor-1')
    expect(feed.items).toHaveLength(2)
    expect(feed.items[0]?.actionPath).toBe('/cloud-drive')
    expect(feed.items[1]).toMatchObject({
      category: 'SYSTEM',
      severity: 'INFO',
      actionPath: '',
      occurredAt: '',
    })
  })

  it('formats recent times and maps operational categories to labels and icons', () => {
    const now = new Date('2026-08-11T02:00:00Z')
    expect(formatNotificationTime('2026-08-11T01:59:40Z', now)).toBe('刚刚')
    expect(formatNotificationTime('2026-08-11T01:42:00Z', now)).toBe('18 分钟前')
    expect(formatNotificationTime('2026-08-10T20:00:00Z', now)).toBe('6 小时前')
    expect(notificationCategoryLabel('TASK')).toBe('任务动态')
    expect(notificationIconName({
      id: '1',
      category: 'FILE',
      severity: 'SUCCESS',
      title: 'done',
      message: 'done',
      actionPath: '',
      sourceType: '',
      sourceId: '',
      occurredAt: '',
      readAt: '',
    })).toBe('files')
  })

  it('only allows router-local action paths', () => {
    expect(isSafeNotificationActionPath('/web-automation?run=42')).toBe(true)
    expect(isSafeNotificationActionPath('//evil.example/path')).toBe(false)
    expect(isSafeNotificationActionPath('https://evil.example/path')).toBe(false)
    expect(isSafeNotificationActionPath('/path\\escape')).toBe(false)
  })
})
