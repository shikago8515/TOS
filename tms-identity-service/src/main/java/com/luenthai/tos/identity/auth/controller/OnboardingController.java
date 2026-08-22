package com.luenthai.tos.identity.auth.controller;

import com.luenthai.tos.identity.auth.dto.CodeAcceptedResponse;
import com.luenthai.tos.identity.auth.dto.EmailCodeRequest;
import com.luenthai.tos.identity.auth.dto.PasswordResetConfirmRequest;
import com.luenthai.tos.identity.auth.dto.RegisterRequest;
import com.luenthai.tos.identity.auth.dto.RegistrationResponse;
import com.luenthai.tos.identity.auth.service.OnboardingService;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * 邮箱验证码注册与忘记密码公开 API。
 */
@RestController
@RequestMapping("/api/v1/auth")
public class OnboardingController {

    private final OnboardingService onboardingService;
    private final AuditContextFactory auditContextFactory;

    public OnboardingController(OnboardingService onboardingService, AuditContextFactory auditContextFactory) {
        this.onboardingService = onboardingService;
        this.auditContextFactory = auditContextFactory;
    }

    /**
     * 发送注册验证码并返回防枚举统一 202。
     */
    @PostMapping("/registration/code")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public CodeAcceptedResponse registrationCode(
            @Valid @RequestBody EmailCodeRequest request,
            HttpServletRequest servletRequest
    ) {
        return onboardingService.requestRegistrationCode(
                request.email(), auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 创建 PENDING 待审批申请，不建立会话。
     */
    @PostMapping("/register")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public RegistrationResponse register(
            @Valid @RequestBody RegisterRequest request,
            HttpServletRequest servletRequest
    ) {
        return onboardingService.register(request, auditContextFactory.from(servletRequest));
    }

    /**
     * 发送密码重置验证码并返回防枚举统一 202。
     */
    @PostMapping("/password-reset/code")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public CodeAcceptedResponse passwordResetCode(
            @Valid @RequestBody EmailCodeRequest request,
            HttpServletRequest servletRequest
    ) {
        return onboardingService.requestPasswordResetCode(
                request.email(), auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 验证邮箱并重置密码，立即撤销全部旧会话。
     */
    @PostMapping("/password-reset/confirm")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void confirmPasswordReset(
            @Valid @RequestBody PasswordResetConfirmRequest request,
            HttpServletRequest servletRequest
    ) {
        onboardingService.confirmPasswordReset(request, auditContextFactory.from(servletRequest));
    }
}
