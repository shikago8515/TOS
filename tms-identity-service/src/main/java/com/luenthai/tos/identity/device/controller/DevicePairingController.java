package com.luenthai.tos.identity.device.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.device.dto.DevicePairingAuthorizationRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingAuthorizationResponse;
import com.luenthai.tos.identity.device.dto.DevicePairingStartRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingStartResponse;
import com.luenthai.tos.identity.device.dto.DevicePairingTokenRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingTokenResponse;
import com.luenthai.tos.identity.device.service.DevicePairingService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** helper 匿名发起、Web 登录主体确认的设备码配对 API。 */
@Validated
@RestController
@RequestMapping("/api/v1/device-pairings")
public class DevicePairingController {

    private final DevicePairingService pairingService;
    private final AuditContextFactory auditContextFactory;

    public DevicePairingController(DevicePairingService pairingService, AuditContextFactory auditContextFactory) {
        this.pairingService = pairingService;
        this.auditContextFactory = auditContextFactory;
    }

    /** 匿名 helper 证明持有私钥并开始短时配对。 */
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public DevicePairingStartResponse start(
            @Valid @RequestBody DevicePairingStartRequest request,
            HttpServletRequest servletRequest
    ) {
        return pairingService.start(request, auditContextFactory.from(servletRequest));
    }

    /** 已登录 Web 用户在批准前预览设备标签、平台和版本。 */
    @GetMapping("/authorization")
    public DevicePairingAuthorizationResponse preview(
            @RequestParam @Size(max = 16) String userCode,
            Authentication authentication
    ) {
        return pairingService.preview(
                principal(authentication), new DevicePairingAuthorizationRequest(userCode)
        );
    }

    /** 当前登录主体把待确认设备绑定到自己的可信账号范围。 */
    @PostMapping("/approve")
    public DevicePairingAuthorizationResponse approve(
            @Valid @RequestBody DevicePairingAuthorizationRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return pairingService.approve(
                principal(authentication), request, auditContextFactory.from(servletRequest)
        );
    }

    /** 当前登录主体拒绝待确认设备。 */
    @PostMapping("/reject")
    public DevicePairingAuthorizationResponse reject(
            @Valid @RequestBody DevicePairingAuthorizationRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return pairingService.reject(
                principal(authentication), request, auditContextFactory.from(servletRequest)
        );
    }

    /** helper 用 deviceCode 和私钥签名轮询，批准后一次领取短期 Helper Token。 */
    @PostMapping("/token")
    public DevicePairingTokenResponse token(
            @Valid @RequestBody DevicePairingTokenRequest request,
            HttpServletRequest servletRequest
    ) {
        return pairingService.pollToken(request, auditContextFactory.from(servletRequest));
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }
}
