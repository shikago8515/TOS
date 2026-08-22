package com.luenthai.tos.identity.auth.service;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;

/**
 * 验证码异步投递的业务日志与失败清理测试。
 */
class VerificationDeliveryServiceTest {

    private static final String EMAIL = "recipient@example.test";
    private static final String CODE = "654321";

    private final Logger logger = (Logger) LoggerFactory.getLogger(VerificationDeliveryService.class);
    private final ListAppender<ILoggingEvent> appender = new ListAppender<>();

    @BeforeEach
    void attachAppender() {
        appender.start();
        logger.addAppender(appender);
    }

    @AfterEach
    void detachAppender() {
        logger.detachAppender(appender);
        appender.stop();
    }

    @Test
    void successfulDeliveryWritesSafeBusinessLifecycleLogs() {
        VerificationMailService mailService = mock(VerificationMailService.class);
        VerificationDeliveryService service = new VerificationDeliveryService(
                Runnable::run,
                mailService,
                mock(VerificationCodeService.class),
                mock(AuditService.class)
        );

        service.enqueue(EMAIL, VerificationPurpose.PASSWORD_CHANGE, CODE, audit());

        verify(mailService).send(EMAIL, VerificationPurpose.PASSWORD_CHANGE, CODE);
        String output = logOutput();
        assertTrue(output.contains("action=VERIFICATION_EMAIL_ENQUEUE"));
        assertTrue(output.contains("action=VERIFICATION_EMAIL_SEND"));
        assertTrue(output.contains("traceId=test-trace"));
        assertFalse(output.contains(EMAIL));
        assertFalse(output.contains(CODE));
    }

    @Test
    void failedDeliveryLogsFailureAndCancelsIssuedCodeWithoutLeakingSecrets() {
        VerificationMailService mailService = mock(VerificationMailService.class);
        VerificationCodeService codeService = mock(VerificationCodeService.class);
        AuditService auditService = mock(AuditService.class);
        org.mockito.Mockito.doThrow(new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE,
                ErrorCode.VERIFICATION_UNAVAILABLE,
                "test-only SMTP failure"
        )).when(mailService).send(EMAIL, VerificationPurpose.PASSWORD_CHANGE, CODE);
        VerificationDeliveryService service = new VerificationDeliveryService(
                Runnable::run, mailService, codeService, auditService
        );

        service.enqueue(EMAIL, VerificationPurpose.PASSWORD_CHANGE, CODE, audit());

        verify(codeService).cancel(EMAIL, VerificationPurpose.PASSWORD_CHANGE);
        verify(auditService).append(
                null,
                null,
                null,
                "VERIFICATION_DELIVERY_FAILED",
                "VERIFICATION",
                VerificationPurpose.PASSWORD_CHANGE.name(),
                "DELIVERY_FAILED",
                audit()
        );
        String output = logOutput();
        assertTrue(output.contains("业务动作失败 action=VERIFICATION_EMAIL_SEND"));
        assertTrue(output.contains("action=VERIFICATION_CODE_CANCEL_AFTER_DELIVERY_FAILURE"));
        assertTrue(output.contains("action=VERIFICATION_DELIVERY_FAILURE_AUDIT"));
        assertFalse(output.contains(EMAIL));
        assertFalse(output.contains(CODE));
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "test-trace");
    }

    private String logOutput() {
        return appender.list.stream()
                .map(ILoggingEvent::getFormattedMessage)
                .collect(Collectors.joining("\n"));
    }
}
