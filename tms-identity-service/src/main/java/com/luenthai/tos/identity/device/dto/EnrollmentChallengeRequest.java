package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 登录主体为本机公钥申请一次性绑定挑战。 */
public record EnrollmentChallengeRequest(
        @NotBlank @Size(max = 512) String publicKeySpki,
        @NotBlank @Size(max = 96) String deviceLabel,
        @NotBlank @Size(max = 32) String platform,
        @Size(max = 32) String appVersion,
        @Size(max = 128) String installationId
) {
}
