package com.luenthai.tos.identity.user.dto;

import java.time.Instant;
import java.util.List;

/**
 * 不包含密码摘要和会话令牌的用户公开视图。
 *
 * @param id 用户 ID
 * @param username 规范化用户名
 * @param email 已验证邮箱
 * @param displayName 显示名
 * @param tenantId 组织 ID
 * @param tenantName 组织名称
 * @param tenantType 组织类型
 * @param roleCodes 角色代码
 * @param permissions 权限代码
 * @param workspaceCodes 已分配工作区代码
 * @param mustChangePassword 是否必须改密
 * @param status 账号审批状态
 * @param enabled 是否启用
 * @param lockedUntil 锁定截止时间
 * @param lastLoginAt 最后登录时间
 * @param createdAt 创建时间
 * @param version 乐观锁版本
 */
public record UserResponse(
        String id,
        String username,
        String email,
        String displayName,
        String tenantId,
        String tenantName,
        String tenantType,
        List<String> roleCodes,
        List<String> permissions,
        List<String> workspaceCodes,
        boolean mustChangePassword,
        String status,
        boolean enabled,
        Instant lockedUntil,
        Instant lastLoginAt,
        Instant createdAt,
        long version
) {

    /** 返回仅调整会话级改密提示的公开视图，不修改数据库账号状态。 */
    public UserResponse withMustChangePassword(boolean value) {
        if (mustChangePassword == value) {
            return this;
        }
        return new UserResponse(
                id, username, email, displayName, tenantId, tenantName, tenantType,
                roleCodes, permissions, workspaceCodes, value, status, enabled,
                lockedUntil, lastLoginAt, createdAt, version
        );
    }
}
