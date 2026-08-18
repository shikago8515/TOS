package com.luenthai.tos.identity.user.service;

/**
 * 用户领域向认证领域返回的最小登录结果。
 *
 * @param userId 用户 ID
 */
public record AuthenticatedUser(String userId) {
}
