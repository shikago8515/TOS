package com.luenthai.tos.identity.profile.dto;

import java.time.Instant;

/**
 * 当前主体的一条活跃会话，不包含令牌或摘要。
 */
public record ProfileSessionResponse(
        String id,
        String clientType,
        boolean rememberMe,
        String sourceIp,
        String userAgent,
        Instant expiresAt,
        Instant lastSeenAt,
        Instant createdAt,
        boolean current
) {
}
