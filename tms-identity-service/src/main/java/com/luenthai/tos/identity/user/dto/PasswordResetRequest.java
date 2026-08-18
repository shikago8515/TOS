package com.luenthai.tos.identity.user.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;

/**
 * 管理员重置密码请求。
 *
 * @param temporaryPassword 一次性临时密码
 * @param version 当前版本
 */
public record PasswordResetRequest(
        @NotBlank(message = "临时密码不能为空")
        @Size(min = 12, max = 128, message = "临时密码长度必须为 12 至 128 个字符") String temporaryPassword,
        @PositiveOrZero(message = "版本号无效") long version
) {
}
