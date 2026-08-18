package com.luenthai.tos.identity.user.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.Set;

/**
 * 管理员创建账号请求。
 *
 * @param username 用户名
 * @param email 已验证或由管理员确认的邮箱
 * @param displayName 显示名
 * @param tenantId 组织 ID
 * @param roleCodes 初始角色
 * @param workspaceCodes 初始工作区代码集合
 * @param initialPassword 一次性初始密码
 */
public record UserCreateRequest(
        @NotBlank(message = "用户名不能为空") @Size(max = 64, message = "用户名不能超过 64 个字符") String username,
        @NotBlank(message = "邮箱不能为空") @jakarta.validation.constraints.Email(message = "邮箱格式无效")
        @Size(max = 254, message = "邮箱不能超过 254 个字符") String email,
        @NotBlank(message = "显示名不能为空") @Size(max = 96, message = "显示名不能超过 96 个字符") String displayName,
        @NotBlank(message = "请选择组织") String tenantId,
        @NotEmpty(message = "至少选择一个角色") Set<String> roleCodes,
        @NotNull(message = "工作区集合不能为空") @Size(max = 20, message = "工作区数量不能超过 20 个")
        Set<String> workspaceCodes,
        @NotBlank(message = "初始密码不能为空")
        @Size(min = 12, max = 128, message = "初始密码长度必须为 12 至 128 个字符") String initialPassword
) {
}
