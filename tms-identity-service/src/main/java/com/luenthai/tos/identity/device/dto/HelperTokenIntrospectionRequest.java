package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 受信 TMS 后端提交的 Helper Token introspection 请求。 */
public record HelperTokenIntrospectionRequest(@NotBlank @Size(max = 256) String token) {
}
