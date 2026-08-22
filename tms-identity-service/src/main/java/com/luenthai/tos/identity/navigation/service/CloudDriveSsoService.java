package com.luenthai.tos.identity.navigation.service;

import com.luenthai.tos.identity.common.config.CloudDriveSsoProperties;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.navigation.dto.CloudDriveSsoClaims;
import com.luenthai.tos.identity.profile.service.ProfileAvatarContent;
import com.luenthai.tos.identity.profile.service.ProfileAvatarService;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.util.UriComponentsBuilder;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

/**
 * 签发并原子兑换 TOS 到共享云盘的短时一次性票据。
 */
@Service
public class CloudDriveSsoService {

    private static final int TICKET_BYTES = 32;
    private static final Duration MAXIMUM_TICKET_TTL = Duration.ofMinutes(5);
    private static final String KEY_PREFIX = "tos:identity:cloud-drive-sso:";
    private static final String FALLBACK_SECRET_CONTEXT = "tos-cloud-sso-service";
    private static final DefaultRedisScript<String> CONSUME_SCRIPT = new DefaultRedisScript<>("""
            local value = redis.call('GET', KEYS[1])
            if value then redis.call('DEL', KEYS[1]) end
            return value
            """, String.class);

    private final StringRedisTemplate redisTemplate;
    private final ObjectMapper objectMapper;
    private final UserQueryService userQueryService;
    private final ProfileAvatarService profileAvatarService;
    private final IdentityProperties identityProperties;
    private final CloudDriveSsoProperties ssoProperties;
    private final SecureRandom secureRandom = new SecureRandom();

    public CloudDriveSsoService(
            StringRedisTemplate redisTemplate,
            ObjectMapper objectMapper,
            UserQueryService userQueryService,
            ProfileAvatarService profileAvatarService,
            IdentityProperties identityProperties,
            CloudDriveSsoProperties ssoProperties
    ) {
        this.redisTemplate = redisTemplate;
        this.objectMapper = objectMapper;
        this.userQueryService = userQueryService;
        this.profileAvatarService = profileAvatarService;
        this.identityProperties = identityProperties;
        this.ssoProperties = ssoProperties;
    }

    /**
     * 为当前已授权用户签发浏览器跳转地址；Redis 只保存票据摘要对应的最小身份声明。
     *
     * @param principal 当前 TOS 身份
     * @return 包含短时一次性票据的共享云盘地址
     */
    public String issueNavigationUrl(IdentityPrincipal principal) {
        validateConfiguration();
        UserResponse user = userQueryService.requireUser(principal.userId());
        String email = trimToNull(user.email());
        if (email == null) {
            throw new BusinessException(
                    HttpStatus.CONFLICT,
                    ErrorCode.CLOUD_DRIVE_SSO_UNAVAILABLE,
                    "当前账号未配置企业邮箱，无法进入共享云盘"
            );
        }

        String displayName = trimToNull(user.displayName());
        CloudDriveSsoClaims claims = new CloudDriveSsoClaims(
                principal.userId(),
                email,
                displayName == null ? principal.username() : displayName
        );
        String ticket = randomTicket();
        try {
            redisTemplate.opsForValue().set(
                    ticketKey(ticket),
                    objectMapper.writeValueAsString(claims),
                    ssoProperties.ticketTtl()
            );
        } catch (DataAccessException | JacksonException exception) {
            throw unavailable();
        }

        String baseUrl = identityProperties.navigation().cloudDriveUrl().trim();
        java.net.URI cloudDriveUri = java.net.URI.create(baseUrl);
        String cloudDrivePath = cloudDriveUri.getPath().replaceAll("/+$", "");
        String callbackPath = cloudDrivePath + "-sso";
        return UriComponentsBuilder.fromUriString(baseUrl)
                .replacePath(callbackPath)
                .replaceQuery(null)
                .fragment(null)
                .queryParam("code", ticket)
                .build()
                .toUriString();
    }

