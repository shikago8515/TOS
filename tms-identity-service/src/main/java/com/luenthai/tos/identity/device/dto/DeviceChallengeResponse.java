package com.luenthai.tos.identity.device.dto;

import java.time.Instant;

/** 客户端必须逐字签名 signingPayload，不自行拼接签名内容。 */
public record DeviceChallengeResponse(
        String challengeId,
        String nonce,
        String signingPayload,
        Instant expiresAt
) {
}
