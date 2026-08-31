package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 本机仍持有原设备私钥时，用稳定安装身份申请恢复挑战。 */
public record HelperBindingRecoveryChallengeRequest(
        @NotBlank @Size(max = 512) String publicKeySpki,
        @NotBlank @Size(max = 128) String installationId,
        @Size(max = 32) String appVersion
) {
}
