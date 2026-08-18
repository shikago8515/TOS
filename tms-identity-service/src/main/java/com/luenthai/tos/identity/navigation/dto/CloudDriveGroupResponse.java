package com.luenthai.tos.identity.navigation.dto;

import java.time.Instant;
import java.util.List;

/** 管理端共享群组完整视图。 */
public record CloudDriveGroupResponse(
        String id,
        String name,
        String description,
        String ownerUserId,
        boolean enabled,
        long version,
        List<CloudDriveGroupMemberResponse> members,
        Instant createdAt,
        Instant updatedAt
) {
}
