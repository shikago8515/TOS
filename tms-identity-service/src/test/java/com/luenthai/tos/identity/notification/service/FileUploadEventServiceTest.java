package com.luenthai.tos.identity.notification.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.integration.service.ExternalIdentityLinkService;
import com.luenthai.tos.identity.navigation.service.CloudDriveGroupService;
import com.luenthai.tos.identity.notification.config.NotificationIngressSecretVerifier;
import com.luenthai.tos.identity.notification.dto.FileUploadedEventRequest;
import com.luenthai.tos.identity.notification.dto.FileUploadedEventResponse;
import com.luenthai.tos.identity.notification.mapper.FactoryNotificationSubscriptionMapper;
import com.luenthai.tos.identity.notification.mapper.NotificationEmailOutboxMapper;
import com.luenthai.tos.identity.notification.mapper.NotificationEventInboxMapper;
import com.luenthai.tos.identity.notification.mapper.PersonalNotificationMapper;
import com.luenthai.tos.identity.notification.model.FactoryNotificationRecipientRecord;
import com.luenthai.tos.identity.notification.model.NotificationEmailOutboxRecord;
import com.luenthai.tos.identity.notification.model.PersonalNotificationRecord;
import com.luenthai.tos.identity.notification.realtime.NotificationCreatedEvent;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.service.OrganizationService;
import com.luenthai.tos.identity.user.dto.UserResponse;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;

/** Cloudreve 文件事实到用户隔离通知、邮件 Outbox 和实时信号的编排测试。 */
class FileUploadEventServiceTest {

    private static final String EVENT_ID = "33333333-3333-4333-8333-333333333333";
    private static final String FACTORY_ID = "11111111-1111-4111-8111-111111111111";
    private static final String BUSINESS_TENANT_ID = "22222222-2222-4222-8222-222222222222";
    private static final String GROUP_ID = "77777777-7777-4777-8777-777777777777";
    private NotificationIngressSecretVerifier secretVerifier;
    private ExternalIdentityLinkService identityLinkService;
    private OrganizationService organizationService;
    private CloudDriveGroupService cloudDriveGroupService;
    private FactoryNotificationSubscriptionMapper subscriptionMapper;
    private NotificationEventInboxMapper inboxMapper;
    private PersonalNotificationMapper notificationMapper;
    private NotificationEmailOutboxMapper emailOutboxMapper;
    private ApplicationEventPublisher eventPublisher;
    private AuditService auditService;
    private FileUploadEventService service;

    @BeforeEach
    void setUp() {
        secretVerifier = mock(NotificationIngressSecretVerifier.class);
        identityLinkService = mock(ExternalIdentityLinkService.class);
        organizationService = mock(OrganizationService.class);
        cloudDriveGroupService = mock(CloudDriveGroupService.class);
        subscriptionMapper = mock(FactoryNotificationSubscriptionMapper.class);
        inboxMapper = mock(NotificationEventInboxMapper.class);
        notificationMapper = mock(PersonalNotificationMapper.class);
        emailOutboxMapper = mock(NotificationEmailOutboxMapper.class);
        eventPublisher = mock(ApplicationEventPublisher.class);
        auditService = mock(AuditService.class);
        FactoryFileNotificationCommandService commandService = new FactoryFileNotificationCommandService(
                organizationService, subscriptionMapper, inboxMapper, notificationMapper,
                emailOutboxMapper, eventPublisher, auditService
        );
        service = new FileUploadEventService(
                secretVerifier, identityLinkService, cloudDriveGroupService, commandService
        );
    }

    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void fansOutOnlyToSubscribersAndQueuesEmailOnlyForOptedInRecipient() {
        when(identityLinkService.resolve("CLOUDREVE", "cloud-user-42")).thenReturn(factoryUploader());
        when(cloudDriveGroupService.requireEnabledGroupNameForUser(
                GROUP_ID, factoryUploader().id()
        )).thenReturn("出货资料组");
        when(organizationService.requireEnabledFactory(FACTORY_ID)).thenReturn(factory());
        FactoryNotificationRecipientRecord emailRecipient = recipient(
                "44444444-4444-4444-8444-444444444444", "first@example.test", true
        );
        FactoryNotificationRecipientRecord inboxOnlyRecipient = recipient(
                "55555555-5555-4555-8555-555555555555", "second@example.test", false
        );
        when(subscriptionMapper.selectEligibleRecipients(FACTORY_ID, GROUP_ID, null, 500))
                .thenReturn(List.of(emailRecipient, inboxOnlyRecipient));
        when(notificationMapper.insertBatchIfAbsent(any())).thenReturn(2);
        when(emailOutboxMapper.insertBatchIfAbsent(any())).thenReturn(1);
        when(inboxMapper.markProcessed(eq(EVENT_ID), eq(FACTORY_ID), eq(2), any(Instant.class))).thenReturn(1);

        FileUploadedEventResponse response = service.accept(
                "notification-secret", event(), new AuditContext("127.0.0.1", "Cloudreve", "trace-42")
        );

        assertEquals(EVENT_ID, response.eventId());
        assertEquals(false, response.duplicate());
        assertEquals(2, response.recipientCount());
        verify(secretVerifier).verify("notification-secret");

        ArgumentCaptor<List> notificationCaptor = ArgumentCaptor.forClass(List.class);
        verify(notificationMapper).insertBatchIfAbsent(notificationCaptor.capture());
        List<PersonalNotificationRecord> notifications = notificationCaptor.getValue();
        assertEquals(2, notifications.size());
        assertEquals(FACTORY_ID, notifications.getFirst().getSourceTenantId());
        assertEquals("FACTORY_FILE_UPLOAD", notifications.getFirst().getSourceType());
        assertEquals("/cloud-drive", notifications.getFirst().getActionPath());
        assertEquals("共享群组有新文件", notifications.getFirst().getTitle());
        assertEquals("东莞工厂 在「出货资料组」上传了新文件：packing-list.xlsx",
                notifications.getFirst().getMessage());

        ArgumentCaptor<List> emailCaptor = ArgumentCaptor.forClass(List.class);
        verify(emailOutboxMapper).insertBatchIfAbsent(emailCaptor.capture());
        List<NotificationEmailOutboxRecord> emails = emailCaptor.getValue();
        assertEquals(1, emails.size());
        assertEquals(emailRecipient.getUserId(), emails.getFirst().getRecipientUserId());
        assertEquals(emailRecipient.getEmail(), emails.getFirst().getRecipientEmail());
        assertEquals("[TOS] 东莞工厂 在共享群组上传了新文件", emails.getFirst().getSubject());
        verify(cloudDriveGroupService).requireEnabledGroupNameForUser(GROUP_ID, factoryUploader().id());
        verify(eventPublisher, times(2)).publishEvent(any(NotificationCreatedEvent.class));
        verify(auditService).append(
                eq(factoryUploader().id()), eq(factoryUploader().username()), eq(FACTORY_ID),
                eq("FACTORY_FILE_UPLOAD_ACCEPTED"), eq("NOTIFICATION_EVENT"), eq(EVENT_ID),
                eq("SUCCESS"), any(AuditContext.class)
        );
    }

