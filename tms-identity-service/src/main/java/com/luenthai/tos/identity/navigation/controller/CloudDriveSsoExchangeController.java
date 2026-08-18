package com.luenthai.tos.identity.navigation.controller;

import com.luenthai.tos.identity.navigation.dto.CloudDriveSsoClaims;
import com.luenthai.tos.identity.navigation.dto.CloudDriveSsoExchangeRequest;
import com.luenthai.tos.identity.navigation.service.CloudDriveSsoService;
import com.luenthai.tos.identity.profile.service.ProfileAvatarContent;
import jakarta.validation.Valid;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 仅供受信任共享云盘桥接服务调用的票据兑换入口。
 */
@RestController
@RequestMapping("/api/v1/internal/cloud-drive/sso")
public class CloudDriveSsoExchangeController {

    private final CloudDriveSsoService ssoService;

    public CloudDriveSsoExchangeController(CloudDriveSsoService ssoService) {
        this.ssoService = ssoService;
    }

    /**
     * 原子消费一次性票据并返回最小身份声明。
     */
    @PostMapping("/exchange")
    public CloudDriveSsoClaims exchange(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @Valid @RequestBody CloudDriveSsoExchangeRequest request
    ) {
        return ssoService.exchange(serviceSecret, request.code());
    }

    /**
     * 向受信任 SSO bridge 返回票据主体的私有 TOS 头像，不暴露对象存储地址。
     */
    @GetMapping("/avatar/{subject}")
    public ResponseEntity<byte[]> avatar(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String subject
    ) {
        ProfileAvatarContent content = ssoService.loadAvatar(serviceSecret, subject);
        ResponseEntity.BodyBuilder response = ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(content.contentType()))
                .contentLength(content.bytes().length)
                .cacheControl(CacheControl.noStore());
        if (content.updatedAt() != null) {
            response.lastModified(content.updatedAt().toEpochMilli());
        }
        if (content.etag() != null && !content.etag().isBlank()) {
            response.eTag('"' + content.etag().replace("\"", "") + '"');
        }
        return response.body(content.bytes());
    }
}
