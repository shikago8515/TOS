export type PersonalNotificationCategory = 'FILE' | 'TASK' | 'SECURITY' | 'SYSTEM'
export type PersonalNotificationSeverity = 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR'

export interface PersonalNotification {
  id: string
  category: PersonalNotificationCategory
  severity: PersonalNotificationSeverity
  title: string
  message: string
  actionPath: string
  sourceType: string
  sourceId: string
  occurredAt: string
  readAt: string
}

export interface PersonalNotificationFeed {
  items: PersonalNotification[]
  unreadCount: number
  hasMore: boolean
  nextCursor: string
}

export interface MarkAllNotificationsReadResponse {
  markedReadCount: number
}
