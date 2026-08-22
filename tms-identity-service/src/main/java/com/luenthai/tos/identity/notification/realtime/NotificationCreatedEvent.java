package com.luenthai.tos.identity.notification.realtime;

import java.time.Instant;

/** 数据库通知提交后用于实时唤醒客户端的最小事件。 */
public record NotificationCreatedEvent(String userId, String notificationId, Instant occurredAt) {
}
