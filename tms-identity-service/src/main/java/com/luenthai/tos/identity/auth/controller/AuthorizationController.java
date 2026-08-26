package com.luenthai.tos.identity.auth.controller;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.user.service.WorkspaceService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 供受信任网关 auth_request 使用的固定 URI 权限判断接口。
 */
@RestController
@RequestMapping("/api/v1/authz")
public class AuthorizationController {

    private final IdentityProperties properties;
    private final WorkspaceService workspaceService;

    public AuthorizationController(IdentityProperties properties, WorkspaceService workspaceService) {
        this.properties = properties;
        this.workspaceService = workspaceService;
    }

    /**
     * 仅接受网关专用密钥和固定 URI 映射，不接受客户端提交权限码。
     */
    @GetMapping
    public ResponseEntity<Void> authorize(
            @RequestHeader("X-TOS-Gateway-Secret") String gatewaySecret,
            @RequestHeader("X-TOS-Original-URI") String originalUri,
            Authentication authentication
    ) {
        requireGatewaySecret(gatewaySecret);
        IdentityPrincipal principal = (IdentityPrincipal) authentication.getPrincipal();
        String requiredPermission = permissionFor(originalUri);
        if (!principal.hasPermission(requiredPermission)) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "当前账号无权访问目标系统");
        }
        return ResponseEntity.noContent()
                .header("X-TOS-User-Id", principal.userId())
                .header("X-TOS-Username", principal.username())
                .header("X-TOS-Tenant-Id", principal.tenantId())
                .header("X-TOS-Roles", String.join(",", principal.roleCodes()))
                .header("X-TOS-Permissions", String.join(",", principal.permissions()))
                .header(
                        "X-TOS-Workspace-Codes",
                        String.join(",", workspaceService.listWorkspaceCodes(principal.userId()))
                )
                .build();
    }

    private String permissionFor(String uri) {
        if (uri != null && (uri.equals("/tos/cloudreve") || uri.startsWith("/tos/cloudreve/"))) {
            return PermissionCode.CLOUD_DRIVE_OPEN;
        }
        if (uri != null && (uri.equals("/tos") || uri.startsWith("/tos/"))) {
            return PermissionCode.TOS_PORTAL_USE;
        }
        throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "目标地址不在网关授权映射中");
    }

    private void requireGatewaySecret(String supplied) {
        String expected = properties.gateway().secret();
        if (expected == null || expected.length() < 32) {
            throw new BusinessException(
                    HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.CONFIGURATION_INVALID, "网关鉴权尚未配置"
            );
        }
        boolean equal = MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.UTF_8),
                supplied.getBytes(StandardCharsets.UTF_8)
        );
        if (!equal) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.GATEWAY_AUTH_FAILED, "网关鉴权失败");
        }
    }
}
