package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/** 已登录 Web 自动批准 helper 的短用户码，并防止登录态切换导致主体漂移。 */
public record DevicePairingAuthorizationRequest(
        @NotBlank @Size(max = 16) String userCode,
        @Pattern(regexp = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-"
                + "[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$") String expectedUserId
) {
    public DevicePairingAuthorizationRequest(String userCode) {
        this(userCode, null);
    }
}
