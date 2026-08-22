package com.luenthai.tos.identity.auth.mapper;

import com.luenthai.tos.identity.auth.model.SessionRecord;
import java.time.Instant;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/**
 * Opaque 会话访问接口，所有查找只接收令牌摘要。
 */
@Mapper
public interface SessionMapper {

    /**
     * 新增仅保存 SHA-256 摘要的会话。
     */
    int insert(SessionRecord session);

    /**
     * 查询未撤销且未过期会话。
     */
    SessionRecord selectActiveByTokenHash(@Param("tokenHash") String tokenHash, @Param("now") Instant now);

    /**
     * 撤销当前令牌对应会话，重复注销返回 0。
     */
    int revokeByTokenHash(@Param("tokenHash") String tokenHash, @Param("revokedAt") Instant revokedAt);

    /**
     * 撤销用户全部有效会话，用于禁用、审批拒绝和密码变更。
     */
    int revokeAllByUserId(@Param("userId") String userId, @Param("revokedAt") Instant revokedAt);

    /**
     * 有界清理已过期或已撤销的历史会话。
     */
    int deleteExpiredBatch(@Param("before") Instant before, @Param("limit") int limit);
}
