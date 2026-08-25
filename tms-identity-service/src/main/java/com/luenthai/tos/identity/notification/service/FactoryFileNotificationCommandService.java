package com.luenthai.tos.identity.notification.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.RoleCode;
import com.luenthai.tos.identity.common.model.TenantType;
import com.luenthai.tos.identity.common.model.UserStatus;
import com.luenthai.tos.identity.notification.dto.FileUploadedEventResponse;
import com.luenthai.tos.identity.notification.mapper.FactoryNotificationSubscriptionMapper;
import com.luenthai.tos.identity.notification.mapper.NotificationEmailOutboxMapper;
import com.luenthai.tos.identity.notification.mapper.NotificationEventInboxMapper;
import com.luenthai.tos.identity.notification.mapper.PersonalNotificationMapper;
import com.luenthai.tos.identity.notification.model.FactoryFileUploadedEvent;
import com.luenthai.tos.identity.notification.model.FactoryNotificationRecipientRecord;
import com.luenthai.tos.identity.notification.model.NotificationEmailOutboxRecord;
import com.luenthai.tos.identity.notification.model.NotificationEventInboxRecord;
import com.luenthai.tos.identity.notification.model.PersonalNotificationRecord;
import com.luenthai.tos.identity.notification.realtime.NotificationCreatedEvent;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.service.OrganizationService;
import com.luenthai.tos.identity.user.dto.UserResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 在一个 MySQL 事务内完成工厂文件事件去重、站内通知和邮件 Outbox 写入。 */
@Service
public class FactoryFileNotificationCommandService {

    private static final Logger log = LoggerFactory.getLogger(FactoryFileNotificationCommandService.class);
    private static final int RECIPIENT_PAGE_SIZE = 500;
    private final OrganizationService organizationService;
    private final FactoryNotificationSubscriptionMapper subscriptionMapper;
    private final NotificationEventInboxMapper inboxMapper;
    private final PersonalNotificationMapper notificationMapper;
    private final NotificationEmailOutboxMapper emailOutboxMapper;
    private final ApplicationEventPublisher eventPublisher;
    private final AuditService auditService;

    public FactoryFileNotificationCommandService(
            OrganizationService organizationService,
            FactoryNotificationSubscriptionMapper subscriptionMapper,
            NotificationEventInboxMapper inboxMapper,
            PersonalNotificationMapper notificationMapper,
            NotificationEmailOutboxMapper emailOutboxMapper,
            ApplicationEventPublisher eventPublisher,
            AuditService auditService
    ) {
        this.organizationService = organizationService;
        this.subscriptionMapper = subscriptionMapper;
        this.inboxMapper = inboxMapper;
        this.notificationMapper = notificationMapper;
        this.emailOutboxMapper = emailOutboxMapper;
        this.eventPublisher = eventPublisher;
        this.auditService = auditService;
    }

