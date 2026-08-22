package com.luenthai.tos.identity.auth.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.core.HashOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.data.redis.core.script.RedisScript;

/**
 * 验证码摘要保存与配置缺失 fail-closed 测试，不依赖真实 Redis。
 */
class VerificationCodeServiceTest {

    @Test
    @SuppressWarnings("unchecked")
    void issueStoresDigestInsteadOfPlaintextCode() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mock(ValueOperations.class);
        HashOperations<String, Object, Object> hashes = mock(HashOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForHash()).thenReturn(hashes);
        when(values.setIfAbsent(anyString(), eq("1"), any(Duration.class))).thenReturn(true);
        when(redis.execute(
                org.mockito.ArgumentMatchers.<RedisScript<Long>>any(),
                org.mockito.ArgumentMatchers.<String>anyList(),
                any(Object[].class)
        )).thenReturn(1L);
        when(redis.expire(anyString(), any(Duration.class))).thenReturn(true);
        VerificationCodeService service = new VerificationCodeService(redis, properties("s".repeat(32)));

        String code = service.issue("user@example.test", VerificationPurpose.REGISTRATION, "127.0.0.1");

        ArgumentCaptor<Map<Object, Object>> valuesCaptor = ArgumentCaptor.forClass(Map.class);
        verify(hashes).putAll(anyString(), valuesCaptor.capture());
        assertEquals(6, code.length());
        assertFalse(valuesCaptor.getValue().get("digest").toString().contains(code));
        assertEquals(64, valuesCaptor.getValue().get("digest").toString().length());
    }

    @Test
    void missingHmacSecretFailsClosedBeforeRedisAccess() {
        VerificationCodeService service = new VerificationCodeService(mock(StringRedisTemplate.class), properties(""));

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.issue("user@example.test", VerificationPurpose.PASSWORD_RESET, "127.0.0.1")
        );

        assertEquals(ErrorCode.VERIFICATION_UNAVAILABLE, exception.getErrorCode());
    }

    @Test
    @SuppressWarnings("unchecked")
    void ipOrGlobalLimitRejectsBeforeCreatingCode() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(values.setIfAbsent(anyString(), eq("1"), any(Duration.class))).thenReturn(true);
        when(redis.execute(
                org.mockito.ArgumentMatchers.<RedisScript<Long>>any(),
                org.mockito.ArgumentMatchers.<String>anyList(),
                any(Object[].class)
        )).thenReturn(0L);
        VerificationCodeService service = new VerificationCodeService(redis, properties("s".repeat(32)));

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.issue("user@example.test", VerificationPurpose.REGISTRATION, "127.0.0.1")
        );

        assertEquals(ErrorCode.RATE_LIMITED, exception.getErrorCode());
    }

    private IdentityProperties properties(String secret) {
        return new IdentityProperties(
                new IdentityProperties.Session("TOS_SESSION", true, "Lax", "/",
                        Duration.ofHours(8), Duration.ofDays(7), Duration.ofDays(30)),
                new IdentityProperties.Login(5, Duration.ofMinutes(15), Duration.ofMinutes(5), 100, 20),
                new IdentityProperties.Cors(List.of("http://127.0.0.1:5174")),
                new IdentityProperties.Bootstrap("", "", "", ""),
                new IdentityProperties.Gateway(""),
                new IdentityProperties.Navigation(
                        "https://tos.example.test/", "https://cloud.example.test/", false, false, false
                ),
                new IdentityProperties.Registration(true),
                new IdentityProperties.Verification(
                        secret, 6, Duration.ofMinutes(10), Duration.ofMinutes(1), 5,
                        Duration.ofMinutes(10), 10, Duration.ofMinutes(1), 100
                ),
                new IdentityProperties.Mail("noreply@example.test", "[TOS]")
        );
    }
}
