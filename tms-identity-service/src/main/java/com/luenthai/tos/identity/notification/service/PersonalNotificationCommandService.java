package com.luenthai.tos.identity.notification.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.UserStatus;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.config.NotificationIngressProperties;
import com.luenthai.tos.identity.notification.dto.NotificationPublishRequest;
import com.luenthai.tos.identity.notification.dto.NotificationPublishResponse;
import com.luenthai.tos.identity.notification.dto.NotificationReadAllResponse;
import com.luenthai.tos.identity.notification.mapper.PersonalNotificationMapper;
import com.luenthai.tos.identity.notification.model.NotificationCategory;
import com.luenthai.tos.identity.notification.model.NotificationSeverity;
import com.luenthai.tos.identity.notification.model.PersonalNotificationRecord;
import com.luenthai.tos.identity.notification.realtime.NotificationCreatedEvent;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.Normalizer;
import java.time.Instant;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 个人通知写用例，包含本人已读状态和受信任业务事件的幂等投递。
 */
@Service
public class PersonalNotificationCommandService {

    private static final int MINIMUM_INGRESS_SECRET_LENGTH = 32;
    private static final Pattern SOURCE_TYPE_PATTERN = Pattern.compile("[A-Z0-9][A-Z0-9._-]{1,63}");

    private final PersonalNotificationMapper notificationMapper;
    private final UserQueryService userQueryService;
    private final NotificationIngressProperties ingressProperties;
    private final ApplicationEventPublisher eventPublisher;

    public PersonalNotificationCommandService(
            PersonalNotificationMapper notificationMapper,
            UserQueryService userQueryService,
            NotificationIngressProperties ingressProperties,
            ApplicationEventPublisher eventPublisher
    ) {
        this.notificationMapper = notificationMapper;
        this.userQueryService = userQueryService;
        this.ingressProperties = ingressProperties;
        this.eventPublisher = eventPublisher;
    }

