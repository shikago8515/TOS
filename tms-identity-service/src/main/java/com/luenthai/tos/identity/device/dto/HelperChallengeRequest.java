package com.luenthai.tos.identity.device.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 已配对 helper 使用公开绑定编号申请续期挑战；版本为空时按旧版协议处理。 */
public record HelperChallengeRequest(
        @NotBlank @Size(max = 64) String bindingId,
        @Size(max = 32) String appVersion
) {
}
