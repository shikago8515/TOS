package com.luenthai.tos.identity.common.config;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * TOS 与 Cloudreve 浏览器边界及显式同源 SSO 模式的启动期配置测试。
 */
class NavigationSecurityConfigurationValidatorTest {

    @Test
    void secureModeRequiresAbsoluteHttpsAndDifferentHostname() {
        assertThrows(IllegalStateException.class, () -> validate(
                true, false, "https://tos.example.test/", "https://tos.example.test/cloud/"
        ));
        assertThrows(IllegalStateException.class, () -> validate(
                true, false, "https://tos.example.test/", "https://TOS.EXAMPLE.TEST../tos/cloudreve/"
        ));
        assertThrows(IllegalStateException.class, () -> validate(
                true, false, "https://tos.example.test/", "http://cloud.example.test/"
        ));
        assertDoesNotThrow(() -> validate(
                true, false, "https://tos.example.test/", "https://cloud.example.test/tos/cloudreve/"
        ));
    }

    @Test
    void secureSameOriginCloudDriveRequiresExplicitIntegratedProxyMode() {
        assertThrows(IllegalStateException.class, () -> validate(
                true, false, "https://tos.example.test/tos/", "https://tos.example.test/tos/cloudreve/"
        ));
        assertDoesNotThrow(() -> validateIntegrated(
                true, false,
                "https://218.240.184.58/tos/", "https://218.240.184.58/tos/cloudreve/",
                true, false
        ));
        assertThrows(IllegalStateException.class, () -> validateIntegrated(
                true, false,
                "https://218.240.184.58/tos/", "https://218.240.184.58/files/",
                true, false
        ));
    }

    @Test
    void trustedHttpTransitionRequiresBothExplicitFlagsAndSameOrigin() {
        assertDoesNotThrow(() -> validateIntegrated(
                false, false,
                "http://218.240.184.58/tos/", "http://218.240.184.58/tos/cloudreve/",
                true, true
        ));
        assertThrows(IllegalStateException.class, () -> validateIntegrated(
                false, false,
                "http://218.240.184.58/tos/", "http://218.240.184.58/tos/cloudreve/",
                true, false
        ));
        assertThrows(IllegalStateException.class, () -> validateIntegrated(
                false, false,
                "http://218.240.184.58/tos/", "http://172.16.8.13/tos/cloudreve/",
                true, true
        ));
    }

    @Test
    void loopbackHttpRequiresExplicitDevelopmentOverrideAndDifferentHostname() {
        assertThrows(IllegalStateException.class, () -> validate(
                false, false, "http://127.0.0.1:5174/", "http://localhost:5212/"
        ));
        assertThrows(IllegalStateException.class, () -> validate(
                false, true, "http://localhost:5174/", "http://localhost:5212/"
        ));
        assertDoesNotThrow(() -> validate(
                false, true, "http://127.0.0.1:5174/", "http://localhost:5212/"
        ));
    }

    @Test
    void nonLoopbackDeploymentCannotDisableSecureCookie() {
        assertThrows(IllegalStateException.class, () -> validate(
                false, false, "https://tos.example.test/", "https://cloud.example.test/tos/cloudreve/"
        ));
    }

    @Test
    void cloudDriveOriginCannotAppearInCorsAllowlist() {
        assertThrows(IllegalStateException.class, () -> new NavigationSecurityConfigurationValidator(
                properties(
                        true, false,
                        "https://tos.example.test/", "https://cloud.example.test:443/tos/cloudreve/",
                        List.of("https://CLOUD.EXAMPLE.TEST./")
                )
        ).afterPropertiesSet());
    }

    @Test
    void productionRequiresHostPrefixedSessionCookieAndRootPath() {
        assertThrows(IllegalStateException.class, () -> new NavigationSecurityConfigurationValidator(
                propertiesWithSession("TOS_SESSION", true, "/")
        ).afterPropertiesSet());
        assertThrows(IllegalStateException.class, () -> new NavigationSecurityConfigurationValidator(
                propertiesWithSession("__Host-TOS_SESSION", true, "/tos")
        ).afterPropertiesSet());
    }

    private void validate(boolean secureCookie, boolean allowLoopback, String portal, String cloud) {
        NavigationSecurityConfigurationValidator validator = new NavigationSecurityConfigurationValidator(
                properties(secureCookie, allowLoopback, portal, cloud)
        );
        validator.afterPropertiesSet();
    }

    private void validateIntegrated(
            boolean secureCookie,
            boolean allowLoopback,
            String portal,
            String cloud,
            boolean allowSameOrigin,
            boolean allowTrustedHttp
    ) {
        IdentityProperties source = properties(secureCookie, allowLoopback, portal, cloud);
        IdentityProperties configured = new IdentityProperties(
                source.session(), source.login(), source.cors(), source.bootstrap(), source.gateway(),
                new IdentityProperties.Navigation(
                        portal, cloud, allowLoopback, allowSameOrigin, allowTrustedHttp
                ),
                source.registration(), source.verification(), source.mail()
        );
        new NavigationSecurityConfigurationValidator(configured).afterPropertiesSet();
    }

    private IdentityProperties properties(boolean secureCookie, boolean allowLoopback, String portal, String cloud) {
        return properties(
                secureCookie, allowLoopback, portal, cloud, List.of("https://tos.example.test")
        );
    }

    private IdentityProperties properties(
            boolean secureCookie,
            boolean allowLoopback,
            String portal,
            String cloud,
            List<String> allowedOrigins
    ) {
        return new IdentityProperties(
                new IdentityProperties.Session(
                        secureCookie ? "__Host-TOS_SESSION" : "TOS_SESSION_DEV",
                        secureCookie, "Lax", "/",
                        Duration.ofHours(8), Duration.ofDays(7), Duration.ofDays(30)),
                new IdentityProperties.Login(5, Duration.ofMinutes(15), Duration.ofMinutes(5), 100, 20),
                new IdentityProperties.Cors(allowedOrigins),
                new IdentityProperties.Bootstrap("", "", "", ""),
                new IdentityProperties.Gateway(""),
                new IdentityProperties.Navigation(portal, cloud, allowLoopback, false, false),
                new IdentityProperties.Registration(false),
                new IdentityProperties.Verification(
                        "s".repeat(32), 6, Duration.ofMinutes(10), Duration.ofMinutes(1), 5,
                        Duration.ofMinutes(10), 10, Duration.ofMinutes(1), 100
                ),
                new IdentityProperties.Mail("noreply@example.test", "[TOS]")
        );
    }

    private IdentityProperties propertiesWithSession(String cookieName, boolean secureCookie, String path) {
        IdentityProperties source = properties(
                secureCookie, false,
                "https://tos.example.test/", "https://cloud.example.test/tos/cloudreve/"
        );
        return new IdentityProperties(
                new IdentityProperties.Session(
                        cookieName, secureCookie, source.session().sameSite(), path,
                        source.session().ttl(), source.session().rememberTtl(), source.session().maximumRememberTtl()
                ),
                source.login(), source.cors(), source.bootstrap(), source.gateway(), source.navigation(),
                source.registration(), source.verification(), source.mail()
        );
    }
}
