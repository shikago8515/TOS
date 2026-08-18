package com.luenthai.tos.identity.user.dto;

import java.util.List;

/**
 * 管理端角色选项及其稳定权限集合。
 *
 * @param code 角色代码
 * @param name 中文名称
 * @param permissions 权限代码
 */
public record RoleResponse(String code, String name, List<String> permissions) {
}
