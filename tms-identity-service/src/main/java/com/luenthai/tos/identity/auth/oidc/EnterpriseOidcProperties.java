package com.luenthai.tos.identity.auth.oidc;

import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 企业 OIDC 登录配置。客户端密钥只允许通过受控运行时配置注入。
 *
 * @param enabled 是否启用企业统一登录
 * @param registrationId Spring Security 内部客户端标识
 * @param providerLabel 登录页展示的身份提供方名称
 * @param issuerUri OIDC Issuer，必须与 ID Token 的 iss 完全一致
 * @param clientId 企业 IdP 分配的客户端 ID
 * @param clientSecret 企业 IdP 分配的客户端密钥
 * @param scopes 授权范围，必须包含 openid
 * @param emailClaim 首次绑定现有 TOS 账号时读取的邮箱声明
 * @param allowedEmailDomains 可选的首次绑定邮箱域白名单
 */
@ConfigurationProperties(prefix = "identity.oidc")
public record EnterpriseOidcProperties(
        boolean enabled,
        String registrationId,
        String providerLabel,
        String issuerUri,
        String clientId,
        String clientSecret,
        List<String> scopes,
        String emailClaim,
        List<String> allowedEmailDomains
) {
}
