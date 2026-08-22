package com.luenthai.tos.identity.notification.dto;

import java.time.Instant;

/**
 * 当前登录用户可见的单条个人通知。
 */
public record PersonalNotificationResponse(
        String id,
        String category,
        String severity,
        String title,
        String message,
        String actionPath,
        String sourceType,
        String sourceId,
        Instant occurredAt,
        Instant readAt
) {
}
