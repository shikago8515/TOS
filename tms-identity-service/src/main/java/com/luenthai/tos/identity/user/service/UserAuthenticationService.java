package com.luenthai.tos.identity.user.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.service.IdentityNormalizer;
import com.luenthai.tos.identity.common.service.PasswordPolicy;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
import org.springframework.stereotype.Service;

/**
 * 登录入口服务，先在数据库事务外完成标识规范化和双层速率限制。
 */
@Service
public class UserAuthenticationService {

    private final LoginRateLimitService loginRateLimitService;
    private final PasswordPolicy passwordPolicy;
    private final UserCredentialTransactionService credentialTransactionService;

    public UserAuthenticationService(
            LoginRateLimitService loginRateLimitService,
            PasswordPolicy passwordPolicy,
            UserCredentialTransactionService credentialTransactionService
    ) {
        this.loginRateLimitService = loginRateLimitService;
        this.passwordPolicy = passwordPolicy;
        this.credentialTransactionService = credentialTransactionService;
    }

    /**
     * 规范化登录标识并限流；只有通过限流的请求才进入 MySQL 锁定读和安全审计事务。
     *
     * @param usernameValue 用户名或邮箱
     * @param rawPassword 候选密码
     * @param context 可信 HTTP 边缘审计上下文
     * @return 已认证用户引用
     */
    public AuthenticatedUser authenticate(String usernameValue, String rawPassword, AuditContext context) {
        String verificationPassword = passwordPolicy.safeVerificationValue(rawPassword);
        boolean emailLogin = usernameValue != null && usernameValue.contains("@");
        String loginIdentifier;
        try {
            loginIdentifier = emailLogin
                    ? IdentityNormalizer.email(usernameValue)
                    : IdentityNormalizer.username(usernameValue);
        } catch (BusinessException exception) {
            enforceRateLimit("invalid", context);
            return credentialTransactionService.authenticateInvalid(verificationPassword, context);
        }
        enforceRateLimit(loginIdentifier, context);
        return credentialTransactionService.authenticate(
                loginIdentifier, emailLogin, verificationPassword, context
        );
    }

    /**
     * 对已通过邮箱验证码校验的账号执行登录入口限流和数据库最终状态校验。
     *
     * @param emailValue 已规范化或待规范化的企业邮箱
     * @param context 可信 HTTP 边缘审计上下文
     * @return 已认证用户引用
     */
    public AuthenticatedUser authenticateVerifiedEmail(String emailValue, AuditContext context) {
        String canonicalEmail = IdentityNormalizer.email(emailValue);
        enforceRateLimit(canonicalEmail, context);
        return credentialTransactionService.authenticateVerifiedEmail(canonicalEmail, context);
    }

    /** 对已由受信任 OIDC 映射解析出的账号执行数据库最终状态校验。 */
    public AuthenticatedUser authenticateTrustedExternalIdentity(String userId, AuditContext context) {
        return credentialTransactionService.authenticateTrustedExternalIdentity(userId, context);
    }

    private void enforceRateLimit(String canonicalIdentifier, AuditContext context) {
        String sourceIp = context == null ? null : context.sourceIp();
        if (loginRateLimitService.allow(sourceIp, canonicalIdentifier)) {
            return;
        }
        long jitterMillis = ThreadLocalRandom.current().nextLong(5, 11);
        LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(jitterMillis));
        throw UserCredentialTransactionService.invalidCredentials();
    }
}
