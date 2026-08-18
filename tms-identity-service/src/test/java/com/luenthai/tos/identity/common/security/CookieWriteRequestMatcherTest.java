package com.luenthai.tos.identity.common.security;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

/**
 * Cookie 写请求 CSRF 与 Bearer 通道边界测试。
 */
class CookieWriteRequestMatcherTest {

    private final CookieWriteRequestMatcher matcher = new CookieWriteRequestMatcher();

    @Test
    void onlySuccessfullyAuthenticatedElectronBearerBypassesCsrf() {
        MockHttpServletRequest cookieWrite = new MockHttpServletRequest("POST", "/api/v1/auth/logout");
        assertTrue(matcher.matches(cookieWrite));

        MockHttpServletRequest forgedBearer = new MockHttpServletRequest("POST", "/api/v1/auth/logout");
        forgedBearer.addHeader("Authorization", "Bearer opaque-token");
        assertTrue(matcher.matches(forgedBearer));

        MockHttpServletRequest authenticatedElectron = new MockHttpServletRequest("POST", "/api/v1/auth/logout");
        authenticatedElectron.setAttribute(SecurityConstants.AUTHENTICATED_ELECTRON_BEARER, Boolean.TRUE);
        assertFalse(matcher.matches(authenticatedElectron));

        assertFalse(matcher.matches(new MockHttpServletRequest("GET", "/api/v1/auth/me")));
    }
}
