package com.luenthai.tos.identity.navigation.dto;

import java.util.List;

/** 群组文件投递目标；externalSubjects 均为已绑定的 Cloudreve 用户 ID。 */
public record CloudDriveGroupRecipientsResponse(
        String groupId,
        String groupName,
        List<String> externalSubjects
) {
}
