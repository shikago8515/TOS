package com.luenthai.tos.identity.device.dto;

import java.time.Instant;

/** Web 确认页可展示的非敏感配对信息。 */
public record DevicePairingAuthorizationResponse(
        String pairingId,
        String userCode,
        String deviceLabel,
        String platform,
        String appVersion,
        String status,
        Instant expiresAt
) {
}
