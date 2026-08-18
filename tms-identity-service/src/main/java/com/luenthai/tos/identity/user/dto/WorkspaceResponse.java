package com.luenthai.tos.identity.user.dto;

/**
 * 管理员可分配的工作区选项。
 *
 * @param code 稳定工作区代码
 * @param name 工作区显示名称
 */
public record WorkspaceResponse(String code, String name) {
}
