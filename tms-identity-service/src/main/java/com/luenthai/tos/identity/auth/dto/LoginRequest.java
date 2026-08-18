package com.luenthai.tos.identity.auth.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * JSON 登录请求。
 *
 * @param username 用户名或邮箱（兼容既有 JSON 字段名）
 * @param password 密码
 * @param rememberMe 是否使用受限的延长会话
 */
public record LoginRequest(
        @NotBlank(message = "请输入用户名或邮箱")
        @Size(max = 254, message = "登录标识不能超过 254 个字符") String username,
        @NotBlank(message = "请输入密码") @Size(max = 256, message = "密码长度无效") String password,
        boolean rememberMe
) {
}
