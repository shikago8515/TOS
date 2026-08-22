package com.luenthai.tos.identity.auth.oidc;

import java.util.List;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.registration.ClientRegistrations;
import org.springframework.security.oauth2.client.registration.InMemoryClientRegistrationRepository;
import org.springframework.security.oauth2.client.web.DefaultOAuth2AuthorizationRequestResolver;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizationRequestResolver;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizationRequestCustomizers;

/** 根据标准 Issuer Metadata 创建单一企业 OIDC 客户端。 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(prefix = "identity.oidc", name = "enabled", havingValue = "true")
public class EnterpriseOidcClientConfiguration {

    /**
     * 从 Issuer Discovery 文档加载授权、令牌和 JWKS 端点；启动失败时不降级到不受验证的登录。
     */
    @Bean
    public ClientRegistrationRepository enterpriseOidcClientRegistrationRepository(
            EnterpriseOidcProperties properties,
            EnterpriseOidcConfigurationValidator validator
    ) {
        validator.afterPropertiesSet();
        List<String> scopes = properties.scopes().stream()
                .map(String::trim)
                .filter(scope -> !scope.isBlank())
                .distinct()
                .toList();
        ClientRegistration registration = ClientRegistrations.fromIssuerLocation(properties.issuerUri().trim())
                .registrationId(properties.registrationId().trim())
                .clientId(properties.clientId().trim())
                .clientSecret(properties.clientSecret())
                .clientName(properties.providerLabel().trim())
                .scope(scopes)
                .redirectUri("{baseUrl}/login/oauth2/code/{registrationId}")
                .build();
        return new InMemoryClientRegistrationRepository(registration);
    }

    /** 即使使用机密客户端也显式启用 PKCE，避免授权码被截获后可单独兑换令牌。 */
    @Bean
    public OAuth2AuthorizationRequestResolver enterpriseOidcAuthorizationRequestResolver(
            ClientRegistrationRepository registrations
    ) {
        DefaultOAuth2AuthorizationRequestResolver resolver =
                new DefaultOAuth2AuthorizationRequestResolver(registrations, "/oauth2/authorization");
        resolver.setAuthorizationRequestCustomizer(OAuth2AuthorizationRequestCustomizers.withPkce());
        return resolver;
    }
}
