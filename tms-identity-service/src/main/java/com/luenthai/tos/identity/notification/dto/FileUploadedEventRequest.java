package com.luenthai.tos.identity.notification.dto;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.time.Instant;

/** 共享云盘上传完成后提交的版本化事实事件。 */
public record FileUploadedEventRequest(
        @NotNull @Min(1) @Max(1) Integer schemaVersion,
        @NotBlank @Size(max = 64) String eventId,
        @NotBlank @Size(max = 64) String eventType,
        @NotBlank @Size(max = 64) String providerId,
        @NotBlank @Size(max = 191) String externalActorId,
        @NotBlank @Size(max = 191) String externalFileId,
        @NotBlank @Size(max = 36) String groupId,
        @NotBlank @Size(max = 255) String fileName,
        @PositiveOrZero long sizeBytes,
        @NotNull Instant occurredAt,
        @Size(max = 64) String traceId
) {
}
