package com.luenthai.tos.identity.organization.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.model.TenantType;
import com.luenthai.tos.identity.common.service.IdentityNormalizer;
import com.luenthai.tos.identity.organization.dto.TenantCreateRequest;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.dto.TenantStatusRequest;
import com.luenthai.tos.identity.organization.dto.TenantUpdateRequest;
import com.luenthai.tos.identity.organization.mapper.TenantMapper;
import com.luenthai.tos.identity.organization.model.TenantRecord;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.util.List;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 总部与工厂组织用例服务。
 */
@Service
public class OrganizationService {

    private final TenantMapper tenantMapper;
    private final AuditService auditService;
    private final UserQueryService userQueryService;

    public OrganizationService(
            TenantMapper tenantMapper,
            AuditService auditService,
            UserQueryService userQueryService
    ) {
        this.tenantMapper = tenantMapper;
        this.auditService = auditService;
        this.userQueryService = userQueryService;
    }

    /**
     * 查询稳定排序的组织列表。
     */
    @Transactional(readOnly = true, timeout = 8)
    public List<TenantResponse> listTenants() {
        return tenantMapper.selectAllOrdered().stream().map(this::toResponse).toList();
    }

    /** 返回可供业务人员订阅的全部启用工厂。 */
    @Transactional(readOnly = true, timeout = 5)
    public List<TenantResponse> listEnabledFactories() {
        return tenantMapper.selectEnabledByType(TenantType.FACTORY.name()).stream()
                .map(this::toResponse)
                .toList();
    }

    /** 校验工厂仍存在且启用，供外部上传事件建立可信来源。 */
    @Transactional(readOnly = true, timeout = 5)
    public TenantResponse requireEnabledFactory(String tenantId) {
        TenantRecord tenant = tenantMapper.selectById(tenantId);
        if (tenant == null || !tenant.isEnabled() || !TenantType.FACTORY.name().equals(tenant.getTenantType())) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT, "上传账号未归属启用工厂"
            );
        }
        return toResponse(tenant);
    }

    /**
     * 创建组织并通过唯一键防止并发重复代码。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public TenantResponse createTenant(
            TenantCreateRequest request,
            IdentityPrincipal actor,
            AuditContext auditContext
    ) {
        TenantRecord record = new TenantRecord();
        record.setTenantId(UUID.randomUUID().toString());
        record.setTenantCode(IdentityNormalizer.tenantCode(request.code()));
        record.setTenantName(IdentityNormalizer.displayText(request.name(), 128, "组织名称"));
        record.setTenantType(request.type().name());
        record.setEnabled(true);
        try {
            tenantMapper.insert(record);
        } catch (DuplicateKeyException exception) {
            throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT, "组织代码已存在");
        }
        auditService.append(
                actor.userId(), actor.username(), actor.tenantId(), "TENANT_CREATED",
                "TENANT", record.getTenantId(), "SUCCESS", auditContext
        );
        return toResponse(tenantMapper.selectById(record.getTenantId()));
    }

    /**
     * 编辑组织基础资料；数据库唯一键负责并发情况下的组织代码去重。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public TenantResponse updateTenant(
            String tenantId,
            TenantUpdateRequest request,
            IdentityPrincipal actor,
            AuditContext auditContext
    ) {
        requireTenantForUpdate(tenantId);
        String tenantCode = IdentityNormalizer.tenantCode(request.code());
        String tenantName = IdentityNormalizer.displayText(request.name(), 128, "组织名称");
        int affected;
        try {
            affected = tenantMapper.updateDetailsIfVersionMatches(
                    tenantId, tenantCode, tenantName, request.version()
            );
        } catch (DuplicateKeyException exception) {
            throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT, "组织代码已存在");
        }
        if (affected != 1) {
            throw optimisticConflict();
        }
        appendAudit(actor, "TENANT_UPDATED", tenantId, auditContext);
        return toResponse(tenantMapper.selectById(tenantId));
    }

    /**
     * 启用或停用组织；停用后不再允许新账号绑定该组织。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public TenantResponse changeTenantStatus(
            String tenantId,
            TenantStatusRequest request,
            IdentityPrincipal actor,
            AuditContext auditContext
    ) {
        requireTenantForUpdate(tenantId);
        if (tenantMapper.updateStatusIfVersionMatches(tenantId, request.enabled(), request.version()) != 1) {
            throw optimisticConflict();
        }
        appendAudit(actor, request.enabled() ? "TENANT_ENABLED" : "TENANT_DISABLED", tenantId, auditContext);
        return toResponse(tenantMapper.selectById(tenantId));
    }

    /**
     * 删除未绑定账号的工厂组织；总部组织作为系统边界不可删除。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public void deleteTenant(
            String tenantId,
            long version,
            IdentityPrincipal actor,
            AuditContext auditContext
    ) {
        TenantRecord tenant = requireTenantForUpdate(tenantId);
        if ("HEADQUARTERS".equals(tenant.getTenantType())) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.TENANT_DELETE_PROTECTED, "总部组织不可删除"
            );
        }
        // 组织行锁会让并发账号绑定等待；账号计数与删除因此处于同一稳定边界内。
        if (userQueryService.hasUsersInTenant(tenantId)) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.TENANT_NOT_EMPTY, "组织下仍有账号，请先迁移或删除账号"
            );
        }
        if (tenantMapper.deleteIfVersionMatches(tenantId, version) != 1) {
            throw optimisticConflict();
        }
        appendAudit(actor, "TENANT_DELETED", tenantId, auditContext);
    }

    /**
     * 锁定并返回可分配账号的启用组织，供用户领域维护跨表不变量。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public TenantResponse requireEnabledTenantForUpdate(String tenantId) {
        TenantRecord tenant = requireTenantForUpdate(tenantId);
        if (!tenant.isEnabled()) {
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "组织不存在或已停用");
        }
        return toResponse(tenant);
    }

    private TenantRecord requireTenantForUpdate(String tenantId) {
        TenantRecord tenant = tenantMapper.selectByIdForUpdate(tenantId);
        if (tenant == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "组织不存在");
        }
        return tenant;
    }

    private void appendAudit(
            IdentityPrincipal actor,
            String action,
            String tenantId,
            AuditContext auditContext
    ) {
        auditService.append(
                actor.userId(), actor.username(), actor.tenantId(), action,
                "TENANT", tenantId, "SUCCESS", auditContext
        );
    }

    private BusinessException optimisticConflict() {
        return new BusinessException(
                HttpStatus.CONFLICT, ErrorCode.OPTIMISTIC_LOCK_CONFLICT, "组织已被其他管理员修改，请刷新后重试"
        );
    }

    private TenantResponse toResponse(TenantRecord record) {
        return new TenantResponse(
                record.getTenantId(), record.getTenantCode(), record.getTenantName(), record.getTenantType(),
                record.isEnabled(), record.getCreatedAt(), record.getVersion()
        );
    }
}
