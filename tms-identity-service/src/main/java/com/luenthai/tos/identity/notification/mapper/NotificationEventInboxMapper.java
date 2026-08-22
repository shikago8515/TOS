package com.luenthai.tos.identity.notification.mapper;

import com.luenthai.tos.identity.notification.model.NotificationEventInboxRecord;
import java.time.Instant;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/** 外部通知事件收件箱的 MySQL 访问接口。 */
@Mapper
public interface NotificationEventInboxMapper {

    NotificationEventInboxRecord selectById(@Param("eventId") String eventId);

    int insert(NotificationEventInboxRecord record);

    int markProcessed(
            @Param("eventId") String eventId,
            @Param("sourceTenantId") String sourceTenantId,
            @Param("matchedRecipientCount") int matchedRecipientCount,
            @Param("processedAt") Instant processedAt
    );
}
