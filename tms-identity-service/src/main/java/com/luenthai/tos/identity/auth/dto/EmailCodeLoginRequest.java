package com.luenthai.tos.identity.auth.dto;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * 企业邮箱验证码登录请求。
 *
 * @param email 账号绑定的企业邮箱
 * @param code 短时、单次消费的邮箱验证码
 * @param rememberMe 是否使用受限的延长会话
 */
public record EmailCodeLoginRequest(
        @NotBlank(message = "邮箱不能为空") @Email(message = "邮箱格式无效")
        @Size(max = 254, message = "邮箱不能超过 254 个字符") String email,
        @NotBlank(message = "请输入邮箱验证码")
        @Pattern(regexp = "\\d{4,12}", message = "邮箱验证码格式无效") String code,
        boolean rememberMe
) {
}
