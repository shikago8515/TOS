package com.luenthai.tos.identity.device.dto;

import java.time.Instant;

/** 用户与可信设备绑定的公开视图，不包含公钥正文和任何令牌摘要。 */
public record DeviceBindingResponse(
        String bindingId,
        String tenantId,
        String userId,
        String username,
        String deviceId,
        String deviceLabel,
        String platform,
        String appVersion,
        String status,
        Instant boundAt,
        Instant lastSeenAt,
        Instant revokedAt
) {
}
