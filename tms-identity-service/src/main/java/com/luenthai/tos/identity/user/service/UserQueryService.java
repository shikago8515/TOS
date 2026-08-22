package com.luenthai.tos.identity.user.service;

import com.luenthai.tos.identity.common.dto.PageResponse;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.UserStatus;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.user.dto.RoleResponse;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.mapper.RoleMapper;
import com.luenthai.tos.identity.user.mapper.UserMapper;
import com.luenthai.tos.identity.user.model.RoleRecord;
import com.luenthai.tos.identity.user.model.UserViewRecord;
import com.luenthai.tos.identity.user.model.UserRecord;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 用户、角色和权限只读用例服务。
 */
@Service
public class UserQueryService {

    public static final int MAXIMUM_PAGE_SIZE = 100;

    private final UserMapper userMapper;
    private final RoleMapper roleMapper;
    private final WorkspaceService workspaceService;

    public UserQueryService(
            UserMapper userMapper,
            RoleMapper roleMapper,
            WorkspaceService workspaceService
    ) {
        this.userMapper = userMapper;
        this.roleMapper = roleMapper;
        this.workspaceService = workspaceService;
    }

    /**
     * 按筛选条件分页查询账号，页大小硬限制为 100。
     */
    @Transactional(readOnly = true, timeout = 8)
    public PageResponse<UserResponse> listUsers(
            int page,
            int pageSize,
            String keyword,
            String tenantId,
            Boolean enabled,
            String status,
            String roleCode
    ) {
        if (page < 1 || pageSize < 1 || pageSize > MAXIMUM_PAGE_SIZE) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "分页参数无效");
        }
        String normalizedStatus = normalizeStatus(status);
        String normalizedRoleCode = normalizeRoleCode(roleCode);
        int offset = Math.multiplyExact(page - 1, pageSize);
        List<UserResponse> items = userMapper.selectPageByFilter(
                trimToNull(keyword), trimToNull(tenantId), enabled, normalizedStatus, normalizedRoleCode, offset, pageSize
        ).stream().map(this::assemble).toList();
        long total = userMapper.countByFilter(
                trimToNull(keyword), trimToNull(tenantId), enabled, normalizedStatus, normalizedRoleCode
        );
        return new PageResponse<>(items, page, pageSize, total);
    }

    /**
     * 查询完整用户公开视图。
     */
    @Transactional(readOnly = true, timeout = 5)
    public UserResponse requireUser(String userId) {
        UserViewRecord record = userMapper.selectViewById(userId);
        if (record == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "账号不存在");
        }
        return assemble(record);
    }

    /**
     * 为安全过滤器恢复 ACTIVE 且启用账号的身份。
     */
    @Transactional(readOnly = true, timeout = 5)
    public IdentityPrincipal loadPrincipal(String userId) {
        UserViewRecord record = userMapper.selectViewById(userId);
        if (record == null || !record.isEnabled() || !UserStatus.ACTIVE.name().equals(record.getUserStatus())) {
            return null;
        }
        List<String> roles = List.copyOf(roleMapper.selectRoleCodesByUserId(userId));
        List<String> permissions = List.copyOf(roleMapper.selectPermissionCodesByUserId(userId));
        return new IdentityPrincipal(
                record.getUserId(), record.getUsername(), record.getTenantId(), record.getTenantType(),
                roles, permissions, record.isMustChangePassword()
        );
    }

    /**
     * 查询角色及权限选项。
     */
    @Transactional(readOnly = true, timeout = 5)
    public List<RoleResponse> listRoles() {
        return roleMapper.selectAllRoles().stream()
                .map(role -> new RoleResponse(
                        role.getRoleCode(), role.getRoleName(),
                        List.copyOf(roleMapper.selectPermissionsByRoleCode(role.getRoleCode()))
                ))
                .toList();
    }

    /**
     * 判断邮箱是否已被任意账号占用；仅供服务端注册流程决策，禁止直接作为公开 API。
     */
    @Transactional(readOnly = true, timeout = 5)
    public boolean isEmailRegistered(String normalizedEmail) {
        return userMapper.selectByEmail(normalizedEmail) != null;
    }

    /**
     * 判断邮箱是否对应可找回密码的 ACTIVE 启用账号；公开接口仍须返回防枚举统一响应。
     */
    @Transactional(readOnly = true, timeout = 5)
    public boolean isActiveEmail(String normalizedEmail) {
        UserRecord user = userMapper.selectByEmail(normalizedEmail);
        return user != null && user.isEnabled() && UserStatus.ACTIVE.name().equals(user.getUserStatus());
    }

    /**
     * 按规范化邮箱查找可参与首次企业 SSO 绑定的账号；不存在或不可登录时统一返回 null。
     */
    @Transactional(readOnly = true, timeout = 5)
    public String findActiveUserIdByEmail(String normalizedEmail) {
        UserRecord user = userMapper.selectByEmail(normalizedEmail);
        if (user == null || !user.isEnabled() || !UserStatus.ACTIVE.name().equals(user.getUserStatus())) {
            return null;
        }
        return user.getUserId();
    }

    /**
     * 判断组织是否仍绑定账号，供组织删除事务维护外键与账号归属不变量。
     */
    @Transactional(readOnly = true, timeout = 5)
    public boolean hasUsersInTenant(String tenantId) {
        return userMapper.countByFilter(null, tenantId, null, null, null) > 0;
    }

    private UserResponse assemble(UserViewRecord record) {
        List<String> roles = List.copyOf(roleMapper.selectRoleCodesByUserId(record.getUserId()));
        List<String> permissions = List.copyOf(roleMapper.selectPermissionCodesByUserId(record.getUserId()));
        List<String> workspaceCodes = workspaceService.listWorkspaceCodes(record.getUserId());
        return new UserResponse(
                record.getUserId(), record.getUsername(), record.getEmail(), record.getDisplayName(),
                record.getTenantId(), record.getTenantName(), record.getTenantType(), roles, permissions, workspaceCodes,
                record.isMustChangePassword(), record.getUserStatus(), record.isEnabled(), record.getLockedUntil(),
                record.getLastLoginAt(), record.getCreatedAt(), record.getVersion()
        );
    }

    private String normalizeStatus(String status) {
        String value = trimToNull(status);
        if (value == null) {
            return null;
        }
        try {
            return UserStatus.valueOf(value.toUpperCase()).name();
        } catch (IllegalArgumentException exception) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "账号状态筛选值无效");
        }
    }

    private String normalizeRoleCode(String roleCode) {
        String value = trimToNull(roleCode);
        if (value == null) {
            return null;
        }
        try {
            return com.luenthai.tos.identity.common.model.RoleCode.valueOf(value.toUpperCase()).name();
        } catch (IllegalArgumentException exception) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "角色筛选值无效");
        }
    }

    private String trimToNull(String value) {
        String normalized = value == null ? "" : value.trim();
        return normalized.isEmpty() ? null : normalized;
    }
}
