package com.luenthai.tos.identity.notification.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.config.NotificationIngressProperties;
import com.luenthai.tos.identity.notification.dto.NotificationPublishRequest;
import com.luenthai.tos.identity.notification.dto.NotificationPublishResponse;
import com.luenthai.tos.identity.notification.dto.PersonalNotificationFeedResponse;
import com.luenthai.tos.identity.notification.mapper.PersonalNotificationMapper;
import com.luenthai.tos.identity.notification.model.PersonalNotificationRecord;
import com.luenthai.tos.identity.notification.realtime.NotificationCreatedEvent;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;

/**
 * 个人通知的主体隔离、幂等投递与输入边界测试。
 */
class PersonalNotificationServiceTest {

    private static final String USER_ID = "11111111-1111-1111-1111-111111111111";
    private static final String TENANT_ID = "22222222-2222-2222-2222-222222222222";
    private static final String NOTIFICATION_ID = "33333333-3333-3333-3333-333333333333";
    private static final String SECRET = "notification-ingress-test-secret-1234567890";

    private PersonalNotificationMapper mapper;
    private UserQueryService userQueryService;
    private ApplicationEventPublisher eventPublisher;
    private PersonalNotificationQueryService queryService;
    private PersonalNotificationCommandService commandService;

    @BeforeEach
    void setUp() {
        mapper = mock(PersonalNotificationMapper.class);
        userQueryService = mock(UserQueryService.class);
        eventPublisher = mock(ApplicationEventPublisher.class);
        queryService = new PersonalNotificationQueryService(mapper);
        commandService = new PersonalNotificationCommandService(
                mapper, userQueryService, new NotificationIngressProperties(SECRET), eventPublisher
        );
    }

    @Test
    void feedAlwaysScopesRowsAndCountToAuthenticatedTenantAndUser() {
        PersonalNotificationRecord record = notificationRecord();
        when(mapper.selectFeed(TENANT_ID, USER_ID, false, null, null, 31)).thenReturn(List.of(record));
        when(mapper.countUnread(TENANT_ID, USER_ID)).thenReturn(4);

        PersonalNotificationFeedResponse response = queryService.feed(principal(), false, 30, null);

        assertEquals(1, response.items().size());
        assertEquals(NOTIFICATION_ID, response.items().getFirst().id());
        assertEquals(4, response.unreadCount());
        assertEquals(false, response.hasMore());
        assertEquals(null, response.nextCursor());
        verify(mapper).selectFeed(TENANT_ID, USER_ID, false, null, null, 31);
        verify(mapper).countUnread(TENANT_ID, USER_ID);
    }

    @Test
    void feedUsesStableCursorToContinueAfterTheLastVisibleRecord() {
        PersonalNotificationRecord first = notificationRecord(
                NOTIFICATION_ID, Instant.parse("2026-08-11T03:00:00Z")
        );
        PersonalNotificationRecord second = notificationRecord(
                "33333333-3333-3333-3333-333333333332", Instant.parse("2026-08-11T02:00:00Z")
        );
        PersonalNotificationRecord third = notificationRecord(
                "33333333-3333-3333-3333-333333333331", Instant.parse("2026-08-11T01:00:00Z")
        );
        when(mapper.selectFeed(TENANT_ID, USER_ID, false, null, null, 3))
                .thenReturn(List.of(first, second, third));

        PersonalNotificationFeedResponse firstPage = queryService.feed(principal(), false, 2, null);

        assertEquals(2, firstPage.items().size());
        assertEquals(true, firstPage.hasMore());
        when(mapper.selectFeed(
                TENANT_ID, USER_ID, false, second.getOccurredAt(), second.getNotificationId(), 3
        )).thenReturn(List.of(third));

        PersonalNotificationFeedResponse secondPage = queryService.feed(
                principal(), false, 2, firstPage.nextCursor()
        );

        assertEquals(List.of(third.getNotificationId()), secondPage.items().stream()
                .map(item -> item.id()).toList());
        assertEquals(false, secondPage.hasMore());
        assertEquals(null, secondPage.nextCursor());
    }

    @Test
    void feedLimitIsBoundedInsideService() {
        BusinessException error = assertThrows(
                BusinessException.class,
                () -> queryService.feed(principal(), false, 51, null)
        );
        assertEquals(ErrorCode.VALIDATION_FAILED, error.getErrorCode());
        verify(mapper, never()).selectFeed(any(), any(), eq(false), any(), any(), anyInt());
    }

    @Test
    void readOperationsUseOnlyAuthenticatedOwnership() {
        when(mapper.markAllRead(eq(TENANT_ID), eq(USER_ID), any(Instant.class))).thenReturn(3);

        commandService.markRead(principal(), NOTIFICATION_ID);
        assertEquals(3, commandService.markAllRead(principal()).markedReadCount());

        verify(mapper).markRead(eq(TENANT_ID), eq(USER_ID), eq(NOTIFICATION_ID), any(Instant.class));
        verify(mapper).markAllRead(eq(TENANT_ID), eq(USER_ID), any(Instant.class));
    }

