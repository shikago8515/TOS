package com.luenthai.tos.identity.common.security;

import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.error.ProblemResponseWriter;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.web.csrf.MissingCsrfTokenException;

/**
 * 安全拒绝响应必须保留“权限不足”和“安全令牌失效”的语义边界。
 */
class IdentityAccessDeniedHandlerTest {

    @Test
    void csrfFailureUsesDedicatedErrorCode() throws Exception {
        ProblemResponseWriter writer = mock(ProblemResponseWriter.class);
        IdentityAccessDeniedHandler handler = new IdentityAccessDeniedHandler(writer);
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/v1/auth/change-password");
        MockHttpServletResponse response = new MockHttpServletResponse();

        handler.handle(request, response, new MissingCsrfTokenException("missing"));

        verify(writer).write(
                eq(request), eq(response), eq(403), eq(ErrorCode.CSRF_TOKEN_INVALID), anyString()
        );
    }

    @Test
    void authorizationFailureKeepsAccessDeniedErrorCode() throws Exception {
        ProblemResponseWriter writer = mock(ProblemResponseWriter.class);
        IdentityAccessDeniedHandler handler = new IdentityAccessDeniedHandler(writer);
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/api/v1/admin/users");
        MockHttpServletResponse response = new MockHttpServletResponse();

        handler.handle(request, response, new AccessDeniedException("denied"));

        verify(writer).write(
                eq(request), eq(response), eq(403), eq(ErrorCode.ACCESS_DENIED), anyString()
        );
    }
}
