package com.luenthai.tos.identity.navigation.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * 共享云盘桥接服务提交的一次性票据。
 *
 * @param code 浏览器跳转携带的高熵随机票据
 */
public record CloudDriveSsoExchangeRequest(
        @NotBlank(message = "共享云盘票据不能为空")
        @Size(max = 128, message = "共享云盘票据格式无效")
        String code
) {
}
