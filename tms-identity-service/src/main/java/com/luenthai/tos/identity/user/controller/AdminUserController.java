package com.luenthai.tos.identity.user.controller;

import com.luenthai.tos.identity.common.dto.PageResponse;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.user.dto.PasswordResetRequest;
import com.luenthai.tos.identity.user.dto.RoleResponse;
import com.luenthai.tos.identity.user.dto.UserApprovalRequest;
import com.luenthai.tos.identity.user.dto.UserCreateRequest;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.dto.UserStatusRequest;
import com.luenthai.tos.identity.user.dto.UserUpdateRequest;
import com.luenthai.tos.identity.user.service.UserCommandService;
import com.luenthai.tos.identity.user.service.UserQueryService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * 账号分页、创建、编辑、启禁、重置密码与注册审批管理 API。
 */
@RestController
@RequestMapping("/api/v1/admin")
public class AdminUserController {

    private final UserQueryService userQueryService;
    private final UserCommandService userCommandService;
    private final AuditContextFactory auditContextFactory;

    public AdminUserController(
            UserQueryService userQueryService,
            UserCommandService userCommandService,
            AuditContextFactory auditContextFactory
    ) {
        this.userQueryService = userQueryService;
        this.userCommandService = userCommandService;
        this.auditContextFactory = auditContextFactory;
    }

    /**
     * 按关键字、组织、启用状态和审批状态分页查询账号。
     */
    @GetMapping("/users")
    public PageResponse<UserResponse> users(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "20") int pageSize,
            @RequestParam(required = false) String keyword,
            @RequestParam(required = false) String tenantId,
            @RequestParam(required = false) Boolean enabled,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String roleCode
    ) {
        return userQueryService.listUsers(page, pageSize, keyword, tenantId, enabled, status, roleCode);
    }

    /**
     * 管理员直接创建 ACTIVE 账号。
     */
    @PostMapping("/users")
    @ResponseStatus(HttpStatus.CREATED)
    public UserResponse create(
            @Valid @RequestBody UserCreateRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return userCommandService.createUser(request, principal(authentication), auditContextFactory.from(servletRequest));
    }

    /**
     * 乐观锁编辑账号资料、组织和完整角色集合。
     */
    @PutMapping("/users/{id}")
    public UserResponse update(
            @PathVariable String id,
            @Valid @RequestBody UserUpdateRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return userCommandService.updateUser(id, request, principal(authentication), auditContextFactory.from(servletRequest));
    }

    /**
     * 乐观锁启用或禁用账号。
     */
    @PatchMapping("/users/{id}/status")
    public UserResponse status(
            @PathVariable String id,
            @Valid @RequestBody UserStatusRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return userCommandService.changeStatus(id, request, principal(authentication), auditContextFactory.from(servletRequest));
    }

    /**
     * 重置临时密码并撤销全部旧会话。
     */
    @PostMapping("/users/{id}/reset-password")
    public UserResponse resetPassword(
            @PathVariable String id,
            @Valid @RequestBody PasswordResetRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return userCommandService.resetPassword(id, request, principal(authentication), auditContextFactory.from(servletRequest));
    }

    /**
     * 批准或拒绝 PENDING 注册申请；批准时服务端强制校验组织与角色不变量。
     */
    @PostMapping("/users/{id}/approval")
    public UserResponse approval(
            @PathVariable String id,
            @Valid @RequestBody UserApprovalRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return userCommandService.approveUser(id, request, principal(authentication), auditContextFactory.from(servletRequest));
    }

    /**
     * 返回固定角色及其权限码。
     */
    @GetMapping("/roles")
    public List<RoleResponse> roles() {
        return userQueryService.listRoles();
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }
}
