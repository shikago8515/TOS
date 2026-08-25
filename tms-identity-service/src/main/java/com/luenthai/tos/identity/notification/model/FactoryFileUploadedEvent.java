package com.luenthai.tos.identity.notification.model;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;

/**
 * 已完成且可通知的共享群组文件事实；上传者、群组和文件标识均由服务端可信链路解析。
 */
public record FactoryFileUploadedEvent(
        int schemaVersion,
        String eventId,
        String eventType,
        String providerCode,
        String externalActorId,
        String externalFileId,
        String groupId,
        String groupName,
        String fileName,
        long sizeBytes,
        Instant occurredAt,
        String traceId
) {

    private static final String EVENT_TYPE = "file.uploaded.v1";
    private static final String PROVIDER_CODE = "CLOUDREVE";

    /**
     * 由群组与 Cloudreve 文件标识生成稳定事件键，使接口重试和重复登记只能通知一次。
     */
    public static FactoryFileUploadedEvent registeredFile(
            String externalActorId,
            String externalFileId,
            String groupId,
            String groupName,
            String fileName,
            long sizeBytes,
            Instant occurredAt,
            String traceId
    ) {
        String idempotencyKey = "tos-cloud-drive-file\0" + groupId + "\0" + externalFileId;
        String eventId = UUID.nameUUIDFromBytes(idempotencyKey.getBytes(StandardCharsets.UTF_8)).toString();
        return new FactoryFileUploadedEvent(
                1, eventId, EVENT_TYPE, PROVIDER_CODE, externalActorId, externalFileId,
                groupId, groupName, fileName, sizeBytes, occurredAt, traceId
        );
    }
}
