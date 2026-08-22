package com.luenthai.tos.identity.auth.model;

import java.time.Instant;

/**
 * 只在创建响应链路中存在的原始会话令牌。
 *
 * @param token 256-bit URL-safe 原始令牌
 * @param expiresAt UTC 过期时间
 */
public record IssuedSession(String token, Instant expiresAt) {
}
