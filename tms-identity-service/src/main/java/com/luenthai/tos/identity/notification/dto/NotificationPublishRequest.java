package com.luenthai.tos.identity.notification.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.Instant;

/**
 * 受信任业务服务投递个人通知的稳定契约。
 * 租户归属不会从请求读取，而是由接收人账号在服务端推导。
 */
public record NotificationPublishRequest(
        @NotBlank @Size(max = 36) String recipientUserId,
        @NotBlank @Size(max = 191) String eventKey,
        @NotBlank @Size(max = 64) String sourceType,
        @Size(max = 128) String sourceId,
        @NotBlank @Size(max = 32) String category,
        @NotBlank @Size(max = 16) String severity,
        @NotBlank @Size(max = 160) String title,
        @NotBlank @Size(max = 1000) String message,
        @Size(max = 512) String actionPath,
        Instant occurredAt
) {
}
