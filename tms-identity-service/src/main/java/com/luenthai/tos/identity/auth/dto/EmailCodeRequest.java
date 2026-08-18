package com.luenthai.tos.identity.auth.dto;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * 请求发送登录、注册或找回密码邮箱验证码。
 *
 * @param email 规范化前邮箱
 */
public record EmailCodeRequest(
        @NotBlank(message = "邮箱不能为空") @Email(message = "邮箱格式无效")
        @Size(max = 254, message = "邮箱不能超过 254 个字符") String email
) {
}
