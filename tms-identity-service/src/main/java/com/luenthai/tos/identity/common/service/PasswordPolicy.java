package com.luenthai.tos.identity.common.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import java.nio.charset.StandardCharsets;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * 统一密码强度策略，不在日志或异常中回显密码内容。
 */
@Component
public class PasswordPolicy {

    private static final int BCRYPT_MAXIMUM_BYTES = 72;
    private static final String SAFE_INVALID_VERIFICATION_VALUE = "invalid-login-password-value";

    /**
     * 校验 12 至 128 位、UTF-8 不超过 BCrypt 72 字节边界且至少覆盖三类字符的密码。
     *
     * @param password 待校验明文，仅在请求生命周期内使用
     */
    public void validate(String password) {
        if (password == null || password.length() < 12 || password.length() > 128
                || utf8Length(password) > BCRYPT_MAXIMUM_BYTES) {
            throw invalidPassword();
        }
        int categories = 0;
        categories += password.chars().anyMatch(Character::isLowerCase) ? 1 : 0;
        categories += password.chars().anyMatch(Character::isUpperCase) ? 1 : 0;
        categories += password.chars().anyMatch(Character::isDigit) ? 1 : 0;
        categories += password.chars().anyMatch(character -> !Character.isLetterOrDigit(character)) ? 1 : 0;
        if (categories < 3) {
            throw invalidPassword();
        }
    }

    /**
     * 将超出 BCrypt 输入边界的登录值替换为固定安全值，避免校验器抛异常或截断。
     *
     * @param password 登录请求中的候选密码
     * @return 可安全传给 PasswordEncoder.matches 的值
     */
    public String safeVerificationValue(String password) {
        return password != null && utf8Length(password) <= BCRYPT_MAXIMUM_BYTES
                ? password
                : SAFE_INVALID_VERIFICATION_VALUE;
    }

    private int utf8Length(String value) {
        return value.getBytes(StandardCharsets.UTF_8).length;
    }

    private BusinessException invalidPassword() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST,
                ErrorCode.VALIDATION_FAILED,
                "密码需为 12 至 128 位、UTF-8 编码不超过 72 字节，并至少包含大小写字母、数字、符号中的三类"
        );
    }
}
