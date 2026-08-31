package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 完成一次性设备签名挑战。 */
public record DeviceChallengeCompleteRequest(
        @NotBlank @Size(max = 64) String challengeId,
        @NotBlank @Size(max = 128) String nonce,
        @NotBlank @Size(max = 256) String signature
) {
}
