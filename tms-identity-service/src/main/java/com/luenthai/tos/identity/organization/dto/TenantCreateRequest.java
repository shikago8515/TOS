package com.luenthai.tos.identity.organization.dto;

import com.luenthai.tos.identity.common.model.TenantType;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * 创建总部或工厂组织请求。
 *
 * @param code 组织代码
 * @param name 组织名称
 * @param type 组织类型
 */
public record TenantCreateRequest(
        @NotBlank(message = "组织代码不能为空") @Size(max = 64, message = "组织代码不能超过 64 个字符") String code,
        @NotBlank(message = "组织名称不能为空") @Size(max = 128, message = "组织名称不能超过 128 个字符") String name,
        @NotNull(message = "组织类型不能为空") TenantType type
) {
}
