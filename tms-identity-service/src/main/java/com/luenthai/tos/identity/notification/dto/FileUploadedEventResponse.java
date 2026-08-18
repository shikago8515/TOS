package com.luenthai.tos.identity.notification.dto;

/** 外部文件事件的幂等处理结果。 */
public record FileUploadedEventResponse(String eventId, boolean duplicate, int recipientCount) {
}
