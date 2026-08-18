package com.luenthai.tos.identity.navigation.dto;

import java.time.Instant;

/** 管理端共享群组成员视图。 */
public record CloudDriveGroupMemberResponse(
        String userId,
        String username,
        String email,
        String displayName,
        String role,
        String membershipStatus,
        boolean enabled,
        boolean cloudDriveReady,
        String cloudDriveUserId,
        Instant avatarUpdatedAt
) {
}
