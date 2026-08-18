package com.luenthai.tos.identity.navigation.dto;

/**
 * 共享云盘桥接服务可兑换的最小身份声明。
 *
 * @param subject TOS 稳定用户 ID
 * @param email 已验证企业邮箱
 * @param displayName 用户显示名
 */
public record CloudDriveSsoClaims(String subject, String email, String displayName) {
}
