package com.luenthai.tos.identity.navigation.dto;

import java.util.List;

/** 群组文件中心路径更新结果，以及需要同步快捷文件的成员。 */
public record CloudDriveGroupFileRelocateResponse(
        String groupId,
        String groupName,
        List<String> externalSubjects,
        List<CloudDriveGroupFileResponse> files
) {
}
