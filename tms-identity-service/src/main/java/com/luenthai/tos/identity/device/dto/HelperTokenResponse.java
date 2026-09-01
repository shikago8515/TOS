package com.luenthai.tos.identity.device.dto;

import java.time.Instant;
import java.util.List;

/** 仅在签发响应中出现一次的短期 opaque Helper Token。 */
public record HelperTokenResponse(
        String accessToken,
        String tokenType,
        Instant expiresAt,
        String bindingId,
        String deviceId,
        String userId,
        List<String> scopes
) {
}