	@Test
	void acceptsGroupUploadFromNonFactoryWithoutCreatingFactoryNotification() {
		when(identityLinkService.resolve("CLOUDREVE", "cloud-user-42")).thenReturn(businessUploader());
		when(cloudDriveGroupService.requireEnabledGroupNameForUser(GROUP_ID, businessUploader().id()))
				.thenReturn("出货资料组");

		FileUploadedEventResponse response = service.accept(
				"notification-secret", event(), new AuditContext("127.0.0.1", "Cloudreve", "trace-42")
		);

		assertEquals(EVENT_ID, response.eventId());
		assertEquals(false, response.duplicate());
		assertEquals(0, response.recipientCount());
		verify(secretVerifier).verify("notification-secret");
		verify(cloudDriveGroupService).requireEnabledGroupNameForUser(GROUP_ID, businessUploader().id());
		verify(inboxMapper).selectById(EVENT_ID);
		verifyNoMoreInteractions(inboxMapper);
		verifyNoInteractions(organizationService, subscriptionMapper, notificationMapper,
				emailOutboxMapper, eventPublisher, auditService);
	}

    private FileUploadedEventRequest event() {
        return new FileUploadedEventRequest(
                1, EVENT_ID, "file.uploaded.v1", "cloudreve", "cloud-user-42", "cloud-file-99",
                GROUP_ID, "packing-list.xlsx", 4096L, Instant.parse("2026-08-12T01:02:03Z"), "trace-42"
        );
    }

    private UserResponse factoryUploader() {
        return new UserResponse(
                "66666666-6666-4666-8666-666666666666", "factory.user", "factory@example.test",
                "Factory User", FACTORY_ID, "东莞工厂", "FACTORY", List.of("FACTORY_CLOUD"),
                List.of("cloud.drive.open"), List.of(), false, "ACTIVE", true, null,
                Instant.parse("2026-08-11T00:00:00Z"), Instant.parse("2026-01-01T00:00:00Z"), 1L
        );
    }

	private UserResponse businessUploader() {
		return new UserResponse(
				"88888888-8888-4888-8888-888888888888", "business.user", "business@example.test",
				"Business User", BUSINESS_TENANT_ID, "总部", "HEADQUARTERS", List.of("TOS_BUSINESS"),
				List.of("cloud.drive.open"), List.of(), false, "ACTIVE", true, null,
				Instant.parse("2026-08-11T00:00:00Z"), Instant.parse("2026-01-01T00:00:00Z"), 1L
		);
	}

    private TenantResponse factory() {
        return new TenantResponse(
                FACTORY_ID, "DG", "东莞工厂", "FACTORY", true,
                Instant.parse("2026-01-01T00:00:00Z"), 1L
        );
    }

    private FactoryNotificationRecipientRecord recipient(String userId, String email, boolean emailEnabled) {
        FactoryNotificationRecipientRecord record = new FactoryNotificationRecipientRecord();
        record.setUserId(userId);
        record.setTenantId(BUSINESS_TENANT_ID);
        record.setEmail(email);
        record.setEmailEnabled(emailEnabled);
        return record;
    }
}
