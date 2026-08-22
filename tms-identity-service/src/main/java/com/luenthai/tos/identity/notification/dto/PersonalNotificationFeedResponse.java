package com.luenthai.tos.identity.notification.dto;

import java.util.List;

/**
 * 个人通知列表与未读总数的一致性快照。
 */
public record PersonalNotificationFeedResponse(
        List<PersonalNotificationResponse> items,
        int unreadCount,
        boolean hasMore,
        String nextCursor
) {
}
