package com.luenthai.tos.identity.common.security;

import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.error.ProblemResponseWriter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Set;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 首次登录强制改密过滤器，在改密完成前只允许身份自查、CSRF、注销和改密。
 */
@Component
public class MustChangePasswordFilter extends OncePerRequestFilter {

    private static final Set<String> ALLOWED_PATHS = Set.of(
            "/api/v1/auth/csrf", "/api/v1/auth/me", "/api/v1/auth/logout",
            "/api/v1/auth/change-password", "/api/v1/auth/change-password/code"
    );

    private final ProblemResponseWriter problemWriter;

    public MustChangePasswordFilter(ProblemResponseWriter problemWriter) {
        this.problemWriter = problemWriter;
    }

    /**
     * 阻断尚未完成首登改密的其他受保护操作。
     */
    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication != null && authentication.getPrincipal() instanceof IdentityPrincipal principal
                && principal.mustChangePassword() && !ALLOWED_PATHS.contains(applicationPath(request))) {
            problemWriter.write(request, response, 403, ErrorCode.PASSWORD_CHANGE_REQUIRED, "首次登录必须先修改密码");
            return;
        }
        filterChain.doFilter(request, response);
    }

    private String applicationPath(HttpServletRequest request) {
        String servletPath = request.getServletPath();
        if (servletPath != null && !servletPath.isBlank()) {
            return servletPath;
        }
        String requestUri = request.getRequestURI();
        String contextPath = request.getContextPath();
        if (contextPath != null && !contextPath.isBlank() && requestUri.startsWith(contextPath)) {
            return requestUri.substring(contextPath.length());
        }
        return requestUri;
    }
}
