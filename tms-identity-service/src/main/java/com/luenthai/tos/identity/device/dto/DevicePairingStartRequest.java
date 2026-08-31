package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** helper 匿名发起 Web 配对；proof 先证明请求方持有提交公钥的私钥。 */
public record DevicePairingStartRequest(
        @NotBlank @Size(max = 512) String publicKeySpki,
        @NotBlank @Size(max = 128) String proofNonce,
        @NotBlank @Size(max = 256) String proofSignature,
        @NotBlank @Size(max = 96) String deviceLabel,
        @NotBlank @Size(max = 32) String platform,
        @Size(max = 32) String appVersion,
        @Size(max = 128) String installationId
) {
}
