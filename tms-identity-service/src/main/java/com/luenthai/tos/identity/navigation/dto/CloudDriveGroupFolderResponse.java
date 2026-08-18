package com.luenthai.tos.identity.navigation.dto;

import java.time.Instant;

/** 当前成员可同步的共享群组文件夹。 */
public record CloudDriveGroupFolderResponse(
        String groupId,
        String groupName,
        String relativePath,
        Instant createdAt
) {
}
