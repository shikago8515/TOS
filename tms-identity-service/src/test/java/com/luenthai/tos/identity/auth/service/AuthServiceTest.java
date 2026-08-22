package com.luenthai.tos.identity.auth.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.auth.dto.CodeAcceptedResponse;
import com.luenthai.tos.identity.auth.dto.LoginResponse;
import com.luenthai.tos.identity.auth.model.IssuedSession;
import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcAccountService;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcIdentity;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.AuthenticatedUser;
import com.luenthai.tos.identity.user.service.UserAuthenticationService;
import com.luenthai.tos.identity.user.service.UserCommandService;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

/**
 * 当前账号改密验证码与会话轮换编排测试。
 */
class AuthServiceTest {

    private UserAuthenticationService authenticationService;
    private UserCommandService userCommandService;
    private UserQueryService userQueryService;
    private SessionService sessionService;
    private VerificationCodeService verificationCodeService;
    private VerificationDeliveryService verificationDeliveryService;
    private EnterpriseOidcAccountService enterpriseOidcAccountService;
    private AuthService service;

    @BeforeEach
    void setUp() {
        authenticationService = mock(UserAuthenticationService.class);
        userCommandService = mock(UserCommandService.class);
        userQueryService = mock(UserQueryService.class);
        sessionService = mock(SessionService.class);
        verificationCodeService = mock(VerificationCodeService.class);
        verificationDeliveryService = mock(VerificationDeliveryService.class);
        enterpriseOidcAccountService = mock(EnterpriseOidcAccountService.class);
        service = new AuthService(
                authenticationService, userCommandService, userQueryService, sessionService,
                verificationCodeService, verificationDeliveryService,
                enterpriseOidcAccountService, properties()
        );
    }

    @Test
    void emailLoginCodeUsesActiveAccountAndDedicatedPurpose() {
        when(userQueryService.isActiveEmail("verified@example.test")).thenReturn(true);
        when(verificationCodeService.issue(
                "verified@example.test", VerificationPurpose.LOGIN, "127.0.0.1"
        )).thenReturn("123456");

        CodeAcceptedResponse response = service.requestEmailLoginCode(
                " VERIFIED@EXAMPLE.TEST ", audit()
        );

        assertEquals(new CodeAcceptedResponse(true, 60), response);
        verify(verificationDeliveryService).enqueue(
                "verified@example.test", VerificationPurpose.LOGIN, "123456", audit()
        );
    }

    @Test
    void emailLoginCodeKeepsInactiveAccountsIndistinguishable() {
        when(userQueryService.isActiveEmail("missing@example.test")).thenReturn(false);

        CodeAcceptedResponse response = service.requestEmailLoginCode("missing@example.test", audit());

        assertEquals(new CodeAcceptedResponse(true, 60), response);
        verify(verificationCodeService).reserveWithoutDelivering(
                "missing@example.test", VerificationPurpose.LOGIN, "127.0.0.1"
        );
        verify(verificationDeliveryService, never()).enqueue(
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.any()
        );
    }

    @Test
    void emailCodeLoginConsumesCodeBeforeIssuingSession() {
        UserResponse user = user(false);
        when(authenticationService.authenticateVerifiedEmail("verified@example.test", audit()))
                .thenReturn(new AuthenticatedUser("user-1"));
        when(sessionService.create("user-1", true, "BROWSER", audit()))
                .thenReturn(new IssuedSession("session-token", Instant.parse("2026-08-11T10:00:00Z")));
        when(userQueryService.requireUser("user-1")).thenReturn(user);

        LoginResponse response = service.loginWithEmailCode(
                "VERIFIED@EXAMPLE.TEST", "123456", true, "BROWSER", audit()
        );

        assertEquals(user, response.user());
        InOrder order = inOrder(verificationCodeService, authenticationService, sessionService);
        order.verify(verificationCodeService).verifyAndConsume(
                "verified@example.test", VerificationPurpose.LOGIN, "123456"
        );
        order.verify(authenticationService).authenticateVerifiedEmail("verified@example.test", audit());
        order.verify(sessionService).create("user-1", true, "BROWSER", audit());
    }

