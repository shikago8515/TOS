package com.luenthai.tos.identity.common.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import java.net.IDN;
import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;

/**
 * 身份字段规范化规则，统一避免大小写重复和 Unicode 混淆。
 */
public final class IdentityNormalizer {

    private static final Pattern USERNAME_PATTERN = Pattern.compile("[a-z0-9][a-z0-9._-]{2,63}");
    private static final Pattern TENANT_CODE_PATTERN = Pattern.compile("[A-Z0-9][A-Z0-9_-]{1,63}");

    private IdentityNormalizer() {
    }

    /**
     * 规范化并验证登录用户名。
     *
     * @param value 外部用户名
     * @return 小写 ASCII 用户名
     */
    public static String username(String value) {
        String normalized = normalize(value).toLowerCase(Locale.ROOT);
        if (!USERNAME_PATTERN.matcher(normalized).matches()) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST,
                    ErrorCode.VALIDATION_FAILED,
                    "用户名仅支持 3 至 64 位小写字母、数字、点、下划线和短横线"
            );
        }
        return normalized;
    }

    /**
     * 规范化邮箱地址；本方法只负责稳定键，不替代验证码所有权校验。
     *
     * @param value 外部邮箱
     * @return 规范化邮箱
     */
    public static String email(String value) {
        String normalized = normalize(value).toLowerCase(Locale.ROOT);
        int separator = normalized.lastIndexOf('@');
        if (separator <= 0 || separator == normalized.length() - 1 || normalized.length() > 254) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "邮箱格式无效");
        }
        String local = normalized.substring(0, separator);
        String domain;
        try {
            domain = IDN.toASCII(normalized.substring(separator + 1), IDN.USE_STD3_ASCII_RULES);
        } catch (IllegalArgumentException exception) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "邮箱格式无效");
        }
        if (local.isBlank() || domain.isBlank() || !domain.contains(".")) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "邮箱格式无效");
        }
        String canonical = local + "@" + domain;
        if (canonical.length() > 254) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "邮箱格式无效");
        }
        return canonical;
    }

    /**
     * 规范化组织代码。
     */
    public static String tenantCode(String value) {
        String normalized = normalize(value).toUpperCase(Locale.ROOT);
        if (!TENANT_CODE_PATTERN.matcher(normalized).matches()) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST,
                    ErrorCode.VALIDATION_FAILED,
                    "组织代码仅支持 2 至 64 位大写字母、数字、下划线和短横线"
            );
        }
        return normalized;
    }

    /**
     * 清理可展示短文本并限制数据库长度。
     */
    public static String displayText(String value, int maximumLength, String fieldName) {
        String normalized = normalize(value);
        if (normalized.isBlank() || normalized.length() > maximumLength) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST,
                    ErrorCode.VALIDATION_FAILED,
                    fieldName + "长度无效"
            );
        }
        return normalized;
    }

    private static String normalize(String value) {
        return Normalizer.normalize(value == null ? "" : value.trim(), Normalizer.Form.NFKC);
    }
}
