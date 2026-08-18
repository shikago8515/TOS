package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 登记共享群组中的逻辑子文件夹。 */
public record CloudDriveGroupFolderRequest(
        @NotBlank @Size(max = 191) String actorExternalSubject,
        @NotBlank @Size(max = 1024) String relativePath
) {
}
