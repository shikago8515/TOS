package com.luenthai.tos.identity.device.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.device.dto.DeviceBindingResponse;
import com.luenthai.tos.identity.device.service.DeviceManagementService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 当前登录主体自己的可信设备管理 API。 */
@RestController
@RequestMapping("/api/v1/profile/devices")
public class ProfileDeviceController {

    private final DeviceManagementService managementService;
    private final AuditContextFactory auditContextFactory;

    public ProfileDeviceController(
            DeviceManagementService managementService,
            AuditContextFactory auditContextFactory
    ) {
        this.managementService = managementService;
        this.auditContextFactory = auditContextFactory;
    }

    /** 返回本人最多 100 条设备绑定。 */
    @GetMapping
    public List<DeviceBindingResponse> list(Authentication authentication) {
        return managementService.listOwnDevices(principal(authentication));
    }

    /** 撤销本人设备绑定和全部派生 Helper Token。 */
    @PostMapping("/{bindingId}/revoke")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revoke(
            @PathVariable String bindingId,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        managementService.revokeOwnDevice(
                principal(authentication), bindingId, auditContextFactory.from(servletRequest)
        );
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }
}
