package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.Set;

/** 创建共享群组请求，只接收已有 TOS 用户 ID。 */
public record CloudDriveGroupCreateRequest(
        @NotBlank @Size(min = 2, max = 96) String name,
        @Size(max = 255) String description,
        @Size(max = 200) Set<@NotBlank @Size(max = 36) String> memberUserIds
) {
}
