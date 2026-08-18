package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.Set;

/** 更新共享群组及完整成员集合请求。 */
public record CloudDriveGroupUpdateRequest(
        @NotBlank @Size(min = 2, max = 96) String name,
        @Size(max = 255) String description,
        boolean enabled,
        @Min(0) long version,
        @Size(max = 200) Set<@NotBlank @Size(max = 36) String> memberUserIds
) {
}
