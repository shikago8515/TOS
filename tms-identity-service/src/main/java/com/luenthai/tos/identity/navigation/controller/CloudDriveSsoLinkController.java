package com.luenthai.tos.identity.navigation.controller;

import com.luenthai.tos.identity.integration.service.ExternalIdentityLinkService;
import com.luenthai.tos.identity.navigation.dto.CloudDriveSsoLinkRequest;
import com.luenthai.tos.identity.navigation.service.CloudDriveSsoService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 仅允许共享云盘 SSO bridge 写入外部账号映射。 */
@RestController
@RequestMapping("/api/v1/internal/cloud-drive/sso")
public class CloudDriveSsoLinkController {

    private static final String PROVIDER_CODE = "CLOUDREVE";
    private final CloudDriveSsoService ssoService;
    private final ExternalIdentityLinkService linkService;

    public CloudDriveSsoLinkController(
            CloudDriveSsoService ssoService,
            ExternalIdentityLinkService linkService
    ) {
        this.ssoService = ssoService;
        this.linkService = linkService;
    }

    /** 鉴权 bridge 后建立 Cloudreve 公共用户 ID 到 TOS 用户 ID 的映射。 */
    @PostMapping("/link")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void link(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @Valid @RequestBody CloudDriveSsoLinkRequest request
    ) {
        ssoService.authenticateBridge(serviceSecret);
        linkService.link(PROVIDER_CODE, request.externalSubject(), request.subject());
    }
}
