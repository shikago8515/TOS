package com.luenthai.tos.identity.auth.oidc;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import java.util.List;
import org.junit.jupiter.api.Test;

/** OIDC 在关闭时不制造外部依赖，启用时对危险或残缺配置 fail closed。 */
class EnterpriseOidcConfigurationValidatorTest {

    @Test
    void disabledOidcDoesNotRequireClientCredentials() {
        assertDoesNotThrow(() -> validator(properties(false, "", "", ""), false)
                .afterPropertiesSet());
    }

    @Test
    void enabledOidcAcceptsACompleteHttpsIssuerConfiguration() {
        assertDoesNotThrow(() -> validator(properties(
                true,
                "https://login.microsoftonline.com/tenant/v2.0",
                "client-id",
                "client-secret-value"
        ), false).afterPropertiesSet());
    }

    @Test
    void enabledOidcRejectsNonHttpsIssuerOutsideLoopbackDevelopment() {
        assertThrows(IllegalStateException.class, () -> validator(properties(
                true,
                "http://identity.example.test/issuer",
                "client-id",
                "client-secret-value"
        ), false).afterPropertiesSet());
    }

    @Test
    void enabledOidcRejectsMissingOpenidScope() {
        EnterpriseOidcProperties invalid = new EnterpriseOidcProperties(
                true, "tos-enterprise", "Enterprise ID",
                "https://identity.example.test/issuer", "client-id", "client-secret-value",
                List.of("profile", "email"), "email", List.of()
        );
        assertThrows(IllegalStateException.class, () -> validator(invalid, false).afterPropertiesSet());
    }

    private EnterpriseOidcConfigurationValidator validator(
            EnterpriseOidcProperties properties,
            boolean allowInsecureLoopback
    ) {
        IdentityProperties identity = new IdentityProperties(
                null, null, null, null, null,
                new IdentityProperties.Navigation(
                        "https://tos.example.test/", "https://cloud.example.test/", allowInsecureLoopback, false, false
                ),
                null, null, null
        );
        return new EnterpriseOidcConfigurationValidator(properties, identity);
    }

    private EnterpriseOidcProperties properties(
            boolean enabled,
            String issuer,
            String clientId,
            String clientSecret
    ) {
        return new EnterpriseOidcProperties(
                enabled, "tos-enterprise", "Microsoft Entra ID", issuer, clientId, clientSecret,
                List.of("openid", "profile", "email"), "preferred_username", List.of()
        );
    }
}
