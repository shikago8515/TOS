package com.luenthai.tos.identity.navigation.controller;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.navigation.dto.NavigationItem;
import com.luenthai.tos.identity.navigation.dto.NavigationTarget;
import com.luenthai.tos.identity.navigation.service.CloudDriveSsoService;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 根据当前账号权限返回 TOS 与独立共享云盘导航目标。
 */
@RestController
@RequestMapping("/api/v1/navigation")
public class NavigationController {

    private final IdentityProperties properties;
    private final CloudDriveSsoService cloudDriveSsoService;

    public NavigationController(IdentityProperties properties, CloudDriveSsoService cloudDriveSsoService) {
        this.properties = properties;
        this.cloudDriveSsoService = cloudDriveSsoService;
    }

    /**
     * 返回权限过滤后的全部导航项。
     */
    @GetMapping
    public List<NavigationItem> navigation(Authentication authentication) {
        IdentityPrincipal principal = (IdentityPrincipal) authentication.getPrincipal();
        List<NavigationItem> items = new ArrayList<>();
        if (principal.hasPermission(PermissionCode.TOS_PORTAL_USE)) {
            items.add(new NavigationItem("tos", "TOS 工作台", properties.navigation().portalUrl()));
        }
        // 共享云盘使用 TOS 账号作为唯一身份入口，因此所有已认证账号均可见。
        items.add(new NavigationItem("cloud-drive", "共享云盘", properties.navigation().cloudDriveUrl()));
        return List.copyOf(items);
    }

    /**
     * 返回共享云盘专用导航地址；任何已认证的 TOS 账号均可使用。
     */
    @GetMapping("/cloud-drive")
    public NavigationTarget cloudDrive() {
        return new NavigationTarget(properties.navigation().cloudDriveUrl());
    }

    /**
     * 为当前已认证用户创建短时、一次性的共享云盘无感登录地址。
     */
    @PostMapping("/cloud-drive/sso")
    public NavigationTarget cloudDriveSso(Authentication authentication) {
        IdentityPrincipal principal = (IdentityPrincipal) authentication.getPrincipal();
        return new NavigationTarget(cloudDriveSsoService.issueNavigationUrl(principal));
    }

    /**
     * 供浏览器顶层导航使用：校验 TOS 会话后签发票据并直接重定向到共享云盘。
     */
    @GetMapping("/cloud-drive/sso/launch")
    public ResponseEntity<Void> launchCloudDriveSso(Authentication authentication) {
        IdentityPrincipal principal = (IdentityPrincipal) authentication.getPrincipal();
        URI target = URI.create(cloudDriveSsoService.issueNavigationUrl(principal));
        return ResponseEntity.status(HttpStatus.FOUND)
                .location(target)
                .cacheControl(CacheControl.noStore())
                .header("Referrer-Policy", "no-referrer")
                .build();
    }

    /**
     * 返回 TOS 门户专用导航地址，权限由安全链精确校验。
     */
    @GetMapping("/portal")
    public NavigationTarget portal() {
        return new NavigationTarget(properties.navigation().portalUrl());
    }
}
