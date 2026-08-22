package com.luenthai.tos.identity.common.web;

import com.luenthai.tos.identity.audit.model.AuditContext;
import jakarta.servlet.http.HttpServletRequest;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * 从受信任的 HTTP 请求边缘构造最小审计上下文。
 */
@Component
public class AuditContextFactory {

    /**
     * 读取来源地址、User-Agent 和追踪号；不会读取 Cookie、Authorization 或请求正文。
     */
    public AuditContext from(HttpServletRequest request) {
        String traceId = clean(RequestTraceFilter.current(request), 64);
        return new AuditContext(
                clean(request.getRemoteAddr(), 64),
                clean(request.getHeader("User-Agent"), 255),
                traceId
        );
    }

    private String clean(String value, int maximumLength) {
        String normalized = value == null ? "" : value.replaceAll("[\\r\\n\\t\\p{Cntrl}]", " ").trim();
        return normalized.length() <= maximumLength ? normalized : normalized.substring(0, maximumLength);
    }
}
