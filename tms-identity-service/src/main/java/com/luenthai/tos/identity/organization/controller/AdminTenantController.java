package com.luenthai.tos.identity.organization.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.organization.dto.TenantCreateRequest;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.dto.TenantStatusRequest;
import com.luenthai.tos.identity.organization.dto.TenantUpdateRequest;
import com.luenthai.tos.identity.organization.service.OrganizationService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 总部与工厂组织管理 API。
 */
@RestController
@RequestMapping("/api/v1/admin/tenants")
public class AdminTenantController {

    private final OrganizationService organizationService;
    private final AuditContextFactory auditContextFactory;

    public AdminTenantController(OrganizationService organizationService, AuditContextFactory auditContextFactory) {
        this.organizationService = organizationService;
        this.auditContextFactory = auditContextFactory;
    }

    /**
     * 查询全部组织。
     */
    @GetMapping
    public List<TenantResponse> list() {
        return organizationService.listTenants();
    }

    /**
     * 创建总部或工厂组织。
     */
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public TenantResponse create(
            @Valid @RequestBody TenantCreateRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return organizationService.createTenant(
                request, (IdentityPrincipal) authentication.getPrincipal(), auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 乐观锁编辑组织代码和名称。
     */
    @PutMapping("/{id}")
    public TenantResponse update(
            @PathVariable String id,
            @Valid @RequestBody TenantUpdateRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return organizationService.updateTenant(
                id, request, (IdentityPrincipal) authentication.getPrincipal(),
                auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 乐观锁启用或停用组织。
     */
    @PatchMapping("/{id}/status")
    public TenantResponse status(
            @PathVariable String id,
            @Valid @RequestBody TenantStatusRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return organizationService.changeTenantStatus(
                id, request, (IdentityPrincipal) authentication.getPrincipal(),
                auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 按版本删除未绑定账号的工厂组织。
     */
    @DeleteMapping("/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(
            @PathVariable String id,
            @RequestParam long version,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        organizationService.deleteTenant(
                id, version, (IdentityPrincipal) authentication.getPrincipal(),
                auditContextFactory.from(servletRequest)
        );
    }
}
