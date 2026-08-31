package com.luenthai.tos.identity.device.dto;

import java.time.Instant;
import java.util.List;

/** 设备签名验证通过后，一次返回可持久化绑定元数据和短期 Helper Token。 */
public record HelperBindingRecoveryResponse(
        String accessToken,
        String tokenType,
        Instant expiresAt,
        String bindingId,
        String deviceId,
        String userId,
        Instant boundAt,
        List<String> scopes
) {
}
