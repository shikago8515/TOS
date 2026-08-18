package com.luenthai.tos.identity.common.web;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.UUID;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 为每个请求建立可安全回传和审计的追踪号。
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RequestTraceFilter extends OncePerRequestFilter {

    public static final String ATTRIBUTE = RequestTraceFilter.class.getName() + ".traceId";
    public static final String HEADER = "X-Request-Id";

    /**
     * 接受长度受限的上游追踪号，否则生成 UUID；同时写入响应头。
     */
    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        String traceId = normalize(request.getHeader(HEADER));
        request.setAttribute(ATTRIBUTE, traceId);
        response.setHeader(HEADER, traceId);
        filterChain.doFilter(request, response);
    }

    /**
     * 从请求属性读取追踪号；独立控制器测试未经过过滤器时生成安全回退值。
     */
    public static String current(HttpServletRequest request) {
        Object value = request.getAttribute(ATTRIBUTE);
        return value instanceof String traceId && !traceId.isBlank() ? traceId : UUID.randomUUID().toString();
    }

    private String normalize(String value) {
        if (value == null || value.isBlank()) {
            return UUID.randomUUID().toString();
        }
        String cleaned = value.replaceAll("[^A-Za-z0-9._:-]", "");
        if (cleaned.isBlank()) {
            return UUID.randomUUID().toString();
        }
        return cleaned.length() <= 64 ? cleaned : cleaned.substring(0, 64);
    }
}
