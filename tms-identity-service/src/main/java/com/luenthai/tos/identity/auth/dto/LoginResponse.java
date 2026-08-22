package com.luenthai.tos.identity.auth.dto;

import com.luenthai.tos.identity.user.dto.UserResponse;
import java.time.Instant;

/**
 * 登录或改密后的新会话响应；浏览器可只使用 Cookie，Electron 可在内存中使用 Bearer。
 *
 * @param accessToken 仅本次响应返回的原始会话令牌
 * @param tokenType 固定为 Bearer
 * @param expiresAt 会话 UTC 过期时间
 * @param user 当前用户
 */
public record LoginResponse(
        String accessToken,
        String tokenType,
        Instant expiresAt,
        UserResponse user
) {
}
