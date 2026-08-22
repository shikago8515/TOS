package com.luenthai.tos.identity.auth.oidc;

/**
 * 已由 Spring Security 验签并校验 issuer、audience、nonce 和时效后的 OIDC 最小身份。
 *
 * @param issuer 身份提供方签发者
 * @param subject 该签发者下不可重分配的主体标识
 * @param email 仅用于首次绑定预先创建的 TOS 账号
 */
public record EnterpriseOidcIdentity(String issuer, String subject, String email) {
}
