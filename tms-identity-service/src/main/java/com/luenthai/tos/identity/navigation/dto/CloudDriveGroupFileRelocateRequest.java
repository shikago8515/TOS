package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.Size;
import java.util.List;

/** Cloudreve 发起群组级文件移动时提交的受信内部请求。 */
public record CloudDriveGroupFileRelocateRequest(
        @NotBlank @Size(max = 191) String actorExternalSubject,
        @NotEmpty @Size(max = 100) List<@Valid CloudDriveGroupFileRelocateItem> files,
        @Size(max = 1024) String destinationRelativePath
) {
}