    @Test
    void passwordChangeCodeUsesAuthenticatedUsersStoredEmail() {
        IdentityPrincipal principal = principal(false);
        when(userQueryService.requireUser("user-1")).thenReturn(user(false));
        when(verificationCodeService.issue(
                "verified@example.test", VerificationPurpose.PASSWORD_CHANGE, "127.0.0.1"
        )).thenReturn("123456");

        CodeAcceptedResponse response = service.requestPasswordChangeCode(principal, audit());

        assertEquals(new CodeAcceptedResponse(true, 60), response);
        verify(verificationDeliveryService).enqueue(
                "verified@example.test", VerificationPurpose.PASSWORD_CHANGE, "123456", audit()
        );
    }

    @Test
    void regularPasswordChangeConsumesEmailCodeBeforeUpdatingCredential() {
        IdentityPrincipal principal = principal(false);
        UserResponse user = user(false);
        when(userQueryService.requireUser("user-1")).thenReturn(user);
        when(sessionService.create("user-1", false, "BROWSER", audit()))
                .thenReturn(new IssuedSession("session-token", Instant.parse("2026-08-11T10:00:00Z")));

        LoginResponse response = service.changePassword(
                principal, "CurrentPassw0rd!", "ReplacementPassw0rd!", "123456",
                false, "BROWSER", audit()
        );

        assertEquals(user, response.user());
        InOrder order = inOrder(verificationCodeService, userCommandService);
        order.verify(verificationCodeService).verifyAndConsume(
                "verified@example.test", VerificationPurpose.PASSWORD_CHANGE, "123456"
        );
        order.verify(userCommandService).changeOwnPassword(
                "user-1", "CurrentPassw0rd!", "ReplacementPassw0rd!", audit()
        );
    }

    @Test
    void firstLoginForcedChangeDoesNotDependOnEmailDelivery() {
        IdentityPrincipal principal = principal(true);
        UserResponse user = user(false);
        when(userQueryService.requireUser("user-1")).thenReturn(user);
        when(sessionService.create("user-1", false, "BROWSER", audit()))
                .thenReturn(new IssuedSession("session-token", Instant.parse("2026-08-11T10:00:00Z")));

        service.changePassword(
                principal, "TemporaryPassw0rd!", "ReplacementPassw0rd!", null,
                false, "BROWSER", audit()
        );

        verify(verificationCodeService, never()).verifyAndConsume(
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.any()
        );
        verify(userCommandService).changeOwnPassword(
                "user-1", "TemporaryPassw0rd!", "ReplacementPassw0rd!", audit()
        );
    }

    @Test
    void oidcLoginIssuesAServerMarkedBrowserSession() {
        EnterpriseOidcIdentity identity = new EnterpriseOidcIdentity(
                "https://idp.example.test", "stable-subject", "verified@example.test"
        );
        UserResponse user = user(true);
        when(enterpriseOidcAccountService.authenticate(identity, audit()))
                .thenReturn(new AuthenticatedUser("user-1"));
        when(sessionService.create("user-1", false, "OIDC_BROWSER", audit()))
                .thenReturn(new IssuedSession("session-token", Instant.parse("2026-08-11T10:00:00Z")));
        when(userQueryService.requireUser("user-1")).thenReturn(user);

        LoginResponse response = service.loginWithOidc(identity, audit());

        assertEquals(user, response.user());
        verify(sessionService).create("user-1", false, "OIDC_BROWSER", audit());
    }

    private IdentityPrincipal principal(boolean mustChangePassword) {
        return new IdentityPrincipal(
                "user-1", "verified.user", "tenant-1", "HEADQUARTERS",
                List.of("PLATFORM_ADMIN"), List.of("tos.portal.use"), mustChangePassword
        );
    }

    private UserResponse user(boolean mustChangePassword) {
        return new UserResponse(
                "user-1", "verified.user", "verified@example.test", "Verified User",
                "tenant-1", "Headquarters", "HEADQUARTERS", List.of("PLATFORM_ADMIN"),
                List.of("tos.portal.use"), List.of(), mustChangePassword, "ACTIVE", true,
                null, null, Instant.parse("2026-08-01T00:00:00Z"), 1
        );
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
                new IdentityProperties.Registration(true),
                new IdentityProperties.Verification(
                        "s".repeat(32), 6, Duration.ofMinutes(10), Duration.ofMinutes(1), 5,
                        Duration.ofMinutes(10), 10, Duration.ofMinutes(1), 100
                ),
                new IdentityProperties.Mail("noreply@example.test", "[TOS]")
        );
    }
}
