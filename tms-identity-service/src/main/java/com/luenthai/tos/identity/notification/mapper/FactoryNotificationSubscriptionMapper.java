package com.luenthai.tos.identity.notification.mapper;

import java.util.List;
import com.luenthai.tos.identity.notification.model.FactoryNotificationRecipientRecord;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/** 工厂文件通知订阅关系及其只读分发视图。 */
@Mapper
public interface FactoryNotificationSubscriptionMapper {

    String lockSubscriber(@Param("subscriberUserId") String subscriberUserId);

    List<String> selectFactoryTenantIds(@Param("subscriberUserId") String subscriberUserId);

    boolean selectEmailEnabled(@Param("subscriberUserId") String subscriberUserId);

    int upsertEmailEnabled(
            @Param("subscriberUserId") String subscriberUserId,
            @Param("emailEnabled") boolean emailEnabled
    );

    int deleteBySubscriber(@Param("subscriberUserId") String subscriberUserId);

    int insertBatch(
            @Param("subscriberUserId") String subscriberUserId,
            @Param("factoryTenantIds") List<String> factoryTenantIds
    );

    List<FactoryNotificationRecipientRecord> selectEligibleRecipients(
            @Param("factoryTenantId") String factoryTenantId,
            @Param("groupId") String groupId,
            @Param("afterUserId") String afterUserId,
            @Param("limit") int limit
    );
}
