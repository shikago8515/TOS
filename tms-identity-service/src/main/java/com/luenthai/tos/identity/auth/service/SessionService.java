package com.luenthai.tos.identity.auth.service;

import com.luenthai.tos.identity.auth.mapper.SessionMapper;
import com.luenthai.tos.identity.auth.model.IssuedSession;
import com.luenthai.tos.identity.auth.model.SessionRecord;
import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 数据库持久化 opaque 会话服务，数据库永不保存可直接使用的原始令牌。
 */
@Service
public class SessionService {

    private static final int TOKEN_BYTES = 32;
    private static final int INSERT_ATTEMPTS = 3;

    private final SessionMapper sessionMapper;
    private final IdentityProperties properties;
    private final SecureRandom secureRandom = new SecureRandom();

    public SessionService(SessionMapper sessionMapper, IdentityProperties properties) {
        this.sessionMapper = sessionMapper;
        this.properties = properties;
    }

    /**
     * 创建普通或记住登录会话；记住时长始终受硬上限约束。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public IssuedSession create(String userId, boolean rememberMe, String clientType, AuditContext context) {
        Duration ttl = rememberMe ? properties.session().rememberTtl() : properties.session().ttl();
        if (rememberMe && ttl.compareTo(properties.session().maximumRememberTtl()) > 0) {
            ttl = properties.session().maximumRememberTtl();
        }
        Instant now = Instant.now();
        Instant expiresAt = now.plus(ttl);
        for (int attempt = 0; attempt < INSERT_ATTEMPTS; attempt++) {
            String rawToken = newToken();
            SessionRecord record = new SessionRecord();
            record.setSessionId(UUID.randomUUID().toString());
            record.setUserId(userId);
            record.setTokenHash(hashToken(rawToken));
            record.setClientType(normalizeClientType(clientType));
            record.setRememberMe(rememberMe);
            record.setSourceIp(clean(context == null ? "" : context.sourceIp(), 64));
            record.setUserAgent(clean(context == null ? "" : context.userAgent(), 255));
            record.setExpiresAt(expiresAt);
            record.setLastSeenAt(now);
            try {
                sessionMapper.insert(record);
                return new IssuedSession(rawToken, expiresAt);
            } catch (DuplicateKeyException ignored) {
                // 256-bit 碰撞几乎不可能；有限重试避免依赖异常细节并保持 fail closed。
            }
        }
        throw new IllegalStateException("Unable to allocate a unique opaque session token");
    }

    /**
     * 通过令牌摘要查询有效会话。
     */
    @Transactional(readOnly = true, timeout = 5)
    public SessionRecord findActive(String rawToken) {
        if (!isPlausibleToken(rawToken)) {
            return null;
        }
        return sessionMapper.selectActiveByTokenHash(hashToken(rawToken), Instant.now());
    }

    /**
     * 幂等撤销当前会话。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 5)
    public void revoke(String rawToken) {
        if (isPlausibleToken(rawToken)) {
            sessionMapper.revokeByTokenHash(hashToken(rawToken), Instant.now());
        }
    }

    /**
     * 立即撤销用户全部会话，用于禁用、改密、重置和审批拒绝。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 5)
    public void revokeAll(String userId) {
        sessionMapper.revokeAllByUserId(userId, Instant.now());
    }

    /**
     * 计算不可逆固定长度摘要，调用方不得记录原始令牌。
     */
    public String hashToken(String rawToken) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(digest.digest(rawToken.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private String newToken() {
        byte[] bytes = new byte[TOKEN_BYTES];
        secureRandom.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private boolean isPlausibleToken(String value) {
        return value != null && value.length() >= 40 && value.length() <= 128;
    }

    private String normalizeClientType(String value) {
        if ("ELECTRON".equalsIgnoreCase(value)) {
            return "ELECTRON";
        }
        if ("OIDC_BROWSER".equals(value)) {
            return "OIDC_BROWSER";
        }
        return "BROWSER";
    }

    private String clean(String value, int maximumLength) {
        String cleaned = String.valueOf(value == null ? "" : value)
                .replaceAll("[\\r\\n\\t\\p{Cntrl}]", " ")
                .trim();
        return cleaned.length() <= maximumLength ? cleaned : cleaned.substring(0, maximumLength);
    }
}
