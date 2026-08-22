package com.luenthai.tos.identity.user.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.auth.service.SessionService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.RoleCode;
import com.luenthai.tos.identity.common.model.TenantType;
import com.luenthai.tos.identity.common.model.UserStatus;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.service.IdentityNormalizer;
import com.luenthai.tos.identity.common.service.PasswordPolicy;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.service.OrganizationService;
import com.luenthai.tos.identity.user.dto.PasswordResetRequest;
import com.luenthai.tos.identity.user.dto.UserApprovalRequest;
import com.luenthai.tos.identity.user.dto.UserCreateRequest;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.dto.UserStatusRequest;
import com.luenthai.tos.identity.user.dto.UserUpdateRequest;
import com.luenthai.tos.identity.user.mapper.RoleMapper;
import com.luenthai.tos.identity.user.mapper.UserMapper;
import com.luenthai.tos.identity.user.model.RoleRecord;
import com.luenthai.tos.identity.user.model.UserRecord;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 用户创建、编辑、审批、状态和密码命令服务。
 */
@Service
public class UserCommandService {

    private static final String HEADQUARTERS_TENANT_ID = "00000000-0000-0000-0000-000000000001";

    private final UserMapper userMapper;
    private final RoleMapper roleMapper;
    private final WorkspaceService workspaceService;
    private final OrganizationService organizationService;
    private final RoleAssignmentPolicy roleAssignmentPolicy;
    private final PasswordEncoder passwordEncoder;
    private final PasswordPolicy passwordPolicy;
    private final SessionService sessionService;
    private final AuditService auditService;
    private final UserQueryService userQueryService;

    public UserCommandService(
            UserMapper userMapper,
            RoleMapper roleMapper,
            WorkspaceService workspaceService,
            OrganizationService organizationService,
            RoleAssignmentPolicy roleAssignmentPolicy,
            PasswordEncoder passwordEncoder,
            PasswordPolicy passwordPolicy,
            SessionService sessionService,
            AuditService auditService,
            UserQueryService userQueryService
    ) {
        this.userMapper = userMapper;
        this.roleMapper = roleMapper;
        this.workspaceService = workspaceService;
        this.organizationService = organizationService;
        this.roleAssignmentPolicy = roleAssignmentPolicy;
        this.passwordEncoder = passwordEncoder;
        this.passwordPolicy = passwordPolicy;
        this.sessionService = sessionService;
        this.auditService = auditService;
        this.userQueryService = userQueryService;
    }

