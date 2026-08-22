package com.luenthai.tos.identity.auth.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.task.TaskExecutor;
import org.springframework.stereotype.Service;

/**
 * 验证码邮件内部投递服务；SMTP、队列和审计失败均不得改变公开发送接口的响应。
 */
@Service
public class VerificationDeliveryService {

    private static final Logger LOGGER = LoggerFactory.getLogger(VerificationDeliveryService.class);
    private static final String UNKNOWN_TRACE_ID = "unknown";

    private final TaskExecutor executor;
    private final VerificationMailService mailService;
    private final VerificationCodeService codeService;
    private final AuditService auditService;

    public VerificationDeliveryService(
            @Qualifier("verificationDeliveryExecutor") TaskExecutor executor,
            VerificationMailService mailService,
            VerificationCodeService codeService,
            AuditService auditService
    ) {
        this.executor = executor;
        this.mailService = mailService;
        this.codeService = codeService;
        this.auditService = auditService;
    }

    /**
     * 将邮件放入有界内部队列；拒绝入队时销毁验证码并只记录内部审计。
     *
     * @param email 已规范化邮箱
     * @param purpose 验证码用途
     * @param code 仅在当前进程内短暂存在的原始验证码
     * @param context 请求审计上下文
     */
    public void enqueue(String email, VerificationPurpose purpose, String code, AuditContext context) {
        long enqueuedAt = System.nanoTime();
        String traceId = traceId(context);
        LOGGER.info(
                "业务动作开始 action=VERIFICATION_EMAIL_ENQUEUE purpose={} traceId={}",
                purpose.name(), traceId
        );
        try {
            executor.execute(() -> deliver(email, purpose, code, context, enqueuedAt));
            LOGGER.info(
                    "业务动作成功 action=VERIFICATION_EMAIL_ENQUEUE purpose={} traceId={} durationMs={}",
                    purpose.name(), traceId, elapsedMillis(enqueuedAt)
            );
        } catch (RuntimeException exception) {
            LOGGER.warn(
                    "业务动作失败 action=VERIFICATION_EMAIL_ENQUEUE purpose={} traceId={} durationMs={} errorType={}",
                    purpose.name(), traceId, elapsedMillis(enqueuedAt), exception.getClass().getSimpleName()
            );
            safeCancel(email, purpose, traceId);
            recordFailure(purpose, context);
        }
    }

    private void deliver(
            String email,
            VerificationPurpose purpose,
            String code,
            AuditContext context,
            long enqueuedAt
    ) {
        long startedAt = System.nanoTime();
        String traceId = traceId(context);
        LOGGER.info(
                "业务动作开始 action=VERIFICATION_EMAIL_SEND purpose={} traceId={} queueWaitMs={}",
                purpose.name(), traceId, elapsedMillis(enqueuedAt)
        );
        try {
            mailService.send(email, purpose, code);
            LOGGER.info(
                    "业务动作成功 action=VERIFICATION_EMAIL_SEND purpose={} traceId={} durationMs={}",
                    purpose.name(), traceId, elapsedMillis(startedAt)
            );
        } catch (RuntimeException exception) {
            LOGGER.warn(
                    "业务动作失败 action=VERIFICATION_EMAIL_SEND purpose={} traceId={} durationMs={} errorType={}",
                    purpose.name(), traceId, elapsedMillis(startedAt), exception.getClass().getSimpleName()
            );
            safeCancel(email, purpose, traceId);
            recordFailure(purpose, context);
        }
    }

    private void safeCancel(String email, VerificationPurpose purpose, String traceId) {
        long startedAt = System.nanoTime();
        try {
            codeService.cancel(email, purpose);
            LOGGER.info(
                    "业务动作成功 action=VERIFICATION_CODE_CANCEL_AFTER_DELIVERY_FAILURE purpose={} traceId={} durationMs={}",
                    purpose.name(), traceId, elapsedMillis(startedAt)
            );
        } catch (RuntimeException exception) {
            // 公开接口已经接受请求；清理失败只进入内部日志，不得反向泄露邮箱状态。
            LOGGER.warn(
                    "业务动作失败 action=VERIFICATION_CODE_CANCEL_AFTER_DELIVERY_FAILURE purpose={} traceId={} "
                            + "durationMs={} errorType={}",
                    purpose.name(), traceId, elapsedMillis(startedAt), exception.getClass().getSimpleName()
            );
        }
    }

    private void recordFailure(VerificationPurpose purpose, AuditContext context) {
        long startedAt = System.nanoTime();
        String traceId = traceId(context);
        try {
            auditService.append(null, null, null, "VERIFICATION_DELIVERY_FAILED",
                    "VERIFICATION", purpose.name(), "DELIVERY_FAILED", context);
            LOGGER.info(
                    "业务动作成功 action=VERIFICATION_DELIVERY_FAILURE_AUDIT purpose={} traceId={} durationMs={}",
                    purpose.name(), traceId, elapsedMillis(startedAt)
            );
        } catch (RuntimeException auditException) {
            LOGGER.error(
                    "业务动作失败 action=VERIFICATION_DELIVERY_FAILURE_AUDIT purpose={} traceId={} "
                            + "durationMs={} errorType={}",
                    purpose.name(), traceId, elapsedMillis(startedAt), auditException.getClass().getSimpleName()
            );
        }
    }

    private String traceId(AuditContext context) {
        if (context == null || context.traceId() == null || context.traceId().isBlank()) {
            return UNKNOWN_TRACE_ID;
        }
        return context.traceId();
    }

    private long elapsedMillis(long startedAt) {
        return Math.max(0L, (System.nanoTime() - startedAt) / 1_000_000L);
    }
}
