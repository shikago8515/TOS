package com.luenthai.tos.identity.user.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.service.PasswordPolicy;
import com.luenthai.tos.identity.user.mapper.UserMapper;
import com.luenthai.tos.identity.user.model.UserRecord;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * 不存在或格式无效用户名仍执行 fake 密码摘要校验测试。
 */
class UserAuthenticationServiceTest {

    private UserMapper userMapper;
    private PasswordEncoder passwordEncoder;
    private LoginRateLimitService rateLimiter;
    private AuditService auditService;
    private UserAuthenticationService service;

    @BeforeEach
    void setUp() {
        userMapper = mock(UserMapper.class);
        passwordEncoder = mock(PasswordEncoder.class);
        rateLimiter = mock(LoginRateLimitService.class);
        auditService = mock(AuditService.class);
        when(rateLimiter.allow(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()))
                .thenReturn(true);
        when(passwordEncoder.encode("not-a-real-user-password-6c5a2e89")).thenReturn("{bcrypt}fake-hash");
        UserCredentialTransactionService credentialTransactionService = new UserCredentialTransactionService(
                userMapper, passwordEncoder, properties(), auditService
        );
        service = new UserAuthenticationService(
                rateLimiter, new PasswordPolicy(), credentialTransactionService
        );
    }

    @Test
    void missingUserPerformsFakeHashAndReturnsGenericError() {
        when(userMapper.selectByUsernameForUpdate("missing.user")).thenReturn(null);

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.authenticate("missing.user", "wrong-password", audit())
        );

        verify(passwordEncoder).matches("wrong-password", "{bcrypt}fake-hash");
        assertEquals(ErrorCode.INVALID_CREDENTIALS, exception.getErrorCode());
    }

    @Test
    void malformedUsernameAlsoPerformsFakeHash() {
        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.authenticate("?", "wrong-password", audit())
        );

        verify(passwordEncoder).matches("wrong-password", "{bcrypt}fake-hash");
        assertEquals(ErrorCode.INVALID_CREDENTIALS, exception.getErrorCode());
    }

    @Test
    void emailIdentifierUsesNormalizedEmailLookupAndFakeHashWhenMissing() {
        when(userMapper.selectByEmailForUpdate("admin@dg.luenthai.com")).thenReturn(null);

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.authenticate("ADMIN@DG.LUENTHAI.COM", "wrong-password", audit())
        );

        verify(userMapper).selectByEmailForUpdate("admin@dg.luenthai.com");
        verify(rateLimiter).allow("127.0.0.1", "admin@dg.luenthai.com");
        verify(passwordEncoder).matches("wrong-password", "{bcrypt}fake-hash");
        assertEquals(ErrorCode.INVALID_CREDENTIALS, exception.getErrorCode());
    }

    @Test
    void redisRateRejectionUsesCheapUniformUnauthorizedResponse() {
        when(rateLimiter.allow("127.0.0.1", "admin@dg.luenthai.com")).thenReturn(false);
        clearInvocations(passwordEncoder);

        BusinessException exception = null;
        for (int attempt = 0; attempt < 3; attempt++) {
            exception = assertThrows(
                    BusinessException.class,
                    () -> service.authenticate(" ADMIN@DG.LUENTHAI.COM ", "wrong-password", audit())
            );
        }

        assertEquals(HttpStatus.UNAUTHORIZED, exception.getStatus());
        assertEquals(ErrorCode.INVALID_CREDENTIALS, exception.getErrorCode());
        verifyNoInteractions(userMapper, auditService);
        verify(passwordEncoder, never()).matches(
                org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()
        );
    }

    @Test
    void lockedAndDisabledAccountsUseSameExternalUnauthorizedError() {
        UserRecord locked = activeUser("locked-user");
        locked.setLockedUntil(Instant.now().plusSeconds(300));
        when(userMapper.selectByUsernameForUpdate("locked-user")).thenReturn(locked);
        when(passwordEncoder.matches("correct-password", locked.getPasswordHash())).thenReturn(true);

        BusinessException lockedResult = assertThrows(
                BusinessException.class,
                () -> service.authenticate("locked-user", "correct-password", audit())
        );

        UserRecord disabled = activeUser("disabled-user");
        disabled.setEnabled(false);
        when(userMapper.selectByUsernameForUpdate("disabled-user")).thenReturn(disabled);
        when(passwordEncoder.matches("correct-password", disabled.getPasswordHash())).thenReturn(true);
        BusinessException disabledResult = assertThrows(
                BusinessException.class,
                () -> service.authenticate("disabled-user", "correct-password", audit())
        );

        assertEquals(HttpStatus.UNAUTHORIZED, lockedResult.getStatus());
        assertEquals(HttpStatus.UNAUTHORIZED, disabledResult.getStatus());
        assertEquals(ErrorCode.INVALID_CREDENTIALS, lockedResult.getErrorCode());
        assertEquals(ErrorCode.INVALID_CREDENTIALS, disabledResult.getErrorCode());
        assertEquals("用户名或密码错误", lockedResult.getMessage());
        assertEquals(lockedResult.getMessage(), disabledResult.getMessage());
    }

    @Test
    void verifiedEmailLoginUpdatesLastLoginWithoutCheckingPassword() {
        UserRecord user = activeUser("email-user");
        when(userMapper.selectByEmailForUpdate("email-user@example.test")).thenReturn(user);

        AuthenticatedUser authenticated = service.authenticateVerifiedEmail(
                " EMAIL-USER@EXAMPLE.TEST ", audit()
        );

        assertEquals("email-user", authenticated.userId());
        verify(rateLimiter).allow("127.0.0.1", "email-user@example.test");
        verify(userMapper).updateLoginSuccess(
                org.mockito.ArgumentMatchers.eq("email-user"),
                org.mockito.ArgumentMatchers.any(Instant.class)
        );
        verify(passwordEncoder, never()).matches(
                org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()
        );
    }

    @Test
    void verifiedEmailLoginStillRejectsDisabledAccountGenerically() {
        UserRecord disabled = activeUser("disabled-email-user");
        disabled.setEnabled(false);
        when(userMapper.selectByEmailForUpdate("disabled-email-user@example.test")).thenReturn(disabled);

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.authenticateVerifiedEmail("disabled-email-user@example.test", audit())
        );

        assertEquals(HttpStatus.UNAUTHORIZED, exception.getStatus());
        assertEquals(ErrorCode.INVALID_CREDENTIALS, exception.getErrorCode());
        assertEquals("邮箱或验证码错误", exception.getMessage());
        verify(userMapper, never()).updateLoginSuccess(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.any()
        );
    }

    private UserRecord activeUser(String username) {
        UserRecord user = new UserRecord();
        user.setUserId(username);
        user.setUsername(username);
        user.setEmail(username + "@example.test");
        user.setPasswordHash("{bcrypt}real-hash");
        user.setEnabled(true);
        user.setUserStatus("ACTIVE");
        return user;
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "trace");
    }

    private IdentityProperties properties() {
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
                new IdentityProperties.Registration(false),
                new IdentityProperties.Verification(
                        "s".repeat(32), 6, Duration.ofMinutes(10), Duration.ofMinutes(1), 5,
                        Duration.ofMinutes(10), 10, Duration.ofMinutes(1), 100
                ),
                new IdentityProperties.Mail("noreply@example.test", "[TOS]")
        );
    }
}