    /**
     * 幂等标记当前主体的一条通知为已读；其他用户的通知不会被更新或枚举。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 5)
    public void markRead(IdentityPrincipal principal, String notificationId) {
        notificationMapper.markRead(
                principal.tenantId(), principal.userId(), requireUuid(notificationId, "通知标识"), Instant.now()
        );
    }

    /**
     * 只批量更新当前租户、当前主体的未读通知。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 5)
    public NotificationReadAllResponse markAllRead(IdentityPrincipal principal) {
        int affected = notificationMapper.markAllRead(
                principal.tenantId(), principal.userId(), Instant.now()
        );
        return new NotificationReadAllResponse(affected);
    }

    /**
     * 校验服务间密钥后幂等写入通知；租户由接收人账号推导，禁止调用方伪造。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public NotificationPublishResponse publish(String suppliedSecret, NotificationPublishRequest request) {
        requireIngressSecret(suppliedSecret);
        return publishTrusted(request);
    }

    /**
     * 供同一控制面进程内的业务 Service 发布通知；调用方必须先完成资源级授权。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public NotificationPublishResponse publishTrusted(NotificationPublishRequest request) {
        String recipientUserId = requireUuid(request.recipientUserId(), "接收人标识");
        UserResponse recipient = userQueryService.requireUser(recipientUserId);
        if (!recipient.enabled()
                || !UserStatus.ACTIVE.name().equals(recipient.status())
                || recipient.tenantId() == null
                || recipient.tenantId().isBlank()) {
            throw new BusinessException(
                    HttpStatus.CONFLICT,
                    ErrorCode.RESOURCE_CONFLICT,
                    "通知接收人账号当前不可用"
            );
        }

        String sourceType = normalizeSourceType(request.sourceType());
        String eventKey = normalizeRequired(request.eventKey(), 191, "事件幂等键", false);
        PersonalNotificationRecord existing = notificationMapper.selectByRecipientSourceAndEventKey(
                recipientUserId, sourceType, eventKey
        );
        if (existing != null) {
            return new NotificationPublishResponse(existing.getNotificationId(), false);
        }

        PersonalNotificationRecord record = buildRecord(recipient, request, sourceType, eventKey);
        int inserted = notificationMapper.insertIfAbsent(record);
        if (inserted == 1) {
            eventPublisher.publishEvent(new NotificationCreatedEvent(
                    record.getRecipientUserId(), record.getNotificationId(), record.getOccurredAt()
            ));
            return new NotificationPublishResponse(record.getNotificationId(), true);
        }

        PersonalNotificationRecord concurrent = notificationMapper.selectByRecipientSourceAndEventKey(
                recipientUserId, sourceType, eventKey
        );
        if (concurrent == null) {
            throw new BusinessException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    ErrorCode.INTERNAL_ERROR,
                    "个人通知写入失败"
            );
        }
        return new NotificationPublishResponse(concurrent.getNotificationId(), false);
    }

    private PersonalNotificationRecord buildRecord(
            UserResponse recipient,
            NotificationPublishRequest request,
            String sourceType,
            String eventKey
    ) {
        PersonalNotificationRecord record = new PersonalNotificationRecord();
        record.setNotificationId(UUID.randomUUID().toString());
        record.setTenantId(recipient.tenantId());
        record.setRecipientUserId(recipient.id());
        record.setEventKey(eventKey);
        record.setSourceType(sourceType);
        String sourceId = normalizeOptional(request.sourceId(), 128, "来源标识", false);
        record.setSourceId(sourceId == null ? "" : sourceId);
        record.setCategory(normalizeEnum(request.category(), NotificationCategory.class, "通知分类"));
        record.setSeverity(normalizeEnum(request.severity(), NotificationSeverity.class, "通知级别"));
        record.setTitle(normalizeRequired(request.title(), 160, "通知标题", false));
        record.setMessage(normalizeRequired(request.message(), 1000, "通知内容", true));
        record.setActionPath(normalizeActionPath(request.actionPath()));
        record.setOccurredAt(request.occurredAt() == null ? Instant.now() : request.occurredAt());
        return record;
    }

    private void requireIngressSecret(String suppliedSecret) {
        String expected = ingressProperties.secret() == null ? "" : ingressProperties.secret().trim();
        if (expected.length() < MINIMUM_INGRESS_SECRET_LENGTH) {
            throw new BusinessException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    ErrorCode.NOTIFICATION_INGRESS_UNAVAILABLE,
                    "个人通知事件入口尚未配置"
            );
        }
        byte[] expectedBytes = expected.getBytes(StandardCharsets.UTF_8);
        byte[] suppliedBytes = String.valueOf(suppliedSecret == null ? "" : suppliedSecret)
                .getBytes(StandardCharsets.UTF_8);
        if (!MessageDigest.isEqual(expectedBytes, suppliedBytes)) {
            throw new BusinessException(
                    HttpStatus.FORBIDDEN,
                    ErrorCode.NOTIFICATION_INGRESS_AUTH_FAILED,
                    "个人通知事件入口鉴权失败"
            );
        }
    }

    private String requireUuid(String value, String fieldName) {
        try {
            return UUID.fromString(value == null ? "" : value.trim()).toString();
        } catch (IllegalArgumentException exception) {
            throw validation(fieldName + "无效");
        }
    }

    private String normalizeSourceType(String value) {
        String normalized = normalizeRequired(value, 64, "来源类型", false).toUpperCase(Locale.ROOT);
        if (!SOURCE_TYPE_PATTERN.matcher(normalized).matches()) {
            throw validation("来源类型格式无效");
        }
        return normalized;
    }

    private <T extends Enum<T>> String normalizeEnum(String value, Class<T> enumType, String fieldName) {
        String normalized = normalizeRequired(value, 32, fieldName, false).toUpperCase(Locale.ROOT);
        try {
            return Enum.valueOf(enumType, normalized).name();
        } catch (IllegalArgumentException exception) {
            throw validation(fieldName + "无效");
        }
    }

    private String normalizeActionPath(String value) {
        String normalized = normalizeOptional(value, 512, "操作路径", false);
        if (normalized == null) {
            return null;
        }
        if (!normalized.startsWith("/") || normalized.startsWith("//") || normalized.contains("\\")) {
            throw validation("操作路径必须是 TOS 站内路径");
        }
        try {
            URI uri = new URI(normalized);
            if (uri.isAbsolute() || uri.getHost() != null || uri.getRawPath() == null) {
                throw validation("操作路径必须是 TOS 站内路径");
            }
        } catch (URISyntaxException exception) {
            throw validation("操作路径格式无效");
        }
        return normalized;
    }

    private String normalizeRequired(String value, int maximumLength, String fieldName, boolean allowLineBreaks) {
        String normalized = Normalizer.normalize(value == null ? "" : value.trim(), Normalizer.Form.NFKC);
        if (normalized.isBlank() || normalized.length() > maximumLength || hasDisallowedControl(normalized, allowLineBreaks)) {
            throw validation(fieldName + "长度或格式无效");
        }
        return normalized;
    }

    private String normalizeOptional(String value, int maximumLength, String fieldName, boolean allowLineBreaks) {
        String normalized = Normalizer.normalize(value == null ? "" : value.trim(), Normalizer.Form.NFKC);
        if (normalized.isEmpty()) {
            return null;
        }
        if (normalized.length() > maximumLength || hasDisallowedControl(normalized, allowLineBreaks)) {
            throw validation(fieldName + "长度或格式无效");
        }
        return normalized;
    }

    private boolean hasDisallowedControl(String value, boolean allowLineBreaks) {
        return value.codePoints().anyMatch(codePoint -> Character.isISOControl(codePoint)
                && !(allowLineBreaks && (codePoint == '\n' || codePoint == '\r' || codePoint == '\t')));
    }

    private BusinessException validation(String detail) {
        return new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, detail);
    }
}
