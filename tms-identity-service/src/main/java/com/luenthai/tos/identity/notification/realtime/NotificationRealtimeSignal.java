package com.luenthai.tos.identity.notification.realtime;

import java.time.Instant;

/** Redis 中仅传播通知主键与目标用户，不传播文件详情或邮件地址。 */
public record NotificationRealtimeSignal(
        String userId,
        String notificationId,
        String originId,
        Instant occurredAt
) {
}
