package com.luenthai.tos.identity.notification.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

/** 原子替换当前用户工厂订阅集合的请求。 */
public record FactoryNotificationPreferencesUpdateRequest(
        @NotNull @Size(max = 500) List<@NotNull @Size(max = 64) String> factoryTenantIds,
        boolean emailEnabled
) {
}
