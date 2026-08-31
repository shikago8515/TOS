package com.luenthai.tos.identity.device.controller;

import com.luenthai.tos.identity.common.dto.PageResponse;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.device.dto.DeviceBindingResponse;
import com.luenthai.tos.identity.device.service.DeviceManagementService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 平台管理员可信设备查询和全局撤销 API。 */
@RestController
@RequestMapping("/api/v1/admin/devices")
public class AdminDeviceController {

    private final DeviceManagementService managementService;
    private final AuditContextFactory auditContextFactory;

    public AdminDeviceController(
            DeviceManagementService managementService,
            AuditContextFactory auditContextFactory
    ) {
        this.managementService = managementService;
        this.auditContextFactory = auditContextFactory;
    }

    /** 按组织、用户和状态有界分页查询绑定。 */
    @GetMapping
    public PageResponse<DeviceBindingResponse> list(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "20") int pageSize,
            @RequestParam(required = false) String tenantId,
            @RequestParam(required = false) String userId,
            @RequestParam(required = false) String status,
            Authentication authentication
    ) {
        return managementService.listAll(
                principal(authentication), page, pageSize, tenantId, userId, status
        );
    }

    /** 全局撤销设备、公钥绑定和全部 Helper Token。 */
    @PostMapping("/{deviceId}/revoke")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revoke(
            @PathVariable String deviceId,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        managementService.revokeDevice(
                principal(authentication), deviceId, auditContextFactory.from(servletRequest)
        );
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }
}
