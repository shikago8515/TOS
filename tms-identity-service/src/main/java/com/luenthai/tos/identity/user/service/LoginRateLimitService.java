package com.luenthai.tos.identity.user.service;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Service;

/**
 * 登录入口 Redis 速率限制服务；Redis 故障时只降级限流，不绕过 MySQL 账号锁定与密码校验。
 */
@Service
public class LoginRateLimitService {

    private static final Logger LOGGER = LoggerFactory.getLogger(LoginRateLimitService.class);
    private static final Duration DEFAULT_WINDOW = Duration.ofMinutes(5);
    private static final int DEFAULT_IP_LIMIT = 100;
    private static final int DEFAULT_IDENTIFIER_LIMIT = 20;
    private static final int FALLBACK_MAXIMUM_KEYS = 4096;
    private static final long REDIS_RETRY_NANOS = Duration.ofSeconds(10).toNanos();
    private static final DefaultRedisScript<Long> RATE_SCRIPT = new DefaultRedisScript<>("""
            local ipCount = redis.call('INCR', KEYS[1])
            if ipCount == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
            local identifierCount = redis.call('INCR', KEYS[2])
            if identifierCount == 1 then redis.call('PEXPIRE', KEYS[2], ARGV[1]) end
            if ipCount > tonumber(ARGV[2]) or identifierCount > tonumber(ARGV[3]) then return 0 end
            return 1
            """, Long.class);

    private final StringRedisTemplate redisTemplate;
    private final IdentityProperties properties;
    private final AtomicBoolean redisFailureLogged = new AtomicBoolean();
    private final Map<String, WindowCounter> fallbackCounters = new LinkedHashMap<>(128, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, WindowCounter> eldest) {
            return size() > FALLBACK_MAXIMUM_KEYS;
        }
    };
    private volatile long redisUnavailableUntilNanos;

    public LoginRateLimitService(StringRedisTemplate redisTemplate, IdentityProperties properties) {
        this.redisTemplate = redisTemplate;
        this.properties = properties;
    }

    /**
     * 同时计算可信来源地址和规范化登录标识的窗口计数。
     *
     * @param sourceIp HTTP 边缘读取的远端地址
     * @param loginIdentifier 用户提交的登录标识
     * @return 未超过 Redis 或有界进程内降级窗口限制时返回 true
     */
    public boolean allow(String sourceIp, String loginIdentifier) {
        IdentityProperties.Login configuration = properties.login();
        Duration window = positive(configuration.rateWindow(), DEFAULT_WINDOW);
        int ipLimit = positive(configuration.ipMaximumRequests(), DEFAULT_IP_LIMIT);
        int identifierLimit = positive(configuration.identifierMaximumRequests(), DEFAULT_IDENTIFIER_LIMIT);
        List<String> keys = List.of(
                "tos:identity:login-rate:ip:" + sha256(normalize(sourceIp)),
                "tos:identity:login-rate:identifier:" + sha256(normalize(loginIdentifier))
        );
        if (System.nanoTime() < redisUnavailableUntilNanos) {
            return fallbackAllowed(keys, window, ipLimit, identifierLimit);
        }
        try {
            Long result = redisTemplate.execute(
                    RATE_SCRIPT,
                    keys,
                    Long.toString(window.toMillis()),
                    Integer.toString(ipLimit),
                    Integer.toString(identifierLimit)
            );
            if (result == null) {
                return redisUnavailable(keys, window, ipLimit, identifierLimit);
            }
            redisFailureLogged.set(false);
            return result == 1L;
        } catch (DataAccessException exception) {
            return redisUnavailable(keys, window, ipLimit, identifierLimit);
        }
    }

    private boolean redisUnavailable(
            List<String> keys,
            Duration window,
            int ipLimit,
            int identifierLimit
    ) {
        redisUnavailableUntilNanos = System.nanoTime() + REDIS_RETRY_NANOS;
        if (redisFailureLogged.compareAndSet(false, true)) {
            LOGGER.warn("登录 Redis 限流暂时不可用，启用有界进程内限流并保留 MySQL 账号锁定保护");
        }
        return fallbackAllowed(keys, window, ipLimit, identifierLimit);
    }

    private synchronized boolean fallbackAllowed(
            List<String> keys,
            Duration window,
            int ipLimit,
            int identifierLimit
    ) {
        long now = System.currentTimeMillis();
        long windowMillis = window.toMillis();
        boolean ipAllowed = incrementFallback(keys.get(0), now, windowMillis, ipLimit);
        boolean identifierAllowed = incrementFallback(keys.get(1), now, windowMillis, identifierLimit);
        return ipAllowed && identifierAllowed;
    }

    private boolean incrementFallback(String key, long now, long windowMillis, int limit) {
        WindowCounter current = fallbackCounters.get(key);
        if (current == null || current.expiresAtMillis() <= now) {
            fallbackCounters.put(key, new WindowCounter(1, now + windowMillis));
            return true;
        }
        WindowCounter updated = new WindowCounter(current.count() + 1, current.expiresAtMillis());
        fallbackCounters.put(key, updated);
        return updated.count() <= limit;
    }

    private Duration positive(Duration configured, Duration fallback) {
        return configured == null || configured.isZero() || configured.isNegative() ? fallback : configured;
    }

    private int positive(int configured, int fallback) {
        return configured > 0 ? configured : fallback;
    }

    private String normalize(String value) {
        String normalized = value == null ? "unknown" : value.trim().toLowerCase(Locale.ROOT);
        return normalized.isBlank() ? "unknown" : normalized;
    }

    private String sha256(String value) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private record WindowCounter(int count, long expiresAtMillis) {
    }
}
