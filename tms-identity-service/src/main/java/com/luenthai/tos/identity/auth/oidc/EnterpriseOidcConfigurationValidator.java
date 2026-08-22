package com.luenthai.tos.identity.auth.oidc;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.stereotype.Component;

/** 启动期校验企业 OIDC 配置，避免以半配置状态暴露统一登录入口。 */
@Component
public class EnterpriseOidcConfigurationValidator implements InitializingBean {

    private final EnterpriseOidcProperties properties;
    private final IdentityProperties identityProperties;

    public EnterpriseOidcConfigurationValidator(
            EnterpriseOidcProperties properties,
            IdentityProperties identityProperties
    ) {
        this.properties = properties;
        this.identityProperties = identityProperties;
    }

    /** OIDC 启用时强制校验 Issuer、客户端凭据、scope 和前端回跳地址。 */
    @Override
    public void afterPropertiesSet() {
        if (!properties.enabled()) {
            return;
        }
        String registrationId = clean(properties.registrationId());
        if (!registrationId.matches("[a-z0-9][a-z0-9-]{1,31}")) {
            throw invalid("registration-id 必须为 2 至 32 位小写字母、数字或连字符");
        }
        requireAbsoluteIssuer(properties.issuerUri());
        if (clean(properties.clientId()).isBlank()) {
            throw invalid("client-id 不能为空");
        }
        if (clean(properties.clientSecret()).length() < 16) {
            throw invalid("client-secret 长度不能少于 16 个字符");
        }
        if (clean(properties.providerLabel()).isBlank()) {
            throw invalid("provider-label 不能为空");
        }
        List<String> scopes = properties.scopes() == null ? List.of() : properties.scopes();
        if (scopes.stream().map(this::clean).noneMatch("openid"::equals)) {
            throw invalid("scopes 必须包含 openid");
        }
        if (clean(properties.emailClaim()).isBlank()) {
            throw invalid("email-claim 不能为空");
        }
    }

    private void requireAbsoluteIssuer(String value) {
        try {
            URI issuer = new URI(clean(value));
            String scheme = issuer.getScheme() == null ? "" : issuer.getScheme().toLowerCase(Locale.ROOT);
            boolean secure = "https".equals(scheme);
            boolean loopbackDevelopment = "http".equals(scheme)
                    && identityProperties.navigation().allowInsecureLoopback()
                    && isLoopback(issuer.getHost());
            if (!issuer.isAbsolute() || issuer.getHost() == null || issuer.getUserInfo() != null
                    || (!secure && !loopbackDevelopment)) {
                throw invalid("issuer-uri 必须使用 HTTPS；仅显式开发模式允许 loopback HTTP");
            }
        } catch (URISyntaxException exception) {
            throw invalid("issuer-uri 格式无效");
        }
    }

    private boolean isLoopback(String host) {
        String normalized = clean(host).toLowerCase(Locale.ROOT);
        return "localhost".equals(normalized) || "127.0.0.1".equals(normalized)
                || "::1".equals(normalized) || "[::1]".equals(normalized);
    }

    private String clean(String value) {
        return value == null ? "" : value.trim();
    }

    private IllegalStateException invalid(String detail) {
        return new IllegalStateException("企业 OIDC 配置无效：" + detail);
    }
}
