package com.luenthai.tos.identity.user.service;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;

/**
 * 登录 Redis 故障时的有界进程内限流测试。
 */
class LoginRateLimitServiceTest {

    @Test
    @SuppressWarnings({"unchecked", "rawtypes"})
    void redisFailureFallsBackToBoundedCanonicalIdentifierWindow() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        when(redis.execute(any(RedisScript.class), anyList(), any(Object[].class)))
                .thenThrow(new RedisConnectionFailureException("test-only outage"));
        LoginRateLimitService service = new LoginRateLimitService(redis, properties());

        assertTrue(service.allow("127.0.0.1", " Admin@Example.Test "));
        assertTrue(service.allow("127.0.0.1", "admin@example.test"));
        assertFalse(service.allow("127.0.0.1", "ADMIN@EXAMPLE.TEST"));
    }

    private IdentityProperties properties() {
        return new IdentityProperties(
                new IdentityProperties.Session("TOS_SESSION", true, "Lax", "/",
                        Duration.ofHours(8), Duration.ofDays(7), Duration.ofDays(30)),
                new IdentityProperties.Login(5, Duration.ofMinutes(15), Duration.ofMinutes(5), 10, 2),
                new IdentityProperties.Cors(List.of("https://tos.example.test")),
                new IdentityProperties.Bootstrap("", "", "", ""),
                new IdentityProperties.Gateway(""),
                new IdentityProperties.Navigation(
                        "https://tos.example.test/", "https://cloud.example.test/", false, false, false
                ),
                new IdentityProperties.Registration(false),
                new IdentityProperties.Verification(
                        "s".repeat(32), 6, Duration.ofMinutes(10), Duration.ofMinutes(1), 5,
                        Duration.ofMinutes(10), 10, Duration.ofMinutes(1), 100
                ),
                new IdentityProperties.Mail("noreply@example.test", "[TOS]")
        );
    }
}
