package com.luenthai.tos.identity.auth.service;

import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * Redis 邮箱验证码服务；只保存 HMAC 摘要、TTL 和尝试次数，校验通过后原子单次消费。
 */
@Service
public class VerificationCodeService {

    private static final DefaultRedisScript<Long> VERIFY_SCRIPT = new DefaultRedisScript<>("""
            if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end
            local digest = redis.call('HGET', KEYS[1], 'digest')
            if digest == ARGV[1] then
              redis.call('DEL', KEYS[1])
              return 1
            end
            local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
            if attempts >= tonumber(ARGV[2]) then redis.call('DEL', KEYS[1]) end
            return 0
            """, Long.class);
    private static final DefaultRedisScript<Long> SHARED_RATE_SCRIPT = new DefaultRedisScript<>("""
            local ipCount = redis.call('INCR', KEYS[1])
            if ipCount == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
            local globalCount = redis.call('INCR', KEYS[2])
            if globalCount == 1 then redis.call('PEXPIRE', KEYS[2], ARGV[2]) end
            if ipCount > tonumber(ARGV[3]) or globalCount > tonumber(ARGV[4]) then return 0 end
            return 1
            """, Long.class);

    private final StringRedisTemplate redisTemplate;
    private final IdentityProperties properties;
    private final SecureRandom secureRandom = new SecureRandom();

    public VerificationCodeService(StringRedisTemplate redisTemplate, IdentityProperties properties) {
        this.redisTemplate = redisTemplate;
        this.properties = properties;
    }

    /**
     * 申请同邮箱同用途的发送窗口并保存验证码摘要；返回原始码只供邮件服务立即发送。
     */
    public String issue(String normalizedEmail, VerificationPurpose purpose, String sourceIp) {
        validateConfiguration();
        String rateKey = rateKey(normalizedEmail, purpose);
        String codeKey = codeKey(normalizedEmail, purpose);
        try {
            Boolean reserved = redisTemplate.opsForValue().setIfAbsent(
                    rateKey, "1", properties.verification().sendInterval()
            );
            if (!Boolean.TRUE.equals(reserved)) {
                throw new BusinessException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.RATE_LIMITED, "请求过于频繁，请稍后重试");
            }
            enforceSharedRateLimits(sourceIp);
            String code = numericCode(properties.verification().codeLength());
            redisTemplate.opsForHash().putAll(codeKey, Map.of("digest", digest(codeKey, code), "attempts", "0"));
            Boolean expiring = redisTemplate.expire(codeKey, properties.verification().ttl());
            if (!Boolean.TRUE.equals(expiring)) {
                redisTemplate.delete(codeKey);
                throw unavailable();
            }
            return code;
        } catch (BusinessException exception) {
            throw exception;
        } catch (DataAccessException exception) {
            throw unavailable();
        }
    }

    /**
     * 校验并单次消费验证码；错误尝试在 Redis 原子计数，达到上限立即销毁。
     */
    public void verifyAndConsume(String normalizedEmail, VerificationPurpose purpose, String code) {
        validateConfiguration();
        String key = codeKey(normalizedEmail, purpose);
        try {
            Long result = redisTemplate.execute(
                    VERIFY_SCRIPT,
                    List.of(key),
                    digest(key, code == null ? "" : code.trim()),
                    Integer.toString(properties.verification().maximumAttempts())
            );
            if (result == null || result != 1L) {
                throw invalidCode();
            }
        } catch (BusinessException exception) {
            throw exception;
        } catch (DataAccessException exception) {
            throw unavailable();
        }
    }

    /**
     * 邮件发送失败后销毁未送达验证码；保留发送窗口，避免失败路径泄露邮箱是否存在。
     */
    public void cancel(String normalizedEmail, VerificationPurpose purpose) {
        try {
            redisTemplate.delete(codeKey(normalizedEmail, purpose));
        } catch (DataAccessException ignored) {
            // Redis 已不可用时验证码链路本身已 fail closed，无需掩盖原始邮件异常。
        }
    }

    /**
     * 对不存在的账号仍占用相同 Redis 频控路径，避免公开响应泄露邮箱存在性。
     */
    public void reserveWithoutDelivering(String normalizedEmail, VerificationPurpose purpose, String sourceIp) {
        String code = issue(normalizedEmail, purpose, sourceIp);
        String key = codeKey(normalizedEmail, purpose);
        try {
            redisTemplate.delete(key);
        } catch (DataAccessException exception) {
            throw unavailable();
        }
        // 保留 rateKey；局部变量用于确保完整执行真实摘要路径。
        MessageDigest.isEqual(code.getBytes(StandardCharsets.US_ASCII), code.getBytes(StandardCharsets.US_ASCII));
    }

    private String numericCode(int length) {
        StringBuilder builder = new StringBuilder(length);
        for (int index = 0; index < length; index++) {
            builder.append(secureRandom.nextInt(10));
        }
        return builder.toString();
    }

    private String codeKey(String email, VerificationPurpose purpose) {
        return "tos:identity:verification:" + purpose.name() + ":" + digest("email", email);
    }

    private String rateKey(String email, VerificationPurpose purpose) {
        return "tos:identity:verification-rate:" + purpose.name() + ":" + digest("email", email);
    }

    private void enforceSharedRateLimits(String sourceIp) {
        IdentityProperties.Verification configuration = properties.verification();
        String normalizedIp = sourceIp == null || sourceIp.isBlank() ? "unknown" : sourceIp.trim();
        Long allowed = redisTemplate.execute(
                SHARED_RATE_SCRIPT,
                List.of(
                        "tos:identity:verification-rate:ip:" + digest("ip", normalizedIp),
                        "tos:identity:verification-rate:global"
                ),
                Long.toString(configuration.ipRateWindow().toMillis()),
                Long.toString(configuration.globalRateWindow().toMillis()),
                Integer.toString(configuration.ipMaximumRequests()),
                Integer.toString(configuration.globalMaximumRequests())
        );
        if (allowed == null || allowed != 1L) {
            throw new BusinessException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.RATE_LIMITED, "请求过于频繁，请稍后重试");
        }
    }

    private String digest(String context, String value) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(properties.verification().hmacSecret().getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            mac.update(context.getBytes(StandardCharsets.UTF_8));
            mac.update((byte) 0);
            return HexFormat.of().formatHex(mac.doFinal(value.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException exception) {
            throw new IllegalStateException("HmacSHA256 is unavailable", exception);
        }
    }

    private void validateConfiguration() {
        String secret = properties.verification().hmacSecret();
        int codeLength = properties.verification().codeLength();
        Duration ttl = properties.verification().ttl();
        if (secret == null || secret.length() < 32 || codeLength < 6 || codeLength > 10
                || ttl == null || ttl.isZero() || ttl.isNegative()
                || properties.verification().maximumAttempts() < 1
                || properties.verification().ipRateWindow() == null
                || properties.verification().ipRateWindow().isZero()
                || properties.verification().ipRateWindow().isNegative()
                || properties.verification().ipMaximumRequests() < 1
                || properties.verification().globalRateWindow() == null
                || properties.verification().globalRateWindow().isZero()
                || properties.verification().globalRateWindow().isNegative()
                || properties.verification().globalMaximumRequests() < 1) {
            throw unavailable();
        }
    }

    private BusinessException invalidCode() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST, ErrorCode.VERIFICATION_CODE_INVALID, "验证码无效或已过期"
        );
    }

    private BusinessException unavailable() {
        return new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.VERIFICATION_UNAVAILABLE, "验证码服务暂时不可用，请稍后重试"
        );
    }
}
