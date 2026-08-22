package com.luenthai.tos.identity.common.service;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import org.junit.jupiter.api.Test;

/**
 * 密码长度与字符类别策略测试。
 */
class PasswordPolicyTest {

    private final PasswordPolicy policy = new PasswordPolicy();

    @Test
    void acceptsStrongPasswordAndRejectsWeakPassword() {
        assertDoesNotThrow(() -> policy.validate("StrongPassw0rd!"));
        BusinessException exception = assertThrows(BusinessException.class, () -> policy.validate("onlylowercase"));
        assertEquals(ErrorCode.VALIDATION_FAILED, exception.getErrorCode());
    }

    @Test
    void rejectsUtf8ValuesBeyondBcryptSeventyTwoByteBoundary() {
        String unicodePassword = "Ab1!" + "密".repeat(23);

        BusinessException exception = assertThrows(
                BusinessException.class, () -> policy.validate(unicodePassword)
        );

        assertEquals(ErrorCode.VALIDATION_FAILED, exception.getErrorCode());
        assertEquals(
                "密码需为 12 至 128 位、UTF-8 编码不超过 72 字节，并至少包含大小写字母、数字、符号中的三类",
                exception.getMessage()
        );
        org.junit.jupiter.api.Assertions.assertNotEquals(
                unicodePassword, policy.safeVerificationValue(unicodePassword)
        );
    }
}
