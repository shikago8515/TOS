package com.luenthai.tos.identity.notification.service;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.notification.model.NotificationEmailOutboxRecord;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** 邮件通知 Outbox 成功确认、失败退避与多实例领取边界测试。 */
class NotificationEmailOutboxDispatcherTest {

    private NotificationEmailOutboxTransactionService transactionService;
    private FactoryNotificationMailService mailService;
    private NotificationEmailOutboxDispatcher dispatcher;

    @BeforeEach
    void setUp() {
        transactionService = mock(NotificationEmailOutboxTransactionService.class);
        mailService = mock(FactoryNotificationMailService.class);
        dispatcher = new NotificationEmailOutboxDispatcher(transactionService, mailService);
    }

    @Test
    void marksClaimedEmailSentOnlyAfterSmtpSucceeds() {
        NotificationEmailOutboxRecord record = record(1);
        when(transactionService.dueIds(any(Instant.class), eq(50))).thenReturn(List.of("outbox-1"));
        when(transactionService.claim(eq("outbox-1"), any(Instant.class))).thenReturn(record);

        dispatcher.dispatchDue();

        verify(mailService).send(record);
        verify(transactionService).markSent(eq("outbox-1"), any(Instant.class));
        verify(transactionService, never()).markRetry(any(), any(), any(), eq(false));
    }

    @Test
    void reschedulesTransientSmtpFailureWithoutDroppingTheEvent() {
        NotificationEmailOutboxRecord record = record(2);
        when(transactionService.dueIds(any(Instant.class), eq(50))).thenReturn(List.of("outbox-1"));
        when(transactionService.claim(eq("outbox-1"), any(Instant.class))).thenReturn(record);
        doThrow(new IllegalStateException("smtp unavailable")).when(mailService).send(record);

        dispatcher.dispatchDue();

        verify(transactionService).markRetry(
                eq("outbox-1"), any(Instant.class), eq("IllegalStateException"), eq(false)
        );
        verify(transactionService, never()).markSent(any(), any());
    }

    private NotificationEmailOutboxRecord record(int attempts) {
        NotificationEmailOutboxRecord record = new NotificationEmailOutboxRecord();
        record.setOutboxId("outbox-1");
        record.setEventId("event-1");
        record.setRecipientEmail("business@example.test");
        record.setAttemptCount(attempts);
        return record;
    }
}
