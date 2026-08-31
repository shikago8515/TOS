package com.luenthai.tos.identity.device.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.device.dto.DeviceBindingResponse;
import com.luenthai.tos.identity.device.dto.DeviceChallengeCompleteRequest;
import com.luenthai.tos.identity.device.dto.DeviceChallengeResponse;
import com.luenthai.tos.identity.device.dto.EnrollmentChallengeRequest;
import com.luenthai.tos.identity.device.service.DeviceEnrollmentService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 已登录 Electron 客户端兼容使用的公钥绑定 API。 */
@RestController
@RequestMapping("/api/v1/devices")
public class DeviceEnrollmentController {

    private final DeviceEnrollmentService enrollmentService;
    private final AuditContextFactory auditContextFactory;

    public DeviceEnrollmentController(
            DeviceEnrollmentService enrollmentService,
            AuditContextFactory auditContextFactory
    ) {
        this.enrollmentService = enrollmentService;
        this.auditContextFactory = auditContextFactory;
    }

    /** 为当前登录主体创建一次性 Ed25519 绑定挑战。 */
    @PostMapping("/enrollment-challenges")
    @ResponseStatus(HttpStatus.CREATED)
    public DeviceChallengeResponse challenge(
            @Valid @RequestBody EnrollmentChallengeRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return enrollmentService.createChallenge(
                principal(authentication), request, auditContextFactory.from(servletRequest)
        );
    }

    /** 验证私钥签名并建立当前主体的设备绑定。 */
    @PostMapping("/enroll")
    @ResponseStatus(HttpStatus.CREATED)
    public DeviceBindingResponse enroll(
            @Valid @RequestBody DeviceChallengeCompleteRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return enrollmentService.enroll(
                principal(authentication), request, auditContextFactory.from(servletRequest)
        );
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }
}
