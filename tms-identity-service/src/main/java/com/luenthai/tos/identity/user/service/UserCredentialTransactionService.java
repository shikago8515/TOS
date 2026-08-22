package com.luenthai.tos.identity.user.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.UserStatus;
import com.luenthai.tos.identity.user.mapper.UserMapper;
import com.luenthai.tos.identity.user.model.UserRecord;
import java.time.Instant;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 登录凭据 MySQL 短事务，负责账号锁、失败计数和不可回滚安全审计。
 */
@Service
public class UserCredentialTransactionService {

    private final UserMapper userMapper;
    private final PasswordEncoder passwordEncoder;
    private final IdentityProperties properties;
    private final AuditService auditService;
    private final String fakePasswordHash;

    public UserCredentialTransactionService(
            UserMapper userMapper,
            PasswordEncoder passwordEncoder,
            IdentityProperties properties,
            AuditService auditService
    ) {
        this.userMapper = userMapper;
        this.passwordEncoder = passwordEncoder;
        this.properties = properties;
        this.auditService = auditService;
        this.fakePasswordHash = passwordEncoder.encode("not-a-real-user-password-6c5a2e89");
    }

    /**
     * 锁定真实或可能不存在的账号并执行统一凭据校验。
     */
    @Transactional(noRollbackFor = BusinessException.class, timeout = 10)
    public AuthenticatedUser authenticate(
            String canonicalIdentifier,
            boolean emailLogin,
            String verificationPassword,
            AuditContext context
    ) {
        UserRecord user = emailLogin
                ? userMapper.selectByEmailForUpdate(canonicalIdentifier)
                : userMapper.selectByUsernameForUpdate(canonicalIdentifier);
        if (user == null) {
            passwordEncoder.matches(verificationPassword, fakePasswordHash);
            auditService.append(null, canonicalIdentifier, null,
                    "LOGIN_FAILED", "USER", null, "INVALID_CREDENTIALS", context);
            throw invalidCredentials();
        }
        Instant now = Instant.now();
        boolean passwordMatches = passwordEncoder.matches(verificationPassword, user.getPasswordHash());
        if (user.getLockedUntil() != null && user.getLockedUntil().isAfter(now)) {
            auditService.append(user.getUserId(), user.getUsername(), user.getTenantId(),
                    "LOGIN_BLOCKED", "USER", user.getUserId(), "ACCOUNT_LOCKED", context);
            throw invalidCredentials();
        }
        if (!passwordMatches) {
            int failures = user.getFailedLoginAttempts() + 1;
            Instant lockedUntil = failures >= properties.login().maximumFailures()
                    ? now.plus(properties.login().lockDuration())
                    : null;
            userMapper.updateLoginFailure(user.getUserId(), failures, lockedUntil);
            auditService.append(user.getUserId(), user.getUsername(), user.getTenantId(),
                    "LOGIN_FAILED", "USER", user.getUserId(),
                    lockedUntil == null ? "INVALID_CREDENTIALS" : "ACCOUNT_LOCKED", context);
            throw invalidCredentials();
        }
        if (!user.isEnabled() || !UserStatus.ACTIVE.name().equals(user.getUserStatus())) {
            auditService.append(user.getUserId(), user.getUsername(), user.getTenantId(),
                    "LOGIN_BLOCKED", "USER", user.getUserId(), "ACCOUNT_DISABLED", context);
            throw invalidCredentials();
        }
        userMapper.updateLoginSuccess(user.getUserId(), now);
        auditService.append(user.getUserId(), user.getUsername(), user.getTenantId(),
                "LOGIN_SUCCEEDED", "USER", user.getUserId(), "SUCCESS", context);
        return new AuthenticatedUser(user.getUserId());
    }

    /**
     * 对格式非法标识执行相同 fake BCrypt 与审计，不进行用户查询。
     */
    @Transactional(noRollbackFor = BusinessException.class, timeout = 10)
    public AuthenticatedUser authenticateInvalid(String verificationPassword, AuditContext context) {
        passwordEncoder.matches(verificationPassword, fakePasswordHash);
        auditService.append(null, "invalid", null,
                "LOGIN_FAILED", "USER", null, "INVALID_CREDENTIALS", context);
        throw invalidCredentials();
    }

    /**
     * 在验证码已通过原子消费后锁定邮箱账号并完成最终状态校验。
     * 验证码登录不累计密码失败次数，但仍遵守账号锁定、审批和启用状态。
     */
    @Transactional(noRollbackFor = BusinessException.class, timeout = 10)
    public AuthenticatedUser authenticateVerifiedEmail(String canonicalEmail, AuditContext context) {
        UserRecord user = userMapper.selectByEmailForUpdate(canonicalEmail);
        if (user == null) {
            auditService.append(null, canonicalEmail, null,
                    "LOGIN_FAILED", "USER", null, "INVALID_EMAIL_CODE", context);
            throw invalidEmailCodeCredentials();
        }
        Instant now = Instant.now();
        if (user.getLockedUntil() != null && user.getLockedUntil().isAfter(now)) {
            auditService.append(user.getUserId(), user.getUsername(), user.getTenantId(),
                    "LOGIN_BLOCKED", "USER", user.getUserId(), "ACCOUNT_LOCKED", context);
            throw invalidEmailCodeCredentials();
        }
        if (!user.isEnabled() || !UserStatus.ACTIVE.name().equals(user.getUserStatus())) {
            auditService.append(user.getUserId(), user.getUsername(), user.getTenantId(),
                    "LOGIN_BLOCKED", "USER", user.getUserId(), "ACCOUNT_DISABLED", context);
            throw invalidEmailCodeCredentials();
        }
        userMapper.updateLoginSuccess(user.getUserId(), now);
        auditService.append(user.getUserId(), user.getUsername(), user.getTenantId(),
                "LOGIN_SUCCEEDED", "USER", user.getUserId(), "EMAIL_CODE", context);
        return new AuthenticatedUser(user.getUserId());
    }

    /**
     * 锁定并校验已由 OIDC 不可变主体映射出的账号；不接受浏览器提交的用户 ID。
     */
    @Transactional(noRollbackFor = BusinessException.class, timeout = 10)
    public AuthenticatedUser authenticateTrustedExternalIdentity(String userId, AuditContext context) {
        UserRecord user = userMapper.selectByIdForUpdate(userId);
        Instant now = Instant.now();
        if (user == null || !user.isEnabled() || !UserStatus.ACTIVE.name().equals(user.getUserStatus())
                || (user.getLockedUntil() != null && user.getLockedUntil().isAfter(now))) {
            auditService.append(user == null ? null : user.getUserId(),
                    user == null ? "oidc" : user.getUsername(),
                    user == null ? null : user.getTenantId(),
                    "LOGIN_BLOCKED", "USER", userId, "OIDC_ACCOUNT_UNAVAILABLE", context);
            throw invalidCredentials();
        }
        userMapper.updateLoginSuccess(user.getUserId(), now);
        auditService.append(user.getUserId(), user.getUsername(), user.getTenantId(),
                "LOGIN_SUCCEEDED", "USER", user.getUserId(), "OIDC", context);
        return new AuthenticatedUser(user.getUserId());
    }

    static BusinessException invalidCredentials() {
        return new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.INVALID_CREDENTIALS, "用户名或密码错误");
    }

    static BusinessException invalidEmailCodeCredentials() {
        return new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.INVALID_CREDENTIALS, "邮箱或验证码错误");
    }
}
