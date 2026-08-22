package com.luenthai.tos.identity.auth.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.luenthai.tos.identity.auth.dto.AuthCapabilitiesResponse;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcProperties;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import java.util.List;
import org.junit.jupiter.api.Test;

/** 登录能力接口只暴露前端所需的同源 OIDC 入口。 */
class AuthCapabilityServiceTest {

    @Test
    void enabledOidcPublishesOnlyTheLocalAuthorizationPathAndLabel() {
        AuthCapabilitiesResponse response = service(true).capabilities();

        assertTrue(response.oidcEnabled());
        assertEquals("Microsoft Entra ID", response.oidcProviderLabel());
        assertEquals("/oauth2/authorization/tos-enterprise", response.oidcAuthorizationPath());
    }

    @Test
    void disabledOidcDoesNotExposeADeadLoginEntry() {
        AuthCapabilitiesResponse response = service(false).capabilities();

        assertFalse(response.oidcEnabled());
        assertEquals("", response.oidcProviderLabel());
        assertEquals("", response.oidcAuthorizationPath());
    }

    private AuthCapabilityService service(boolean enabled) {
        IdentityProperties identity = new IdentityProperties(
                null, null, null, null, null, null,
                new IdentityProperties.Registration(false), null, null
        );
        EnterpriseOidcProperties oidc = new EnterpriseOidcProperties(
                enabled, "tos-enterprise", "Microsoft Entra ID",
                "https://login.microsoftonline.com/tenant/v2.0", "client-id", "client-secret-value",
                List.of("openid", "profile", "email"), "preferred_username", List.of()
        );
        return new AuthCapabilityService(identity, oidc);
    }
}
