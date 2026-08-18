package com.luenthai.tos.identity.common.security;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.error.ProblemResponseWriter;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

/**
 * 首登强制改密过滤器路径边界测试。
 */
class MustChangePasswordFilterTest {

    @AfterEach
    void clearSecurityContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void mustChangePrincipalCanReachChangePasswordBehindForwardedPrefix() throws Exception {
        ProblemResponseWriter problemWriter = mock(ProblemResponseWriter.class);
        MustChangePasswordFilter filter = new MustChangePasswordFilter(problemWriter);
        jakarta.servlet.FilterChain chain = mock(jakarta.servlet.FilterChain.class);
        authenticateMustChangePrincipal();

        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/v1/auth/change-password");
        request.setContextPath("/tos/identity-api");
        request.setServletPath("/api/v1/auth/change-password");
        request.setRequestURI("/tos/identity-api/api/v1/auth/change-password");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, chain);

        verify(chain).doFilter(request, response);
        verify(problemWriter, never()).write(any(), any(), any(Integer.class), any(), any());
    }

    @Test
    void mustChangePrincipalCanRequestPasswordChangeCode() throws Exception {
        ProblemResponseWriter problemWriter = mock(ProblemResponseWriter.class);
        MustChangePasswordFilter filter = new MustChangePasswordFilter(problemWriter);
        jakarta.servlet.FilterChain chain = mock(jakarta.servlet.FilterChain.class);
        authenticateMustChangePrincipal();

        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/v1/auth/change-password/code");
        request.setServletPath("/api/v1/auth/change-password/code");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, chain);

        verify(chain).doFilter(request, response);
        verify(problemWriter, never()).write(any(), any(), any(Integer.class), any(), any());
    }

    @Test
    void mustChangePrincipalIsBlockedFromOtherProtectedPaths() throws Exception {
        ProblemResponseWriter problemWriter = mock(ProblemResponseWriter.class);
        MustChangePasswordFilter filter = new MustChangePasswordFilter(problemWriter);
        jakarta.servlet.FilterChain chain = mock(jakarta.servlet.FilterChain.class);
        authenticateMustChangePrincipal();

        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/profile");
        request.setServletPath("/api/v1/profile");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, chain);

        verify(chain, never()).doFilter(any(), any());
        verify(problemWriter).write(
                eq(request), eq(response), eq(403), eq(ErrorCode.PASSWORD_CHANGE_REQUIRED), any()
        );
    }

    private void authenticateMustChangePrincipal() {
        IdentityPrincipal principal = new IdentityPrincipal(
                "test-user", "test-user", "test-tenant", "HEADQUARTERS",
                List.of("PLATFORM_ADMIN"), List.of("iam.user.manage"), true
        );
        SecurityContextHolder.getContext().setAuthentication(
                UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of())
        );
    }
}
