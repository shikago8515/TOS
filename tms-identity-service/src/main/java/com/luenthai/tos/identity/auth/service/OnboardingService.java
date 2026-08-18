package com.luenthai.tos.identity.auth.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.auth.dto.CodeAcceptedResponse;
import com.luenthai.tos.identity.auth.dto.PasswordResetConfirmRequest;
import com.luenthai.tos.identity.auth.dto.RegisterRequest;
import com.luenthai.tos.identity.auth.dto.RegistrationResponse;
import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.service.IdentityNormalizer;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserCommandService;
import com.luenthai.tos.identity.user.service.UserQueryService;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 注册申请与密码找回编排服务，公开发送接口始终返回防枚举统一结构。
 */
@Service
public class OnboardingService {

    private final IdentityProperties properties;
    private final VerificationCodeService verificationCodeService;
    private final VerificationDeliveryService deliveryService;
    private final UserQueryService userQueryService;
    private final UserCommandService userCommandService;

    public OnboardingService(
            IdentityProperties properties,
            VerificationCodeService verificationCodeService,
            VerificationDeliveryService deliveryService,
            UserQueryService userQueryService,
            UserCommandService userCommandService
    ) {
        this.properties = properties;
        this.verificationCodeService = verificationCodeService;
        this.deliveryService = deliveryService;
        this.userQueryService = userQueryService;
        this.userCommandService = userCommandService;
    }

    /**
     * 请求注册验证码；已注册邮箱与未注册邮箱使用相同 HTTP 响应。
     */
    public CodeAcceptedResponse requestRegistrationCode(String emailValue, AuditContext context) {
        requireRegistrationEnabled();
        String email = IdentityNormalizer.email(emailValue);
        if (userQueryService.isEmailRegistered(email)) {
            verificationCodeService.reserveWithoutDelivering(
                    email, VerificationPurpose.REGISTRATION, sourceIp(context)
            );
            return accepted();
        }
        issueAndQueue(email, VerificationPurpose.REGISTRATION, context);
        return accepted();
    }

    /**
     * 消费注册验证码并创建无组织、无角色、不可登录的 PENDING 申请。
     */
    public RegistrationResponse register(RegisterRequest request, AuditContext context) {
        requireRegistrationEnabled();
        String email = IdentityNormalizer.email(request.email());
        verificationCodeService.verifyAndConsume(email, VerificationPurpose.REGISTRATION, request.code());
        UserResponse user = userCommandService.createPendingUser(
                request.username(), email, request.displayName(), request.password(), context
        );
        return new RegistrationResponse(user.id(), user.status());
    }

    /**
     * 请求密码重置验证码；账号不存在、未启用与正常账号使用相同 HTTP 响应。
     */
    public CodeAcceptedResponse requestPasswordResetCode(String emailValue, AuditContext context) {
        String email = IdentityNormalizer.email(emailValue);
        if (!userQueryService.isActiveEmail(email)) {
            verificationCodeService.reserveWithoutDelivering(
                    email, VerificationPurpose.PASSWORD_RESET, sourceIp(context)
            );
            return accepted();
        }
        issueAndQueue(email, VerificationPurpose.PASSWORD_RESET, context);
        return accepted();
    }

    /**
     * 消费密码重置验证码，更新 BCrypt 摘要并撤销账号全部会话。
     */
    public void confirmPasswordReset(PasswordResetConfirmRequest request, AuditContext context) {
        String email = IdentityNormalizer.email(request.email());
        verificationCodeService.verifyAndConsume(email, VerificationPurpose.PASSWORD_RESET, request.code());
        userCommandService.resetPasswordByVerifiedEmail(email, request.newPassword(), context);
    }

    private void issueAndQueue(String email, VerificationPurpose purpose, AuditContext context) {
        String code = verificationCodeService.issue(email, purpose, sourceIp(context));
        deliveryService.enqueue(email, purpose, code, context);
    }

    private String sourceIp(AuditContext context) {
        return context == null ? "unknown" : context.sourceIp();
    }

    private CodeAcceptedResponse accepted() {
        return new CodeAcceptedResponse(true, properties.verification().sendInterval().toSeconds());
    }

    private void requireRegistrationEnabled() {
        if (!properties.registration().enabled()) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.REGISTRATION_DISABLED, "公开注册当前未开放");
        }
    }
}
