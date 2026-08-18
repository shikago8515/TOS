package com.luenthai.tos.identity.profile.dto;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * 本人可修改的最小资料集合；邮箱和账号标识不在此契约中。
 */
public record ProfileUpdateRequest(
        @NotBlank(message = "显示名不能为空")
        @Size(max = 96, message = "显示名不能超过 96 个字符")
        String displayName,
        @Min(value = 0, message = "资料版本无效")
        long version
) {
}
