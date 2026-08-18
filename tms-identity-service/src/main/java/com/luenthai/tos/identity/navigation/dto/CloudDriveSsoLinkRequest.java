package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** SSO bridge 登录成功后回写的稳定身份映射。 */
public record CloudDriveSsoLinkRequest(
        @NotBlank @Size(max = 64) String subject,
        @NotBlank @Size(max = 191) String externalSubject
) {
}
