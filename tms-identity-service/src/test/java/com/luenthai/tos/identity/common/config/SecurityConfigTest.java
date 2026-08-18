package com.luenthai.tos.identity.common.config;

import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.web.authentication.session.NullAuthenticatedSessionStrategy;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;

class SecurityConfigTest {

    @Test
    void usesNoOpContainerSessionStrategyForDatabaseBackedOpaqueSessions() {
        assertInstanceOf(
                NullAuthenticatedSessionStrategy.class,
                new SecurityConfig().opaqueSessionAuthenticationStrategy()
        );
    }

    @Test
    void allowsDeleteForConfiguredBrowserOrigins() {
        IdentityProperties properties = new IdentityProperties(
                null,
                null,
                new IdentityProperties.Cors(List.of("http://127.0.0.1:5174")),
                null,
                null,
                null,
                null,
                null,
                null
        );
        CorsConfigurationSource source = new SecurityConfig().corsConfigurationSource(properties);
        MockHttpServletRequest request = new MockHttpServletRequest("DELETE", "/api/v1/admin/tenants/tenant-1");

        CorsConfiguration configuration = source.getCorsConfiguration(request);

        assertNotNull(configuration);
        assertNotNull(configuration.getAllowedMethods());
        assertTrue(configuration.getAllowedMethods().contains("DELETE"));
    }
}
