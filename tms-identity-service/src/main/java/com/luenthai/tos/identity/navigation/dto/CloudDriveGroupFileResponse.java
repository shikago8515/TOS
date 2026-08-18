package com.luenthai.tos.identity.navigation.dto;

import java.time.Instant;

/** 当前成员可同步的历史群组文件。 */
public record CloudDriveGroupFileResponse(
        String groupId,
        String groupName,
        String externalFileId,
        String shareUri,
        String fileName,
        String relativePath,
        long sizeBytes,
        String ownerExternalSubject,
        Instant createdAt
) {
}
