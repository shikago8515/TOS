package com.luenthai.tos.identity.user.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.luenthai.tos.identity.user.model.UserRecord;
import com.luenthai.tos.identity.user.model.UserViewRecord;
import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/**
 * 用户 MySQL 访问接口；所有写入以受影响行数或锁定读取支撑并发不变量。
 */
@Mapper
public interface UserMapper extends BaseMapper<UserRecord> {

    /**
     * 按规范化用户名锁定账号，串行化登录失败计数。
     *
     * @param username 规范化用户名
     * @return 不存在时返回 null
     */
    UserRecord selectByUsernameForUpdate(@Param("username") String username);

    /**
     * 按规范化邮箱锁定账号，支撑密码找回的一次性更新。
     *
     * @param email 规范化邮箱
     * @return 不存在时返回 null
     */
    UserRecord selectByEmailForUpdate(@Param("email") String email);

    /**
     * 按邮箱只读查询账号，用于防枚举发送决策，调用方不得向客户端暴露结果。
     */
    UserRecord selectByEmail(@Param("email") String email);

    /**
     * 按 ID 锁定用户，防止两个管理员并发覆盖状态和角色。
     *
     * @param userId 用户 ID
     * @return 不存在时返回 null
     */
    UserRecord selectByIdForUpdate(@Param("userId") String userId);

    /**
     * 查询带组织字段的用户视图。
     *
     * @param userId 用户 ID
     * @return 不存在时返回 null
     */
    UserViewRecord selectViewById(@Param("userId") String userId);

    /**
     * 分页查询用户，筛选与稳定排序均在 MySQL 完成。
     */
    List<UserViewRecord> selectPageByFilter(
            @Param("keyword") String keyword,
            @Param("tenantId") String tenantId,
            @Param("enabled") Boolean enabled,
            @Param("status") String status,
            @Param("roleCode") String roleCode,
            @Param("offset") int offset,
            @Param("limit") int limit
    );

    /**
     * 统计与分页筛选条件相同的用户数量。
     */
    long countByFilter(
            @Param("keyword") String keyword,
            @Param("tenantId") String tenantId,
            @Param("enabled") Boolean enabled,
            @Param("status") String status,
            @Param("roleCode") String roleCode
    );

    /**
     * 判断用户名是否被其他用户占用。
     */
    int countUsernameExcludingUser(@Param("username") String username, @Param("userId") String userId);

    /**
     * 判断邮箱是否被其他用户占用。
     */
    int countEmailExcludingUser(@Param("email") String email, @Param("userId") String userId);

    /**
     * 原子记录登录失败次数和锁定截止时间。
     */
    int updateLoginFailure(
            @Param("userId") String userId,
            @Param("failedAttempts") int failedAttempts,
            @Param("lockedUntil") Instant lockedUntil
    );

    /**
     * 登录成功后清零失败状态并写最后登录时间。
     */
    int updateLoginSuccess(@Param("userId") String userId, @Param("lastLoginAt") Instant lastLoginAt);

    /**
     * 按版本更新账号资料和审批绑定，冲突时返回 0。
     */
    int updateProfileIfVersionMatches(UserRecord record);

    /**
     * 按版本切换启用状态，冲突时返回 0。
     */
    int updateStatusIfVersionMatches(
            @Param("userId") String userId,
            @Param("enabled") boolean enabled,
            @Param("version") long version
    );

    /**
     * 按版本重置密码并要求下次登录改密。
     */
    int resetPasswordIfVersionMatches(
            @Param("userId") String userId,
            @Param("passwordHash") String passwordHash,
            @Param("version") long version
    );

    /**
     * 当前用户改密或找回密码，调用方已持有用户行锁。
     */
    int updatePassword(
            @Param("userId") String userId,
            @Param("passwordHash") String passwordHash,
            @Param("mustChangePassword") boolean mustChangePassword
    );

    /**
     * 按版本完成审批状态变更和组织绑定。
     */
    int updateApprovalIfVersionMatches(
            @Param("userId") String userId,
            @Param("tenantId") String tenantId,
            @Param("status") String status,
            @Param("enabled") boolean enabled,
            @Param("version") long version
    );

    /**
     * 统计全部用户，用于空库引导管理员的 fail-fast 判断。
     */
    long countAllUsers();
}
