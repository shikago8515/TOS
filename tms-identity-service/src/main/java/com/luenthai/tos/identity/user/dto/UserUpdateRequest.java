package com.luenthai.tos.identity.user.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.util.Set;

/**
 * 管理员编辑账号请求，版本号用于并发冲突检测。
 *
 * @param username 用户名
 * @param email 邮箱地址
 * @param displayName 显示名
 * @param tenantId 组织 ID
 * @param roleCodes 完整目标角色集合
 * @param workspaceCodes 完整目标工作区代码集合
 * @param version 当前版本
 */
public record UserUpdateRequest(
        @NotBlank(message = "用户名不能为空") @Size(max = 64, message = "用户名不能超过 64 个字符") String username,
        @NotBlank(message = "邮箱不能为空") @jakarta.validation.constraints.Email(message = "邮箱格式无效")
        @Size(max = 254, message = "邮箱不能超过 254 个字符") String email,
        @NotBlank(message = "显示名不能为空") @Size(max = 96, message = "显示名不能超过 96 个字符") String displayName,
        @NotBlank(message = "请选择组织") String tenantId,
        @NotEmpty(message = "至少选择一个角色") Set<String> roleCodes,
        @NotNull(message = "工作区集合不能为空") @Size(max = 20, message = "工作区数量不能超过 20 个")
        Set<String> workspaceCodes,
        @PositiveOrZero(message = "版本号无效") long version
) {
}
