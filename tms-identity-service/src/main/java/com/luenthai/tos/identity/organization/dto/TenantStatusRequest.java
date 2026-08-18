package com.luenthai.tos.identity.organization.dto;

import jakarta.validation.constraints.PositiveOrZero;

/**
 * 启用或停用组织请求。
 *
 * @param enabled 目标状态
 * @param version 当前乐观锁版本
 */
public record TenantStatusRequest(
        boolean enabled,
        @PositiveOrZero(message = "版本号无效") long version
) {
}
