package com.luenthai.tos.identity.auth.dto;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * 邮箱验证码确认后的密码重置请求。
 */
public record PasswordResetConfirmRequest(
        @NotBlank(message = "邮箱不能为空") @Email(message = "邮箱格式无效")
        @Size(max = 254, message = "邮箱不能超过 254 个字符") String email,
        @NotBlank(message = "验证码不能为空") @Size(min = 4, max = 12, message = "验证码格式无效") String code,
        @NotBlank(message = "新密码不能为空") @Size(min = 12, max = 128, message = "新密码长度必须为 12 至 128 个字符") String newPassword
) {
}
