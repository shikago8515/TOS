package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** Cloudreve 当前账号创建共享群组。 */
public record CloudDriveGroupUserCreateRequest(
        @NotBlank @Size(min = 2, max = 96) String name,
        @Size(max = 255) String description
) {
}
