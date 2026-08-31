package com.luenthai.tos.identity.device.controller;

import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.device.dto.DeviceChallengeCompleteRequest;
import com.luenthai.tos.identity.device.dto.DeviceChallengeResponse;
import com.luenthai.tos.identity.device.dto.HelperBindingRecoveryChallengeRequest;
import com.luenthai.tos.identity.device.dto.HelperBindingRecoveryResponse;
import com.luenthai.tos.identity.device.dto.HelperChallengeRequest;
import com.luenthai.tos.identity.device.dto.HelperTokenResponse;
import com.luenthai.tos.identity.device.service.HelperTokenService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 已绑定 helper 无需用户会话即可用私钥续取短期令牌。 */
@RestController
@RequestMapping("/api/v1/helper-auth")
public class HelperAuthController {

    private final HelperTokenService helperTokenService;
    private final AuditContextFactory auditContextFactory;

    public HelperAuthController(HelperTokenService helperTokenService, AuditContextFactory auditContextFactory) {
        this.helperTokenService = helperTokenService;
        this.auditContextFactory = auditContextFactory;
    }

    /** 为活跃绑定创建一次性签名挑战。 */
    @PostMapping("/challenges")
    @ResponseStatus(HttpStatus.CREATED)
    public DeviceChallengeResponse challenge(
            @Valid @RequestBody HelperChallengeRequest request,
            HttpServletRequest servletRequest
    ) {
        return helperTokenService.createChallenge(request, auditContextFactory.from(servletRequest));
    }

    /** 验证 Ed25519 签名并返回短期 opaque Helper Token。 */
    @PostMapping("/tokens")
    @ResponseStatus(HttpStatus.CREATED)
    public HelperTokenResponse token(
            @Valid @RequestBody DeviceChallengeCompleteRequest request,
            HttpServletRequest servletRequest
    ) {
        return helperTokenService.completeChallenge(request, auditContextFactory.from(servletRequest));
    }

    /** 为仍持有原设备私钥、但缺失本地绑定元数据的小助手创建恢复挑战。 */
    @PostMapping("/recovery-challenges")
    @ResponseStatus(HttpStatus.CREATED)
    public DeviceChallengeResponse recoveryChallenge(
            @Valid @RequestBody HelperBindingRecoveryChallengeRequest request,
            HttpServletRequest servletRequest
    ) {
        return helperTokenService.createRecoveryChallenge(request, auditContextFactory.from(servletRequest));
    }

    /** 验证恢复挑战并返回可重新持久化的绑定元数据和短期令牌。 */
    @PostMapping("/recovery-tokens")
    @ResponseStatus(HttpStatus.CREATED)
    public HelperBindingRecoveryResponse recoveryToken(
            @Valid @RequestBody DeviceChallengeCompleteRequest request,
            HttpServletRequest servletRequest
    ) {
        return helperTokenService.completeRecoveryChallenge(request, auditContextFactory.from(servletRequest));
    }
}
