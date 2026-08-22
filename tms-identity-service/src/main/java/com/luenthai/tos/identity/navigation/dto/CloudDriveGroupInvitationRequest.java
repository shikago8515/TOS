package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.NotBlank;

/** 群主邀请一个现有 TOS 账号加入共享群组。 */
public record CloudDriveGroupInvitationRequest(@NotBlank String userId) {
}
