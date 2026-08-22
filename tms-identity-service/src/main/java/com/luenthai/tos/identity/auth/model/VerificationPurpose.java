package com.luenthai.tos.identity.auth.model;

/**
 * 邮箱验证码用途，键空间按用途隔离，禁止跨流程复用。
 */
public enum VerificationPurpose {
    LOGIN,
    REGISTRATION,
    PASSWORD_RESET,
    PASSWORD_CHANGE
}
