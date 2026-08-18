package com.luenthai.tos.identity.audit.model;

/**
 * 从 HTTP 边缘提取并清洗后的审计上下文，不携带密码、令牌或 Cookie。
 *
 * @param sourceIp 来源地址
 * @param userAgent 浏览器或客户端标识
 * @param traceId 请求追踪号
 */
public record AuditContext(String sourceIp, String userAgent, String traceId) {
}
