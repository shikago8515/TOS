package com.luenthai.tos.identity.common.security;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.auth.model.SessionRecord;
import com.luenthai.tos.identity.auth.service.SessionService;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.user.service.UserQueryService;
import jakarta.servlet.http.Cookie;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;

/** 只有服务端签发的 OIDC_BROWSER 会话可绕过本地密码首改提示。 */
class SessionAuthenticationFilterOidcTest {

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void oidcBrowserSessionDoesNotForceAChangeOfTheUnusedLocalPassword() throws Exception {
        IdentityPrincipal principal = authenticate("OIDC_BROWSER");
        assertFalse(principal.mustChangePassword());
    }

    @Test
    void regularBrowserSessionStillRequiresTheFirstPasswordChange() throws Exception {
        IdentityPrincipal principal = authenticate("BROWSER");
        assertTrue(principal.mustChangePassword());
    }

    private IdentityPrincipal authenticate(String clientType) throws Exception {
        SessionService sessionService = mock(SessionService.class);
        UserQueryService userQueryService = mock(UserQueryService.class);
        SessionRecord session = new SessionRecord();
        session.setSessionId("session-1");
        session.setUserId("user-1");
        session.setClientType(clientType);
        when(sessionService.findActive("raw-token")).thenReturn(session);
        when(userQueryService.loadPrincipal("user-1")).thenReturn(new IdentityPrincipal(
                "user-1", "tos.user", "tenant-1", "HEADQUARTERS",
                List.of("TOS_BUSINESS"), List.of("tos.portal.use"), true
        ));
        IdentityProperties properties = new IdentityProperties(
                new IdentityProperties.Session(
                        "TOS_SESSION_DEV", false, "Lax", "/", Duration.ofHours(8),
                        Duration.ofDays(7), Duration.ofDays(30)
                ),
                null, null, null, null, null, null, null, null
        );
        SessionAuthenticationFilter filter = new SessionAuthenticationFilter(
                sessionService, userQueryService, properties
        );
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/auth/me");
        request.setCookies(new Cookie("TOS_SESSION_DEV", "raw-token"));
        filter.doFilter(request, new MockHttpServletResponse(), new MockFilterChain());

        Object authenticated = SecurityContextHolder.getContext().getAuthentication().getPrincipal();
        return assertInstanceOf(IdentityPrincipal.class, authenticated);
    }
}
