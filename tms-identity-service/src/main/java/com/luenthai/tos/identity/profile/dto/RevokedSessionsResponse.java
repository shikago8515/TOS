package com.luenthai.tos.identity.profile.dto;

/**
 * 批量撤销其他会话的稳定结果契约。
 */
public record RevokedSessionsResponse(int revokedCount) {
}
