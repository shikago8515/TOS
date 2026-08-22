package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** Cloudreve 登记群组文件的受信内部请求。 */
public record CloudDriveGroupFileRequest(
        @NotBlank @Size(max = 191) String actorExternalSubject,
        @NotBlank @Size(max = 191) String externalFileId,
        @NotBlank @Size(max = 512) String shareUri,
        @NotBlank @Size(max = 255) String fileName,
        @Size(max = 1024) String relativePath,
        @Min(0) long sizeBytes
) {
}
