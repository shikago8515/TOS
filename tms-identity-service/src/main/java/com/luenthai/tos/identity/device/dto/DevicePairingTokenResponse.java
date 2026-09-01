package com.luenthai.tos.identity.device.dto;

import java.time.Instant;
import java.util.List;

/** 配对轮询状态；只有 AUTHORIZED 响应包含一次性明文 Helper Token。 */
public record DevicePairingTokenResponse(
        String status,
        int pollIntervalSeconds,
        Instant expiresAt,
        String accessToken,
        String tokenType,
        String bindingId,
        String deviceId,
        String userId,
        List<String> scopes
) {
}
