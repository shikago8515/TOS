package com.luenthai.tos.identity.device.dto;

import java.time.Instant;

/** OAuth device-code 风格的配对凭据；deviceCode 只能保存在 helper 本机。 */
public record DevicePairingStartResponse(
        String pairingId,
        String deviceCode,
        String userCode,
        String verificationUri,
        Instant expiresAt,
        int pollIntervalSeconds
) {
}
