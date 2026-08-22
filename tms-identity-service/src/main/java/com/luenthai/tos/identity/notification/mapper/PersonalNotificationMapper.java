package com.luenthai.tos.identity.notification.mapper;

import com.luenthai.tos.identity.notification.model.PersonalNotificationRecord;
import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/**
 * 个人通知 MySQL 访问接口；所有用户侧读写都强制携带租户和接收人归属。
 */
@Mapper
public interface PersonalNotificationMapper {

    /**
     * 按发生时间与通知主键组成的稳定游标查询一页通知。
     */
    List<PersonalNotificationRecord> selectFeed(
            @Param("tenantId") String tenantId,
            @Param("recipientUserId") String recipientUserId,
            @Param("unreadOnly") boolean unreadOnly,
            @Param("cursorOccurredAt") Instant cursorOccurredAt,
            @Param("cursorNotificationId") String cursorNotificationId,
            @Param("limit") int limit
    );

    int countUnread(
            @Param("tenantId") String tenantId,
            @Param("recipientUserId") String recipientUserId
    );

    int markRead(
            @Param("tenantId") String tenantId,
            @Param("recipientUserId") String recipientUserId,
            @Param("notificationId") String notificationId,
            @Param("readAt") Instant readAt
    );

    int markAllRead(
            @Param("tenantId") String tenantId,
            @Param("recipientUserId") String recipientUserId,
            @Param("readAt") Instant readAt
    );

    int insertIfAbsent(PersonalNotificationRecord record);

    /** 批量幂等写入同一业务事件产生的个人通知。 */
    int insertBatchIfAbsent(@Param("records") List<PersonalNotificationRecord> records);

    PersonalNotificationRecord selectByRecipientSourceAndEventKey(
            @Param("recipientUserId") String recipientUserId,
            @Param("sourceType") String sourceType,
            @Param("eventKey") String eventKey
    );
}
