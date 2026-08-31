package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** helper 使用设备码和每次新 nonce 的签名轮询授权结果。 */
public record DevicePairingTokenRequest(
        @NotBlank @Size(max = 128) String deviceCode,
        @NotBlank @Size(max = 128) String nonce,
        @NotBlank @Size(max = 256) String signature
) {
}
