package com.luenthai.tos.identity.organization.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;

/**
 * 编辑组织基础资料请求。
 *
 * @param code 组织代码
 * @param name 组织名称
 * @param version 当前乐观锁版本
 */
public record TenantUpdateRequest(
        @NotBlank(message = "组织代码不能为空") @Size(max = 64, message = "组织代码不能超过 64 个字符") String code,
        @NotBlank(message = "组织名称不能为空") @Size(max = 128, message = "组织名称不能超过 128 个字符") String name,
        @PositiveOrZero(message = "版本号无效") long version
) {
}