    /**
     * 管理员直接创建 ACTIVE 账号，首次登录必须修改初始密码。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public UserResponse createUser(UserCreateRequest request, IdentityPrincipal actor, AuditContext auditContext) {
        passwordPolicy.validate(request.initialPassword());
        String userId = UUID.randomUUID().toString();
        String username = IdentityNormalizer.username(request.username());
        String email = IdentityNormalizer.email(request.email());
        ensureIdentityAvailable(username, email, userId);
        TenantResponse tenant = organizationService.requireEnabledTenantForUpdate(request.tenantId());
        List<RoleRecord> roles = resolveAndValidateRoles(tenant, request.roleCodes());
        List<String> workspaceIds = workspaceService.resolveEnabledWorkspaceIds(request.workspaceCodes());
        UserRecord record = newUserRecord(
                userId, tenant.id(), username, email,
                IdentityNormalizer.displayText(request.displayName(), 96, "显示名"),
                passwordEncoder.encode(request.initialPassword()), UserStatus.ACTIVE, true, true
        );
        insertUserAndRoles(record, roles);
        workspaceService.replaceUserWorkspaces(userId, workspaceIds);
        appendAudit(actor, "USER_CREATED", userId, auditContext);
        return userQueryService.requireUser(userId);
    }

    /**
     * 创建无组织、无角色且不可登录的 PENDING 注册申请。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public UserResponse createPendingUser(
            String usernameValue,
            String emailValue,
            String displayName,
            String rawPassword,
            AuditContext auditContext
    ) {
        passwordPolicy.validate(rawPassword);
        String userId = UUID.randomUUID().toString();
        String username = IdentityNormalizer.username(usernameValue);
        String email = IdentityNormalizer.email(emailValue);
        ensureIdentityAvailable(username, email, userId);
        UserRecord record = newUserRecord(
                userId, null, username, email,
                IdentityNormalizer.displayText(displayName, 96, "显示名"),
                passwordEncoder.encode(rawPassword), UserStatus.PENDING, false, false
        );
        try {
            userMapper.insert(record);
        } catch (DataIntegrityViolationException exception) {
            throw identityConflict();
        }
        auditService.append(null, username, null, "REGISTRATION_SUBMITTED", "USER", userId,
                "SUCCESS", auditContext);
        return userQueryService.requireUser(userId);
    }

    /**
     * 编辑 ACTIVE 账号并完整替换角色，Service 强制组织角色不变量。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public UserResponse updateUser(
            String userId,
            UserUpdateRequest request,
            IdentityPrincipal actor,
            AuditContext auditContext
    ) {
        lockAdministratorInvariant();
        UserRecord current = requireUserForUpdate(userId);
        requireActive(current);
        String username = IdentityNormalizer.username(request.username());
        String email = IdentityNormalizer.email(request.email());
        ensureIdentityAvailable(username, email, userId);
        TenantResponse tenant = organizationService.requireEnabledTenantForUpdate(request.tenantId());
        List<RoleRecord> roles = resolveAndValidateRoles(tenant, request.roleCodes());
        List<String> workspaceIds = workspaceService.resolveEnabledWorkspaceIds(request.workspaceCodes());
        protectLastAdministrator(current, roleCodeStrings(roles), true);

        UserRecord update = new UserRecord();
        update.setUserId(userId);
        update.setTenantId(tenant.id());
        update.setUsername(username);
        update.setEmail(email);
        update.setDisplayName(IdentityNormalizer.displayText(request.displayName(), 96, "显示名"));
        update.setVersion(request.version());
        if (userMapper.updateProfileIfVersionMatches(update) != 1) {
            throw optimisticConflict();
        }
        replaceRoles(userId, roles);
        workspaceService.replaceUserWorkspaces(userId, workspaceIds);
        sessionService.revokeAll(userId);
        appendAudit(actor, "USER_UPDATED", userId, auditContext);
        return userQueryService.requireUser(userId);
    }

    /**
     * 启用或禁用账号；禁止自禁用并保护最后一个平台管理员。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public UserResponse changeStatus(
            String userId,
            UserStatusRequest request,
            IdentityPrincipal actor,
            AuditContext auditContext
    ) {
        if (!request.enabled() && actor.userId().equals(userId)) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.SELF_DISABLE_FORBIDDEN, "不能禁用当前登录账号"
            );
        }
        lockAdministratorInvariant();
        UserRecord current = requireUserForUpdate(userId);
        requireActive(current);
        protectLastAdministrator(current, new HashSet<>(roleMapper.selectRoleCodesByUserId(userId)), request.enabled());
        if (userMapper.updateStatusIfVersionMatches(userId, request.enabled(), request.version()) != 1) {
            throw optimisticConflict();
        }
        if (!request.enabled()) {
            sessionService.revokeAll(userId);
        }
        appendAudit(actor, request.enabled() ? "USER_ENABLED" : "USER_DISABLED", userId, auditContext);
        return userQueryService.requireUser(userId);
    }

    /**
     * 管理员重置密码并立即撤销用户全部会话。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public UserResponse resetPassword(
            String userId,
            PasswordResetRequest request,
            IdentityPrincipal actor,
            AuditContext auditContext
    ) {
        passwordPolicy.validate(request.temporaryPassword());
        requireUserForUpdate(userId);
        if (userMapper.resetPasswordIfVersionMatches(
                userId, passwordEncoder.encode(request.temporaryPassword()), request.version()
        ) != 1) {
            throw optimisticConflict();
        }
        sessionService.revokeAll(userId);
        appendAudit(actor, "USER_PASSWORD_RESET", userId, auditContext);
        return userQueryService.requireUser(userId);
    }

    /**
     * 批准时绑定组织和角色，拒绝时保持无权限并撤销可能存在的会话。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public UserResponse approveUser(
            String userId,
            UserApprovalRequest request,
            IdentityPrincipal actor,
            AuditContext auditContext
    ) {
        UserRecord current = requireUserForUpdate(userId);
        if (!UserStatus.PENDING.name().equals(current.getUserStatus())) {
            throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT, "仅待审批账号可执行审批");
        }
        String tenantId = null;
        List<RoleRecord> roles = List.of();
        List<String> workspaceIds = List.of();
        UserStatus targetStatus = UserStatus.REJECTED;
        if (request.approved()) {
            if (request.tenantId() == null || request.roleCodes() == null || request.roleCodes().isEmpty()) {
                throw new BusinessException(
                        HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "批准账号时必须选择组织和角色"
                );
            }
            TenantResponse tenant = organizationService.requireEnabledTenantForUpdate(request.tenantId());
            roles = resolveAndValidateRoles(tenant, request.roleCodes());
            workspaceIds = workspaceService.resolveEnabledWorkspaceIds(request.workspaceCodes());
            tenantId = tenant.id();
            targetStatus = UserStatus.ACTIVE;
        }
        if (userMapper.updateApprovalIfVersionMatches(
                userId, tenantId, targetStatus.name(), request.approved(), request.version()
        ) != 1) {
            throw optimisticConflict();
        }
        roleMapper.deleteRolesByUserId(userId);
        workspaceService.replaceUserWorkspaces(userId, workspaceIds);
        if (request.approved()) {
            insertRoles(userId, roles);
        } else {
            sessionService.revokeAll(userId);
        }
        appendAudit(actor, request.approved() ? "USER_APPROVED" : "USER_REJECTED", userId, auditContext);
        return userQueryService.requireUser(userId);
    }

    /**
     * 验证当前密码后更新密码并撤销全部旧会话。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public void changeOwnPassword(String userId, String currentPassword, String newPassword, AuditContext auditContext) {
        passwordPolicy.validate(newPassword);
        UserRecord current = requireUserForUpdate(userId);
        if (!passwordEncoder.matches(
                passwordPolicy.safeVerificationValue(currentPassword), current.getPasswordHash()
        )) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.INVALID_CREDENTIALS, "当前密码不正确");
        }
        userMapper.updatePassword(userId, passwordEncoder.encode(newPassword), false);
        sessionService.revokeAll(userId);
        auditService.append(userId, current.getUsername(), current.getTenantId(), "PASSWORD_CHANGED",
                "USER", userId, "SUCCESS", auditContext);
    }

    /**
     * 邮箱验证码通过后重置密码；无论客户端通道都立即撤销旧会话。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public void resetPasswordByVerifiedEmail(String emailValue, String newPassword, AuditContext auditContext) {
        passwordPolicy.validate(newPassword);
        String email = IdentityNormalizer.email(emailValue);
        UserRecord current = userMapper.selectByEmailForUpdate(email);
        if (current == null || !UserStatus.ACTIVE.name().equals(current.getUserStatus())) {
            throw invalidVerificationCode();
        }
        userMapper.updatePassword(current.getUserId(), passwordEncoder.encode(newPassword), false);
        sessionService.revokeAll(current.getUserId());
        auditService.append(current.getUserId(), current.getUsername(), current.getTenantId(), "PASSWORD_RECOVERED",
                "USER", current.getUserId(), "SUCCESS", auditContext);
    }

    /**
     * 空库引导唯一平台管理员；调用方必须先完成环境变量 fail-fast 校验。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public UserResponse bootstrapAdministrator(
            String usernameValue,
            String emailValue,
            String displayName,
            String password
    ) {
        if (userMapper.countAllUsers() != 0) {
            return null;
        }
        passwordPolicy.validate(password);
        UserRecord record = newUserRecord(
                UUID.randomUUID().toString(), HEADQUARTERS_TENANT_ID,
                IdentityNormalizer.username(usernameValue), IdentityNormalizer.email(emailValue),
                IdentityNormalizer.displayText(displayName, 96, "显示名"), passwordEncoder.encode(password),
                UserStatus.ACTIVE, true, true
        );
        List<RoleRecord> roles = roleMapper.selectRolesByCodes(Set.of(RoleCode.PLATFORM_ADMIN.name()));
        insertUserAndRoles(record, roles);
        auditService.append(record.getUserId(), record.getUsername(), record.getTenantId(),
                "BOOTSTRAP_ADMIN_CREATED", "USER", record.getUserId(), "SUCCESS",
                new AuditContext("local-startup", "bootstrap", "bootstrap"));
        return userQueryService.requireUser(record.getUserId());
    }

    /**
     * 查询用户总数，供启动引导器决定是否强制要求环境凭据。
     */
    @Transactional(readOnly = true, timeout = 5)
    public long countUsers() {
        return userMapper.countAllUsers();
    }

