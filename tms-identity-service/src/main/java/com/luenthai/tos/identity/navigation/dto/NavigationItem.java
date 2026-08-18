package com.luenthai.tos.identity.navigation.dto;

/**
 * 权限过滤后的导航项。
 *
 * @param code 稳定导航代码
 * @param label 中文显示名
 * @param url 服务端配置的目标地址
 */
public record NavigationItem(String code, String label, String url) {
}