    /**
     * 校验桥接服务身份并原子消费票据；无论过期或重放均返回同一错误。
     *
     * @param suppliedSecret 桥接服务提交的共享秘密
     * @param ticket 一次性票据
     * @return 最小身份声明
     */
    public CloudDriveSsoClaims exchange(String suppliedSecret, String ticket) {
        validateConfiguration();
        requireServiceSecret(suppliedSecret);
        if (ticket == null || !ticket.matches("[A-Za-z0-9_-]{43}")) {
            throw invalidTicket();
        }

        try {
            String serialized = redisTemplate.execute(CONSUME_SCRIPT, List.of(ticketKey(ticket)));
            if (serialized == null || serialized.isBlank()) {
                throw invalidTicket();
            }
            return objectMapper.readValue(serialized, CloudDriveSsoClaims.class);
        } catch (BusinessException exception) {
            throw exception;
        } catch (DataAccessException | JacksonException exception) {
            throw unavailable();
        }
    }

    /**
     * 供受信任 SSO bridge 按票据中的稳定用户 ID 读取 TOS 头像。
     *
     * @param suppliedSecret 共享云盘桥接服务秘密
     * @param subject 已从一次性票据兑换得到的 TOS 用户 ID
     * @return 私有头像内容，不包含 MinIO 地址或凭据
     */
    public ProfileAvatarContent loadAvatar(String suppliedSecret, String subject) {
        validateConfiguration();
        requireServiceSecret(suppliedSecret);
        String userId = trimToNull(subject);
        if (userId == null || userId.length() > 64 || !userId.matches("[A-Za-z0-9-]+")) {
            throw invalidTicket();
        }
        return profileAvatarService.loadByUserId(userId);
    }

    /** 复用共享云盘 bridge 的常量时间服务鉴权，不向控制器暴露密钥细节。 */
    public void authenticateBridge(String suppliedSecret) {
        validateConfiguration();
        requireServiceSecret(suppliedSecret);
    }

    private void requireServiceSecret(String suppliedSecret) {
        byte[] expected = effectiveServiceSecret().getBytes(StandardCharsets.UTF_8);
        byte[] supplied = String.valueOf(suppliedSecret == null ? "" : suppliedSecret)
                .getBytes(StandardCharsets.UTF_8);
        if (!MessageDigest.isEqual(expected, supplied)) {
            throw new BusinessException(
                    HttpStatus.FORBIDDEN,
                    ErrorCode.CLOUD_DRIVE_SSO_AUTH_FAILED,
                    "共享云盘桥接服务鉴权失败"
            );
        }
    }

    private void validateConfiguration() {
        String secret = effectiveServiceSecret();
        Duration ttl = ssoProperties.ticketTtl();
        if (secret == null || secret.length() < 32 || ttl == null || ttl.isZero() || ttl.isNegative()
                || ttl.compareTo(MAXIMUM_TICKET_TTL) > 0) {
            throw unavailable();
        }
    }

    private String effectiveServiceSecret() {
        String dedicated = ssoProperties.secret();
        if (dedicated != null && dedicated.length() >= 32) {
            return dedicated;
        }
        String gatewaySecret = identityProperties.gateway() == null ? null : identityProperties.gateway().secret();
        if (gatewaySecret == null || gatewaySecret.length() < 32) {
            return "";
        }
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(gatewaySecret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(
                    mac.doFinal(FALLBACK_SECRET_CONTEXT.getBytes(StandardCharsets.UTF_8))
            );
        } catch (GeneralSecurityException exception) {
            throw new IllegalStateException("HmacSHA256 is unavailable", exception);
        }
    }

    private String randomTicket() {
        byte[] bytes = new byte[TICKET_BYTES];
        secureRandom.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private String ticketKey(String ticket) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return KEY_PREFIX + HexFormat.of().formatHex(digest.digest(ticket.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private String trimToNull(String value) {
        String normalized = value == null ? "" : value.trim();
        return normalized.isEmpty() ? null : normalized;
    }

    private BusinessException invalidTicket() {
        return new BusinessException(
                HttpStatus.UNAUTHORIZED,
                ErrorCode.CLOUD_DRIVE_SSO_TICKET_INVALID,
                "共享云盘登录票据无效或已过期，请从 TOS 重新进入"
        );
    }

    private BusinessException unavailable() {
        return new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE,
                ErrorCode.CLOUD_DRIVE_SSO_UNAVAILABLE,
                "共享云盘单点登录暂时不可用，请稍后重试"
        );
    }
}
