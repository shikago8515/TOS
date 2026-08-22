package com.luenthai.tos.identity.common.security;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Set;
import org.springframework.security.web.util.matcher.RequestMatcher;

/**
 * 仅对依赖 Cookie 身份的状态变更请求要求 CSRF；Bearer 客户端不依赖浏览器自动带凭据。
 */
public class CookieWriteRequestMatcher implements RequestMatcher {

    private static final Set<String> SAFE_METHODS = Set.of("GET", "HEAD", "OPTIONS", "TRACE");

    /**
     * 判断请求是否需要 CSRF 校验。
     */
    @Override
    public boolean matches(HttpServletRequest request) {
        if (SAFE_METHODS.contains(request.getMethod())) {
            return false;
        }
        return !Boolean.TRUE.equals(request.getAttribute(SecurityConstants.AUTHENTICATED_ELECTRON_BEARER));
    }
}
