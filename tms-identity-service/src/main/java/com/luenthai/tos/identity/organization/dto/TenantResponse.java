package com.luenthai.tos.identity.organization.dto;

import java.time.Instant;

/**
 * 组织公开视图。
 *
 * @param id 组织 ID
 * @param code 组织代码
 * @param name 组织名称
 * @param type 组织类型
 * @param enabled 是否启用
 * @param createdAt 创建时间
 * @param version 乐观锁版本
 */
public record TenantResponse(
        String id,
        String code,
        String name,
        String type,
        boolean enabled,
        Instant createdAt,
        long version
) {
}
