package com.luenthai.tos.identity.auth.dto;

/**
 * 防枚举的验证码发送统一响应。
 *
 * @param accepted 请求已被安全接收
 * @param retryAfterSeconds 建议再次请求前等待秒数
 */
public record CodeAcceptedResponse(boolean accepted, long retryAfterSeconds) {
}
