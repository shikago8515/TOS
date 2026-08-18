package com.luenthai.tos.identity.notification.service;

import com.luenthai.tos.identity.notification.mapper.NotificationEmailOutboxMapper;
import com.luenthai.tos.identity.notification.model.NotificationEmailOutboxRecord;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 邮件 Outbox 的短事务状态机，远程 SMTP 调用不进入数据库事务。 */
@Service
public class NotificationEmailOutboxTransactionService {

    private static final Duration PROCESSING_LEASE = Duration.ofMinutes(5);
    private final NotificationEmailOutboxMapper mapper;

    public NotificationEmailOutboxTransactionService(NotificationEmailOutboxMapper mapper) {
        this.mapper = mapper;
    }

    @Transactional(readOnly = true, timeout = 5)
    public List<String> dueIds(Instant now, int limit) {
        return mapper.selectDueIds(now, limit);
    }

    @Transactional(rollbackFor = Exception.class, timeout = 5)
    public NotificationEmailOutboxRecord claim(String outboxId, Instant now) {
        if (mapper.claim(outboxId, now, now.plus(PROCESSING_LEASE)) != 1) {
            return null;
        }
        return mapper.selectById(outboxId);
    }

    @Transactional(rollbackFor = Exception.class, timeout = 5)
    public void markSent(String outboxId, Instant sentAt) {
        mapper.markSent(outboxId, sentAt);
    }

    @Transactional(rollbackFor = Exception.class, timeout = 5)
    public void markRetry(String outboxId, Instant nextAttemptAt, String errorType, boolean terminal) {
        mapper.markRetry(outboxId, nextAttemptAt, clean(errorType), terminal);
    }

    private String clean(String value) {
        String cleaned = String.valueOf(value == null ? "unknown" : value)
                .replaceAll("[\\r\\n\\t\\p{Cntrl}]", " ")
                .trim();
        return cleaned.length() <= 512 ? cleaned : cleaned.substring(0, 512);
    }
}
