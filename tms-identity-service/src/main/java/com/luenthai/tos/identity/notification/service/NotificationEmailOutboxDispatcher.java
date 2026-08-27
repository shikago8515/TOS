package com.luenthai.tos.identity.notification.service;

import com.luenthai.tos.identity.notification.model.NotificationEmailOutboxRecord;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/** 多实例安全地领取并投递邮件 Outbox，失败时指数退避。 */
@Service
@ConditionalOnProperty(
        prefix = "identity",
        name = "candidate-safe-mode",
        havingValue = "false",
        matchIfMissing = true
)
public class NotificationEmailOutboxDispatcher {

    private static final Logger log = LoggerFactory.getLogger(NotificationEmailOutboxDispatcher.class);
    private static final int BATCH_SIZE = 50;
    private static final int MAXIMUM_ATTEMPTS = 8;
    private final NotificationEmailOutboxTransactionService transactionService;
    private final FactoryNotificationMailService mailService;

    public NotificationEmailOutboxDispatcher(
            NotificationEmailOutboxTransactionService transactionService,
            FactoryNotificationMailService mailService
    ) {
        this.transactionService = transactionService;
        this.mailService = mailService;
    }

    @Scheduled(fixedDelayString = "${identity.notification-email.dispatch-delay:5000}")
    public void dispatchDue() {
        Instant now = Instant.now();
        List<String> dueIds = transactionService.dueIds(now, BATCH_SIZE);
        for (String outboxId : dueIds) {
            deliver(outboxId);
        }
    }

    private void deliver(String outboxId) {
        long startedAt = System.nanoTime();
        NotificationEmailOutboxRecord record = transactionService.claim(outboxId, Instant.now());
        if (record == null) {
            return;
        }
        log.info("business_action=factory_file_email_send_started outboxId={} eventId={} attempt={}",
                record.getOutboxId(), record.getEventId(), record.getAttemptCount());
        try {
            mailService.send(record);
            transactionService.markSent(record.getOutboxId(), Instant.now());
            log.info("business_action=factory_file_email_send_succeeded outboxId={} eventId={} durationMs={}",
                    record.getOutboxId(), record.getEventId(), elapsedMillis(startedAt));
        } catch (RuntimeException exception) {
            boolean terminal = record.getAttemptCount() >= MAXIMUM_ATTEMPTS;
            Duration backoff = retryBackoff(record.getAttemptCount());
            transactionService.markRetry(
                    record.getOutboxId(), Instant.now().plus(backoff),
                    exception.getClass().getSimpleName(), terminal
            );
            log.warn("business_action=factory_file_email_send_failed outboxId={} eventId={} attempt={} "
                            + "terminal={} retryAfterSeconds={} durationMs={} errorType={}",
                    record.getOutboxId(), record.getEventId(), record.getAttemptCount(), terminal,
                    backoff.toSeconds(), elapsedMillis(startedAt), exception.getClass().getSimpleName());
        }
    }

    private Duration retryBackoff(int attempt) {
        long minutes = Math.min(60L, 1L << Math.min(6, Math.max(0, attempt - 1)));
        return Duration.ofMinutes(minutes);
    }

    private long elapsedMillis(long startedAt) {
        return Math.max(0L, (System.nanoTime() - startedAt) / 1_000_000L);
    }
}