    /**
     * 工厂上传事件以 Inbox 为幂等边界，并与个人通知、邮件 Outbox 在同一事务提交。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 20)
    public FileUploadedEventResponse dispatch(
            FactoryFileUploadedEvent event,
            UserResponse uploader,
            AuditContext auditContext
    ) {
        long startedAt = System.nanoTime();
        String payloadHash = payloadHash(event);
        NotificationEventInboxRecord existing = inboxMapper.selectById(event.eventId());
        if (existing != null) {
            return duplicate(existing, payloadHash);
        }

        // 非工厂账号上传共享文件属于合法协作，但不能被解释为工厂文件通知。
        if (!isFactoryUploader(uploader)) {
            log.info(
                    "business_action=factory_file_upload_skipped eventId={} uploaderUserId={} "
                            + "reason=non_factory traceId={}",
                    event.eventId(), uploader.id(), safeTrace(event.traceId())
            );
            return new FileUploadedEventResponse(event.eventId(), false, 0);
        }
        TenantResponse factory = organizationService.requireEnabledFactory(uploader.tenantId());

        NotificationEventInboxRecord inbox = new NotificationEventInboxRecord();
        inbox.setEventId(event.eventId());
        inbox.setEventType(event.eventType());
        inbox.setSchemaVersion(event.schemaVersion());
        inbox.setProviderCode(event.providerCode());
        inbox.setExternalActorId(event.externalActorId());
        inbox.setExternalFileId(event.externalFileId());
        inbox.setPayloadHash(payloadHash);
        inbox.setOccurredAt(event.occurredAt());
        try {
            inboxMapper.insert(inbox);
        } catch (DuplicateKeyException exception) {
            NotificationEventInboxRecord concurrent = inboxMapper.selectById(event.eventId());
            if (concurrent == null) {
                throw exception;
            }
            return duplicate(concurrent, payloadHash);
        }

        int recipients = fanOut(event, factory);
        if (inboxMapper.markProcessed(event.eventId(), factory.id(), recipients, Instant.now()) != 1) {
            throw new BusinessException(HttpStatus.INTERNAL_SERVER_ERROR, ErrorCode.INTERNAL_ERROR, "文件通知事件处理失败");
        }
        auditService.append(
                uploader.id(), uploader.username(), factory.id(), "FACTORY_FILE_UPLOAD_ACCEPTED",
                "NOTIFICATION_EVENT", event.eventId(), "SUCCESS", auditContext
        );
        log.info(
                "business_action=factory_file_upload_dispatched eventId={} factoryTenantId={} recipientCount={} "
                        + "traceId={} durationMs={}",
                event.eventId(), factory.id(), recipients, safeTrace(event.traceId()), elapsedMillis(startedAt)
        );
        return new FileUploadedEventResponse(event.eventId(), false, recipients);
    }

    private int fanOut(FactoryFileUploadedEvent event, TenantResponse factory) {
        int total = 0;
        String afterUserId = null;
        while (true) {
            List<FactoryNotificationRecipientRecord> recipients = subscriptionMapper.selectEligibleRecipients(
                    factory.id(), event.groupId(), afterUserId, RECIPIENT_PAGE_SIZE
            );
            if (recipients.isEmpty()) {
                break;
            }
            List<PersonalNotificationRecord> notifications = new ArrayList<>(recipients.size());
            List<NotificationEmailOutboxRecord> emails = new ArrayList<>();
            for (FactoryNotificationRecipientRecord recipient : recipients) {
                PersonalNotificationRecord notification = notification(event, factory, recipient);
                notifications.add(notification);
                if (recipient.isEmailEnabled() && recipient.getEmail() != null && !recipient.getEmail().isBlank()) {
                    emails.add(email(event, factory, recipient));
                }
            }
            notificationMapper.insertBatchIfAbsent(notifications);
            if (!emails.isEmpty()) {
                emailOutboxMapper.insertBatchIfAbsent(emails);
            }
            notifications.forEach(notification -> eventPublisher.publishEvent(new NotificationCreatedEvent(
                    notification.getRecipientUserId(), notification.getNotificationId(), notification.getOccurredAt()
            )));
            total += recipients.size();
            afterUserId = recipients.getLast().getUserId();
            if (recipients.size() < RECIPIENT_PAGE_SIZE) {
                break;
            }
        }
        return total;
    }

    private PersonalNotificationRecord notification(
            FactoryFileUploadedEvent event,
            TenantResponse factory,
            FactoryNotificationRecipientRecord recipient
    ) {
        PersonalNotificationRecord record = new PersonalNotificationRecord();
        record.setNotificationId(UUID.randomUUID().toString());
        record.setTenantId(recipient.getTenantId());
        record.setSourceTenantId(factory.id());
        record.setRecipientUserId(recipient.getUserId());
        record.setEventKey(event.eventId());
        record.setSourceType("FACTORY_FILE_UPLOAD");
        record.setSourceId(event.externalFileId());
        record.setCategory("FILE");
        record.setSeverity("INFO");
        record.setTitle("共享群组有新文件");
        record.setMessage(factory.name() + " 在「" + event.groupName() + "」上传了新文件：" + event.fileName());
        record.setActionPath("/cloud-drive");
        record.setOccurredAt(event.occurredAt());
        return record;
    }

    private NotificationEmailOutboxRecord email(
            FactoryFileUploadedEvent event,
            TenantResponse factory,
            FactoryNotificationRecipientRecord recipient
    ) {
        NotificationEmailOutboxRecord record = new NotificationEmailOutboxRecord();
        record.setOutboxId(UUID.randomUUID().toString());
        record.setEventId(event.eventId());
        record.setRecipientUserId(recipient.getUserId());
        record.setRecipientEmail(recipient.getEmail().trim());
        record.setSubject("[TOS] " + factory.name() + " 在共享群组上传了新文件");
        record.setMessage("您好：\n\n" + factory.name() + " 已在共享群组「" + event.groupName() + "」上传新文件："
                + event.fileName() + "。\n\n请登录 TOS 后进入共享云盘查看。\n");
        record.setNextAttemptAt(Instant.now());
        return record;
    }

    private FileUploadedEventResponse duplicate(NotificationEventInboxRecord existing, String payloadHash) {
        if (!MessageDigest.isEqual(
                existing.getPayloadHash().getBytes(StandardCharsets.US_ASCII),
                payloadHash.getBytes(StandardCharsets.US_ASCII)
        )) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT, "事件标识已被不同内容占用"
            );
        }
        log.info("business_action=factory_file_upload_duplicate eventId={} recipientCount={}",
                existing.getEventId(), existing.getMatchedRecipientCount());
        return new FileUploadedEventResponse(
                existing.getEventId(), true, existing.getMatchedRecipientCount()
        );
    }

    private boolean isFactoryUploader(UserResponse uploader) {
        return uploader.enabled()
                && UserStatus.ACTIVE.name().equals(uploader.status())
                && TenantType.FACTORY.name().equals(uploader.tenantType())
                && uploader.roleCodes().contains(RoleCode.FACTORY_CLOUD.name());
    }

    private String payloadHash(FactoryFileUploadedEvent event) {
        String canonical = String.join("\n",
                String.valueOf(event.schemaVersion()), event.eventId(), event.eventType(), event.providerCode(),
                event.externalActorId(), event.externalFileId(), event.groupId(), event.fileName(),
                String.valueOf(event.sizeBytes()), event.occurredAt().toString()
        );
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(canonical.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private String safeTrace(String traceId) {
        return traceId == null || traceId.isBlank() ? "unknown" : traceId;
    }

    private long elapsedMillis(long startedAt) {
        return Math.max(0L, (System.nanoTime() - startedAt) / 1_000_000L);
    }
}
