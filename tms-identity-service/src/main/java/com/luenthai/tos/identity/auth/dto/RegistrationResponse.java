package com.luenthai.tos.identity.auth.dto;

/**
 * 待审批注册申请响应。
 *
 * @param id 新账号 ID
 * @param status 固定为 PENDING
 */
public record RegistrationResponse(String id, String status) {
}
