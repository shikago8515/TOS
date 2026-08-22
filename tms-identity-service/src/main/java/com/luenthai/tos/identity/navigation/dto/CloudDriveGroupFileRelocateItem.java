package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 单个共享群组文件的原位置，用于并发安全地迁移中心路径。 */
public record CloudDriveGroupFileRelocateItem(
        @NotBlank @Size(max = 191) String externalFileId,
        @Size(max = 1024) String sourceRelativePath
) {
}
