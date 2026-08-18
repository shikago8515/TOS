package com.luenthai.tos.identity.common.security;

import java.security.Principal;
import java.util.List;

/**
 * 从有效数据库会话恢复的不可变身份上下文。
 *
 * @param userId 用户 ID
 * @param username 规范化用户名
 * @param tenantId 组织 ID，待审批账号不会建立会话
 * @param tenantType 组织类型
 * @param roleCodes 角色代码
 * @param permissions 权限代码
 * @param mustChangePassword 是否仅允许改密相关接口
 */
public record IdentityPrincipal(
        String userId,
        String username,
        String tenantId,
        String tenantType,
        List<String> roleCodes,
        List<String> permissions,
        boolean mustChangePassword
) implements Principal {

    @Override
    public String getName() {
        return username;
    }

    /**
     * 精确匹配稳定权限码，不允许子串或角色名称推断。
     *
     * @param permission 权限码
     * @return 是否具备权限
     */
    public boolean hasPermission(String permission) {
        return permissions.contains(permission);
    }
}