    private List<RoleRecord> resolveAndValidateRoles(TenantResponse tenant, Set<String> requestedRoleCodes) {
        Set<RoleCode> parsed = new HashSet<>();
        try {
            for (String code : requestedRoleCodes) {
                parsed.add(RoleCode.valueOf(code.trim().toUpperCase(Locale.ROOT)));
            }
        } catch (RuntimeException exception) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "包含未知角色代码");
        }
        roleAssignmentPolicy.validate(TenantType.valueOf(tenant.type()), parsed);
        Set<String> stableCodes = parsed.stream().map(Enum::name).collect(Collectors.toSet());
        List<RoleRecord> records = roleMapper.selectRolesByCodes(stableCodes);
        if (records.size() != stableCodes.size()) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "角色配置不完整");
        }
        return records;
    }

    private void protectLastAdministrator(UserRecord current, Set<String> targetRoles, boolean targetEnabled) {
        Set<String> currentRoles = new HashSet<>(roleMapper.selectRoleCodesByUserId(current.getUserId()));
        if (!current.isEnabled() || !currentRoles.contains(RoleCode.PLATFORM_ADMIN.name())) {
            return;
        }
        if (targetEnabled && targetRoles.contains(RoleCode.PLATFORM_ADMIN.name())) {
            return;
        }
        // 已持有稳定不变量锁；当前读再锁定管理员账号行，避免可重复读快照看到过期数量。
        if (roleMapper.selectEnabledPlatformAdminIdsForUpdate().size() <= 1) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.LAST_ADMIN_PROTECTED, "系统必须至少保留一个启用的平台管理员"
            );
        }
    }

    private void lockAdministratorInvariant() {
        // 必须早于任何用户行锁获取，所有编辑、启禁请求均遵循相同锁顺序。
        roleMapper.lockRoleByCode(RoleCode.PLATFORM_ADMIN.name());
    }

    private UserRecord requireUserForUpdate(String userId) {
        UserRecord record = userMapper.selectByIdForUpdate(userId);
        if (record == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "账号不存在");
        }
        return record;
    }

    private void requireActive(UserRecord record) {
        if (!UserStatus.ACTIVE.name().equals(record.getUserStatus())) {
            throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT, "待审批或已拒绝账号不能直接编辑");
        }
    }

    private void ensureIdentityAvailable(String username, String email, String userId) {
        if (userMapper.countUsernameExcludingUser(username, userId) > 0
                || userMapper.countEmailExcludingUser(email, userId) > 0) {
            throw identityConflict();
        }
    }

    private UserRecord newUserRecord(
            String userId,
            String tenantId,
            String username,
            String email,
            String displayName,
            String passwordHash,
            UserStatus status,
            boolean enabled,
            boolean mustChangePassword
    ) {
        UserRecord record = new UserRecord();
        record.setUserId(userId);
        record.setTenantId(tenantId);
        record.setUsername(username);
        record.setEmail(email);
        record.setDisplayName(displayName);
        record.setPasswordHash(passwordHash);
        record.setEnabled(enabled);
        record.setMustChangePassword(mustChangePassword);
        record.setUserStatus(status.name());
        return record;
    }

    private void insertUserAndRoles(UserRecord record, List<RoleRecord> roles) {
        try {
            userMapper.insert(record);
            insertRoles(record.getUserId(), roles);
        } catch (DataIntegrityViolationException exception) {
            throw identityConflict();
        }
    }

    private void replaceRoles(String userId, List<RoleRecord> roles) {
        roleMapper.deleteRolesByUserId(userId);
        insertRoles(userId, roles);
    }

    private void insertRoles(String userId, List<RoleRecord> roles) {
        if (!roles.isEmpty()) {
            roleMapper.insertUserRoles(userId, roles.stream().map(RoleRecord::getRoleId).toList());
        }
    }

    private Set<String> roleCodeStrings(List<RoleRecord> roles) {
        return roles.stream().map(RoleRecord::getRoleCode).collect(Collectors.toSet());
    }

    private void appendAudit(IdentityPrincipal actor, String action, String userId, AuditContext context) {
        auditService.append(actor.userId(), actor.username(), actor.tenantId(), action,
                "USER", userId, "SUCCESS", context);
    }

    private BusinessException identityConflict() {
        return new BusinessException(HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT, "用户名或邮箱已被使用");
    }

    private BusinessException optimisticConflict() {
        return new BusinessException(
                HttpStatus.CONFLICT, ErrorCode.OPTIMISTIC_LOCK_CONFLICT, "账号已被其他管理员修改，请刷新后重试"
        );
    }

    private BusinessException invalidVerificationCode() {
        return new BusinessException(HttpStatus.BAD_REQUEST, "VERIFICATION_CODE_INVALID", "验证码无效或已过期");
    }
}
