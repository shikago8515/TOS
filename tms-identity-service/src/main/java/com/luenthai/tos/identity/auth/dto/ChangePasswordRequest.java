package com.luenthai.tos.identity.auth.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * 当前用户修改密码请求。
 *
 * @param currentPassword 当前密码
 * @param newPassword 新密码
 * @param verificationCode 常规自助改密所需的邮箱验证码；首登强制改密可省略
 * @param rememberMe 新会话是否记住登录
 */
public record ChangePasswordRequest(
        @NotBlank(message = "请输入当前密码")
        @Size(max = 256, message = "当前密码长度无效") String currentPassword,
        @NotBlank(message = "请输入新密码")
        @Size(min = 12, max = 128, message = "新密码长度必须为 12 至 128 个字符") String newPassword,
        @Pattern(regexp = "\\d{4,12}", message = "邮箱验证码格式无效") String verificationCode,
        boolean rememberMe
) {
}
