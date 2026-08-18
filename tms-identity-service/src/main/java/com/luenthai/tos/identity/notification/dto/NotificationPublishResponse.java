package com.luenthai.tos.identity.notification.dto;

/**
 * 幂等投递结果；重复事件返回原通知标识且 created=false。
 */
public record NotificationPublishResponse(String id, boolean created) {
}
