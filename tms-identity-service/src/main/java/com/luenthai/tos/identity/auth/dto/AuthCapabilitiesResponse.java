package com.luenthai.tos.identity.auth.dto;

/**
 * 登录前可公开读取的身份功能开关，不包含 Redis、SMTP 或密钥配置细节。
 *
 * @param registrationEnabled 是否允许公开注册申请
 * @param passwordResetEnabled 是否提供密码找回入口
 * @param emailCodeLoginEnabled 是否提供企业邮箱验证码登录
 * @param oidcEnabled 是否提供标准企业 OIDC 统一登录
 * @param oidcProviderLabel 登录页显示的身份提供方名称
 * @param oidcAuthorizationPath 由服务端生成的同源授权入口，不包含外部 IdP 地址或客户端信息
 */
public record AuthCapabilitiesResponse(
        boolean registrationEnabled,
        boolean passwordResetEnabled,
        boolean emailCodeLoginEnabled,
        boolean oidcEnabled,
        String oidcProviderLabel,
        String oidcAuthorizationPath
) {
}
