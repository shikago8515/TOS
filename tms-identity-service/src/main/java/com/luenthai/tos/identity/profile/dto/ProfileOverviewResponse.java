package com.luenthai.tos.identity.profile.dto;

import java.time.Instant;
import java.util.List;

/**
 * 当前登录主体的个人主页概览。
 */
public record ProfileOverviewResponse(
        String id,
        String username,
        String email,
        String displayName,
        String tenantId,
        String tenantName,
        String tenantType,
        List<String> roleCodes,
        List<String> permissions,
        boolean mustChangePassword,
        String status,
        boolean enabled,
        Instant lastLoginAt,
        Instant createdAt,
        long version,
        int activeSessionCount
) {
}
