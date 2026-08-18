package com.luenthai.tos.identity.notification.dto;

/** 个人通知设置中的可订阅工厂。 */
public record FactoryNotificationOptionResponse(
        String id,
        String code,
        String name,
        boolean selected
) {
}
