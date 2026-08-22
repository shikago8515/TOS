package com.luenthai.tos.identity.navigation.dto;

/** 群主邀请面板可选择的最小账号公开信息。 */
public record CloudDriveGroupUserOptionResponse(
        String userId,
        String username,
        String email,
        String displayName
) {
}
