package com.luenthai.tos.identity.user.dto;

import jakarta.validation.constraints.PositiveOrZero;

/**
 * 启用或禁用账号请求。
 *
 * @param enabled 目标状态
 * @param version 当前版本
 */
public record UserStatusRequest(boolean enabled, @PositiveOrZero(message = "版本号无效") long version) {
}
