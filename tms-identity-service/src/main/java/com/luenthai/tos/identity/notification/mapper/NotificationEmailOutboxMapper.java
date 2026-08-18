package com.luenthai.tos.identity.notification.mapper;

import com.luenthai.tos.identity.notification.model.NotificationEmailOutboxRecord;
import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/** 邮件通知 Outbox 的 MySQL 访问接口。 */
@Mapper
public interface NotificationEmailOutboxMapper {

    int insertBatchIfAbsent(@Param("records") List<NotificationEmailOutboxRecord> records);

    List<String> selectDueIds(@Param("now") Instant now, @Param("limit") int limit);

    int claim(
            @Param("outboxId") String outboxId,
            @Param("now") Instant now,
            @Param("leaseUntil") Instant leaseUntil
    );

    NotificationEmailOutboxRecord selectById(@Param("outboxId") String outboxId);

    int markSent(@Param("outboxId") String outboxId, @Param("sentAt") Instant sentAt);

    int markRetry(
            @Param("outboxId") String outboxId,
            @Param("nextAttemptAt") Instant nextAttemptAt,
            @Param("lastError") String lastError,
            @Param("terminal") boolean terminal
    );
}