    @Test
    void trustedPublishDerivesTenantAndStoresGenericEventFields() {
        when(userQueryService.requireUser(USER_ID)).thenReturn(recipient());
        when(mapper.selectByRecipientSourceAndEventKey(USER_ID, "AUTOMATION", "task:42"))
                .thenReturn(null);
        when(mapper.insertIfAbsent(any(PersonalNotificationRecord.class))).thenReturn(1);

        NotificationPublishResponse response = commandService.publish(SECRET, publishRequest("/web-automation"));

        assertEquals(true, response.created());
        ArgumentCaptor<PersonalNotificationRecord> captor = ArgumentCaptor.forClass(PersonalNotificationRecord.class);
        verify(mapper).insertIfAbsent(captor.capture());
        PersonalNotificationRecord stored = captor.getValue();
        assertEquals(TENANT_ID, stored.getTenantId());
        assertEquals(USER_ID, stored.getRecipientUserId());
        assertEquals("AUTOMATION", stored.getSourceType());
        assertEquals("TASK", stored.getCategory());
        assertEquals("SUCCESS", stored.getSeverity());
        assertEquals("/web-automation", stored.getActionPath());
        verify(eventPublisher).publishEvent(any(NotificationCreatedEvent.class));
    }

    @Test
    void repeatedSourceEventReturnsExistingNotificationWithoutSecondInsert() {
        PersonalNotificationRecord existing = notificationRecord();
        when(userQueryService.requireUser(USER_ID)).thenReturn(recipient());
        when(mapper.selectByRecipientSourceAndEventKey(USER_ID, "AUTOMATION", "task:42"))
                .thenReturn(existing);

        NotificationPublishResponse response = commandService.publish(SECRET, publishRequest(null));

        assertEquals(NOTIFICATION_ID, response.id());
        assertEquals(false, response.created());
        verify(mapper, never()).insertIfAbsent(any());
    }

    @Test
    void publishRejectsWrongSecretAndExternalActionUrl() {
        BusinessException secretError = assertThrows(
                BusinessException.class,
                () -> commandService.publish("wrong", publishRequest(null))
        );
        assertEquals(ErrorCode.NOTIFICATION_INGRESS_AUTH_FAILED, secretError.getErrorCode());
        verify(userQueryService, never()).requireUser(any());

        when(userQueryService.requireUser(USER_ID)).thenReturn(recipient());
        BusinessException pathError = assertThrows(
                BusinessException.class,
                () -> commandService.publish(SECRET, publishRequest("https://evil.example"))
        );
        assertEquals(ErrorCode.VALIDATION_FAILED, pathError.getErrorCode());
    }

    private IdentityPrincipal principal() {
        return new IdentityPrincipal(
                USER_ID, "business.user", TENANT_ID, "HEADQUARTERS",
                List.of("TOS_BUSINESS"), List.of("tos.portal.use"), false
        );
    }

    private UserResponse recipient() {
        return new UserResponse(
                USER_ID, "business.user", "business@example.test", "Business User",
                TENANT_ID, "Headquarters", "HEADQUARTERS", List.of("TOS_BUSINESS"),
                List.of("tos.portal.use"), List.of("jessica"), false, "ACTIVE", true, null,
                Instant.parse("2026-08-10T00:00:00Z"), Instant.parse("2026-01-01T00:00:00Z"), 1L
        );
    }

    private NotificationPublishRequest publishRequest(String actionPath) {
        return new NotificationPublishRequest(
                USER_ID, "task:42", "automation", "run-42", "task", "success",
                "任务执行完成", "自动化任务已完成，可查看结果。", actionPath,
                Instant.parse("2026-08-11T01:00:00Z")
        );
    }

    private PersonalNotificationRecord notificationRecord() {
        return notificationRecord(NOTIFICATION_ID, Instant.parse("2026-08-11T01:00:00Z"));
    }

    private PersonalNotificationRecord notificationRecord(String notificationId, Instant occurredAt) {
        PersonalNotificationRecord record = new PersonalNotificationRecord();
        record.setNotificationId(notificationId);
        record.setTenantId(TENANT_ID);
        record.setRecipientUserId(USER_ID);
        record.setEventKey("task:42");
        record.setSourceType("AUTOMATION");
        record.setSourceId("run-42");
        record.setCategory("TASK");
        record.setSeverity("SUCCESS");
        record.setTitle("任务执行完成");
        record.setMessage("自动化任务已完成，可查看结果。");
        record.setOccurredAt(occurredAt);
        return record;
    }
}
