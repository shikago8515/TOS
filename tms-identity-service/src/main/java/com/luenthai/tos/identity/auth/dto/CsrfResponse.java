package com.luenthai.tos.identity.auth.dto;

/**
 * 前端初始化 Spring Security CSRF 防护所需的稳定契约。
 *
 * @param headerName 请求头名称
 * @param parameterName 表单参数名称
 * @param token CSRF 令牌
 */
public record CsrfResponse(String headerName, String parameterName, String token) {
}
