package com.luenthai.tos.identity.notification.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.integration.service.ExternalIdentityLinkService;
import com.luenthai.tos.identity.navigation.service.CloudDriveGroupService;
import com.luenthai.tos.identity.notification.config.NotificationIngressSecretVerifier;
import com.luenthai.tos.identity.notification.dto.FileUploadedEventRequest;
import com.luenthai.tos.identity.notification.dto.FileUploadedEventResponse;
import com.luenthai.tos.identity.notification.model.FactoryFileUploadedEvent;
import com.luenthai.tos.identity.user.dto.UserResponse;
import java.text.Normalizer;
import java.util.Locale;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 校验外部 Cloudreve 文件事件，并交给事务命令服务写入 Inbox/Outbox。 */
@Service
public class FileUploadEventService {

    private static final String EVENT_TYPE = "file.uploaded.v1";
    private static final String PROVIDER = "CLOUDREVE";
    private final NotificationIngressSecretVerifier secretVerifier;
    private final ExternalIdentityLinkService identityLinkService;
    private final CloudDriveGroupService cloudDriveGroupService;
    private final FactoryFileNotificationCommandService notificationCommandService;

    public FileUploadEventService(
            NotificationIngressSecretVerifier secretVerifier,
            ExternalIdentityLinkService identityLinkService,
            CloudDriveGroupService cloudDriveGroupService,
            FactoryFileNotificationCommandService notificationCommandService
    ) {
        this.secretVerifier = secretVerifier;
        this.identityLinkService = identityLinkService;
        this.cloudDriveGroupService = cloudDriveGroupService;
        this.notificationCommandService = notificationCommandService;
    }

    /** 外部入口只负责密钥、事件契约和群组归属校验，可靠写入由命令服务统一完成。 */
    public FileUploadedEventResponse accept(
            String suppliedSecret,
            FileUploadedEventRequest request,
            AuditContext auditContext
    ) {
        secretVerifier.verify(suppliedSecret);
        NormalizedFileEvent normalized = normalize(request);
        UserResponse uploader = identityLinkService.resolve(
                normalized.providerCode(), normalized.externalActorId()
        );
        String groupName = cloudDriveGroupService.requireEnabledGroupNameForUser(
                normalized.groupId(), uploader.id()
        );
        FactoryFileUploadedEvent event = new FactoryFileUploadedEvent(
                normalized.schemaVersion(), normalized.eventId(), normalized.eventType(),
                normalized.providerCode(), normalized.externalActorId(), normalized.externalFileId(),
                normalized.groupId(), groupName, normalized.fileName(), normalized.sizeBytes(),
                normalized.occurredAt(), normalized.traceId()
        );
        return notificationCommandService.dispatch(event, uploader, auditContext);
    }

    private NormalizedFileEvent normalize(FileUploadedEventRequest request) {
        String eventId;
        try {
            eventId = UUID.fromString(request.eventId().trim()).toString();
        } catch (IllegalArgumentException exception) {
            throw validation("事件标识无效");
        }
        String eventType = normalized(request.eventType(), 64, "事件类型");
        String provider = normalized(request.providerId(), 64, "提供方").toUpperCase(Locale.ROOT);
        if (!EVENT_TYPE.equals(eventType) || !PROVIDER.equals(provider) || request.schemaVersion() != 1) {
            throw validation("不支持的文件事件版本或提供方");
        }
        String fileName = normalized(request.fileName(), 255, "文件名");
        if (fileName.contains("/") || fileName.contains("\\")) {
            throw validation("文件名不得包含路径");
        }
        return new NormalizedFileEvent(
                request.schemaVersion(), eventId, eventType, provider,
                normalized(request.externalActorId(), 191, "上传账号"),
                normalized(request.externalFileId(), 191, "文件标识"),
                normalizedUuid(request.groupId(), "共享群组标识"), fileName,
                request.sizeBytes(), request.occurredAt(), optional(request.traceId(), 64)
        );
    }

    private String normalized(String value, int maximumLength, String fieldName) {
        String result = Normalizer.normalize(value == null ? "" : value.trim(), Normalizer.Form.NFKC);
        if (result.isBlank() || result.length() > maximumLength
                || result.codePoints().anyMatch(Character::isISOControl)) {
            throw validation(fieldName + "无效");
        }
        return result;
    }

    private String optional(String value, int maximumLength) {
        String result = Normalizer.normalize(value == null ? "" : value.trim(), Normalizer.Form.NFKC);
        if (result.length() > maximumLength || result.codePoints().anyMatch(Character::isISOControl)) {
            throw validation("追踪标识无效");
        }
        return result;
    }

    private String normalizedUuid(String value, String fieldName) {
        try {
            return UUID.fromString(normalized(value, 36, fieldName)).toString();
        } catch (IllegalArgumentException exception) {
            throw validation(fieldName + "无效");
        }
    }

    private BusinessException validation(String message) {
        return new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, message);
    }

    private record NormalizedFileEvent(
            int schemaVersion,
            String eventId,
            String eventType,
            String providerCode,
            String externalActorId,
            String externalFileId,
            String groupId,
            String fileName,
            long sizeBytes,
            java.time.Instant occurredAt,
            String traceId
    ) {
    }
}
