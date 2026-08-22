package com.luenthai.tos.identity.notification.dto;

import java.util.List;

/** 当前业务人员的工厂上传通知订阅设置。 */
public record FactoryNotificationPreferencesResponse(
        List<FactoryNotificationOptionResponse> factories,
        boolean emailEnabled
) {
}
