package com.luenthai.tos.identity.auth.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.auth.dto.CodeAcceptedResponse;
import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.user.service.UserCommandService;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

/**
 * 注册与找回密码发送接口的防枚举编排测试。
 */
class OnboardingServiceTest {

    private VerificationCodeService codes;
    private VerificationDeliveryService delivery;
    private UserQueryService users;
    private OnboardingService service;

    @BeforeEach
    void setUp() {
        codes = mock(VerificationCodeService.class);
        delivery = mock(VerificationDeliveryService.class);
        users = mock(UserQueryService.class);
        service = new OnboardingService(
                properties(), codes, delivery, users, mock(UserCommandService.class)
        );
    }

    @Test
    void registeredAndUnregisteredRegistrationRequestsShareResponseShape() {
        when(users.isEmailRegistered("used@example.test")).thenReturn(true);
        when(users.isEmailRegistered("new@example.test")).thenReturn(false);
        when(codes.issue("new@example.test", VerificationPurpose.REGISTRATION, "127.0.0.1"))
                .thenReturn("123456");

        CodeAcceptedResponse used = service.requestRegistrationCode("used@example.test", audit());
        CodeAcceptedResponse fresh = service.requestRegistrationCode("new@example.test", audit());

        assertEquals(used, fresh);
        verify(codes).reserveWithoutDelivering(
                "used@example.test", VerificationPurpose.REGISTRATION, "127.0.0.1"
        );
        verify(delivery, never()).enqueue(
                org.mockito.ArgumentMatchers.eq("used@example.test"),
                org.mockito.ArgumentMatchers.eq(VerificationPurpose.REGISTRATION),
                org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.any()
        );
        verify(delivery).enqueue("new@example.test", VerificationPurpose.REGISTRATION, "123456", audit());
    }

    @Test
    void missingPasswordResetAccountStillUsesRateLimitPath() {
        when(users.isActiveEmail("missing@example.test")).thenReturn(false);

        CodeAcceptedResponse response = service.requestPasswordResetCode("missing@example.test", audit());

        assertEquals(new CodeAcceptedResponse(true, 60), response);
        verify(codes).reserveWithoutDelivering(
                "missing@example.test", VerificationPurpose.PASSWORD_RESET, "127.0.0.1"
        );
        verify(delivery, never()).enqueue(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.any()
        );
    }

    @Test
    void smtpFailureRemainsInternalAndEligibleRequestStillReturnsAccepted() {
        VerificationMailService mail = mock(VerificationMailService.class);
        org.mockito.Mockito.doThrow(new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.VERIFICATION_UNAVAILABLE, "test-only SMTP failure"
        )).when(mail).send("new@example.test", VerificationPurpose.REGISTRATION, "123456");
        VerificationDeliveryService synchronousDelivery = new VerificationDeliveryService(
                Runnable::run, mail, codes, mock(AuditService.class)
        );
        OnboardingService synchronousService = new OnboardingService(
                properties(), codes, synchronousDelivery, users, mock(UserCommandService.class)
        );
        when(users.isEmailRegistered("new@example.test")).thenReturn(false);
        when(codes.issue("new@example.test", VerificationPurpose.REGISTRATION, "127.0.0.1"))
                .thenReturn("123456");

        CodeAcceptedResponse response = synchronousService.requestRegistrationCode("new@example.test", audit());

        assertEquals(new CodeAcceptedResponse(true, 60), response);
        verify(codes).cancel("new@example.test", VerificationPurpose.REGISTRATION);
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
