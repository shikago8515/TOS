package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 已登录 Web 用户确认或拒绝 helper 显示的短用户码。 */
public record DevicePairingAuthorizationRequest(@NotBlank @Size(max = 16) String userCode) {
}
