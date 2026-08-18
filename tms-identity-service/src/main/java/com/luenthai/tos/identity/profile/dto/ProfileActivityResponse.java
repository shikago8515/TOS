package com.luenthai.tos.identity.profile.dto;

import java.time.Instant;

/**
 * 当前主体最近的一条安全审计活动。
 */
public record ProfileActivityResponse(
        String id,
        String actionCode,
        String resourceType,
        String resourceId,
        String resultCode,
        String sourceIp,
        String userAgent,
        Instant createdAt
) {
}
