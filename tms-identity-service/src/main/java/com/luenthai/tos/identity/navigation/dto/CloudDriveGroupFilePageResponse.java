package com.luenthai.tos.identity.navigation.dto;

import java.time.Instant;
import java.util.List;

/** 有稳定游标的群组文件同步页，避免成员历史文件过多时响应超限。 */
public record CloudDriveGroupFilePageResponse(
        List<CloudDriveGroupFileResponse> files,
        Instant nextCreatedAt,
        String nextExternalFileId,
        String nextGroupId
) {
}
