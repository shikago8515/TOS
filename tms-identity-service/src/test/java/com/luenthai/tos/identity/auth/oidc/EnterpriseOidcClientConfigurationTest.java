package com.luenthai.tos.identity.auth.oidc;

import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.registration.InMemoryClientRegistrationRepository;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizationRequestResolver;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.endpoint.OAuth2AuthorizationRequest;
import org.springframework.security.oauth2.core.endpoint.PkceParameterNames;

/** 企业 OIDC 授权请求始终携带 PKCE 挑战。 */
class EnterpriseOidcClientConfigurationTest {

    @Test
    void authorizationRequestContainsPkceChallengeAndKeepsVerifierServerSide() {
        ClientRegistration registration = ClientRegistration.withRegistrationId("tos-enterprise")
                .clientId("client-id")
                .clientSecret("client-secret-value")
                .clientName("Enterprise ID")
                .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
                .redirectUri("{baseUrl}/login/oauth2/code/{registrationId}")
                .scope("openid", "profile", "email")
                .authorizationUri("https://identity.example.test/oauth2/authorize")
                .tokenUri("https://identity.example.test/oauth2/token")
                .jwkSetUri("https://identity.example.test/.well-known/jwks.json")
                .issuerUri("https://identity.example.test")
                .userInfoUri("https://identity.example.test/oauth2/userinfo")
                .userNameAttributeName("sub")
                .build();
        OAuth2AuthorizationRequestResolver resolver = new EnterpriseOidcClientConfiguration()
                .enterpriseOidcAuthorizationRequestResolver(
                        new InMemoryClientRegistrationRepository(registration)
                );
        MockHttpServletRequest request = new MockHttpServletRequest(
                "GET", "/oauth2/authorization/tos-enterprise"
        );
        request.setScheme("https");
        request.setServerName("tos.example.test");
        request.setServerPort(443);
        request.setServletPath("/oauth2/authorization/tos-enterprise");

        OAuth2AuthorizationRequest authorization = resolver.resolve(request);

        assertNotNull(authorization);
        assertTrue(authorization.getAdditionalParameters().containsKey(PkceParameterNames.CODE_CHALLENGE));
        assertTrue(authorization.getAttributes().containsKey(PkceParameterNames.CODE_VERIFIER));
    }
}
