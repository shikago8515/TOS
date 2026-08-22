package com.luenthai.tos.identity.profile.mapper;

import com.luenthai.tos.identity.profile.model.ProfileActivityRecord;
import com.luenthai.tos.identity.profile.model.ProfileAvatarRecord;
import com.luenthai.tos.identity.profile.model.ProfileOverviewRecord;
import com.luenthai.tos.identity.profile.model.ProfileSessionRecord;
import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/**
 * 个人主页 MySQL 访问接口，所有查询和写入都强制带当前主体 ID。
 */
@Mapper
public interface ProfileMapper {

    /**
     * 查询当前主体的账号与组织公开视图，不存在时返回 null。
     */
    ProfileOverviewRecord selectOverviewByUserId(@Param("userId") String userId);

    /** 查询当前主体的头像对象引用及账号状态。 */
    ProfileAvatarRecord selectAvatarByUserId(@Param("userId") String userId);

    /** 锁定当前主体的头像引用，串行化并发替换和删除。 */
    ProfileAvatarRecord selectAvatarByUserIdForUpdate(@Param("userId") String userId);

    /** 将新 MinIO 对象引用绑定到当前 ACTIVE 主体。 */
    int updateAvatarForUser(
            @Param("userId") String userId,
            @Param("objectKey") String objectKey,
            @Param("contentType") String contentType,
            @Param("sizeBytes") long sizeBytes,
            @Param("etag") String etag,
            @Param("updatedAt") Instant updatedAt
    );

    /** 清空当前 ACTIVE 主体的头像引用。 */
    int clearAvatarForUser(@Param("userId") String userId);

    /**
     * 查询当前主体的稳定角色代码。
     */
    List<String> selectRoleCodesByUserId(@Param("userId") String userId);

    /**
     * 查询当前主体经角色汇总、去重后的权限代码。
     */
    List<String> selectPermissionCodesByUserId(@Param("userId") String userId);

    /**
     * 统计当前主体未撤销且未过期的会话。
     */
    int countActiveSessionsByUserId(@Param("userId") String userId, @Param("now") Instant now);

    /**
     * 按乐观锁更新本人显示名，邮箱和账号标识不会被修改。
     */
    int updateDisplayNameIfVersionMatches(
            @Param("userId") String userId,
            @Param("displayName") String displayName,
            @Param("version") long version
    );

    /**
     * 有界查询当前主体的活跃会话，按最近验证时间稳定倒序。
     */
    List<ProfileSessionRecord> selectActiveSessionsByUserId(
            @Param("userId") String userId,
            @Param("now") Instant now,
            @Param("limit") int limit
    );

    /**
     * 撤销属于当前主体且不是当前请求会话的指定会话；归属或状态不匹配时返回 0。
     */
    int revokeSessionByIdForUser(
            @Param("userId") String userId,
            @Param("sessionId") String sessionId,
            @Param("currentSessionId") String currentSessionId,
            @Param("revokedAt") Instant revokedAt
    );

    /**
     * 撤销当前主体除当前请求会话以外的全部活跃会话。
     */
    int revokeOtherSessionsByUserId(
            @Param("userId") String userId,
            @Param("currentSessionId") String currentSessionId,
            @Param("revokedAt") Instant revokedAt
    );

    /**
     * 有界查询当前主体本人产生的只追加审计活动。
     */
    List<ProfileActivityRecord> selectActivitiesByUserId(
            @Param("userId") String userId,
            @Param("limit") int limit
    );
}
