package com.luenthai.tos.identity.common.security;

import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.error.ProblemResponseWriter;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.web.access.AccessDeniedHandler;
import org.springframework.security.web.csrf.CsrfException;
import org.springframework.stereotype.Component;

/**
 * 区分权限不足和 CSRF 校验失败，避免把过期安全令牌误报为账号无权限。
 */
@Component
public class IdentityAccessDeniedHandler implements AccessDeniedHandler {

    private final ProblemResponseWriter problemWriter;

    public IdentityAccessDeniedHandler(ProblemResponseWriter problemWriter) {
        this.problemWriter = problemWriter;
    }

    /**
     * 安全过滤器只返回稳定错误码，不向客户端暴露令牌或内部异常信息。
     */
    @Override
    public void handle(
            HttpServletRequest request,
            HttpServletResponse response,
            AccessDeniedException accessDeniedException
    ) throws IOException, ServletException {
        if (accessDeniedException instanceof CsrfException) {
            problemWriter.write(
                    request,
                    response,
                    HttpServletResponse.SC_FORBIDDEN,
                    ErrorCode.CSRF_TOKEN_INVALID,
                    "安全校验已失效，请刷新页面后重试"
            );
            return;
        }
        problemWriter.write(
                request,
                response,
                HttpServletResponse.SC_FORBIDDEN,
                ErrorCode.ACCESS_DENIED,
                "当前账号无权执行此操作"
        );
    }
}
