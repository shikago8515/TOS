package com.luenthai.tos.identity.organization.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.TenantType;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.dto.TenantStatusRequest;
import com.luenthai.tos.identity.organization.dto.TenantUpdateRequest;
import com.luenthai.tos.identity.organization.mapper.TenantMapper;
import com.luenthai.tos.identity.organization.model.TenantRecord;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DuplicateKeyException;

/**
 * 组织维护用例的标准化、唯一代码和乐观锁测试。
 */
class OrganizationServiceTest {

    private TenantMapper tenantMapper;
    private AuditService auditService;
    private UserQueryService userQueryService;
    private OrganizationService service;

    @BeforeEach
    void setUp() {
        tenantMapper = mock(TenantMapper.class);
        auditService = mock(AuditService.class);
        userQueryService = mock(UserQueryService.class);
        service = new OrganizationService(tenantMapper, auditService, userQueryService);
    }

    @Test
    void updateNormalizesCodeAndIncrementsThroughVersionedMapper() {
        when(tenantMapper.selectByIdForUpdate("tenant-1")).thenReturn(tenant("tenant-1", "OLD", "Old", 3));
        when(tenantMapper.updateDetailsIfVersionMatches(
                "tenant-1", "DG-FACTORY", "东莞工厂", 3
        )).thenReturn(1);
        when(tenantMapper.selectById("tenant-1")).thenReturn(tenant("tenant-1", "DG-FACTORY", "东莞工厂", 4));

        TenantResponse response = service.updateTenant(
                "tenant-1",
                new TenantUpdateRequest(" dg-factory ", " 东莞工厂 ", 3),
                actor(), audit()
        );

        assertEquals("DG-FACTORY", response.code());
        assertEquals("东莞工厂", response.name());
        assertEquals(4, response.version());
        verify(auditService).append(
                "admin", "admin", "hq-1", "TENANT_UPDATED",
                "TENANT", "tenant-1", "SUCCESS", audit()
        );
    }

    @Test
    void duplicateCodeReturnsStableConflict() {
        when(tenantMapper.selectByIdForUpdate("tenant-1")).thenReturn(tenant("tenant-1", "OLD", "Old", 3));
        when(tenantMapper.updateDetailsIfVersionMatches(
                "tenant-1", "DUPLICATE", "东莞工厂", 3
        )).thenThrow(new DuplicateKeyException("duplicate"));

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.updateTenant(
                        "tenant-1",
                        new TenantUpdateRequest("duplicate", "东莞工厂", 3),
                        actor(), audit()
                )
        );

        assertEquals(ErrorCode.RESOURCE_CONFLICT, exception.getErrorCode());
    }

    @Test
    void statusChangeRejectsStaleVersion() {
        when(tenantMapper.selectByIdForUpdate("tenant-1")).thenReturn(tenant("tenant-1", "DG", "东莞", 4));
        when(tenantMapper.updateStatusIfVersionMatches("tenant-1", false, 3)).thenReturn(0);

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.changeTenantStatus(
                        "tenant-1", new TenantStatusRequest(false, 3), actor(), audit()
                )
        );

        assertEquals(ErrorCode.OPTIMISTIC_LOCK_CONFLICT, exception.getErrorCode());
    }

    @Test
    void deleteRemovesUnassignedFactoryAndWritesAudit() {
        when(tenantMapper.selectByIdForUpdate("tenant-1"))
                .thenReturn(tenant("tenant-1", "DG", "东莞", TenantType.FACTORY, 3));
        when(userQueryService.hasUsersInTenant("tenant-1")).thenReturn(false);
        when(tenantMapper.deleteIfVersionMatches("tenant-1", 3)).thenReturn(1);

        service.deleteTenant("tenant-1", 3, actor(), audit());

        verify(tenantMapper).deleteIfVersionMatches("tenant-1", 3);
        verify(auditService).append(
                "admin", "admin", "hq-1", "TENANT_DELETED",
                "TENANT", "tenant-1", "SUCCESS", audit()
        );
    }

    @Test
    void deleteProtectsHeadquartersOrganization() {
        when(tenantMapper.selectByIdForUpdate("hq-1"))
                .thenReturn(tenant("hq-1", "HEADQUARTERS", "总部", TenantType.HEADQUARTERS, 2));

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.deleteTenant("hq-1", 2, actor(), audit())
        );

        assertEquals(ErrorCode.TENANT_DELETE_PROTECTED, exception.getErrorCode());
    }

    @Test
    void deleteRejectsOrganizationWithAssignedAccounts() {
        when(tenantMapper.selectByIdForUpdate("tenant-1"))
                .thenReturn(tenant("tenant-1", "DG", "东莞", TenantType.FACTORY, 3));
        when(userQueryService.hasUsersInTenant("tenant-1")).thenReturn(true);

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.deleteTenant("tenant-1", 3, actor(), audit())
        );

        assertEquals(ErrorCode.TENANT_NOT_EMPTY, exception.getErrorCode());
    }

    private TenantRecord tenant(String id, String code, String name, long version) {
        return tenant(id, code, name, TenantType.FACTORY, version);
    }

    private TenantRecord tenant(String id, String code, String name, TenantType type, long version) {
        TenantRecord record = new TenantRecord();
        record.setTenantId(id);
        record.setTenantCode(code);
        record.setTenantName(name);
        record.setTenantType(type.name());
        record.setEnabled(true);
        record.setVersion(version);
        return record;
    }

    private IdentityPrincipal actor() {
        return new IdentityPrincipal(
                "admin", "admin", "hq-1", TenantType.HEADQUARTERS.name(),
                List.of("PLATFORM_ADMIN"), List.of("iam.user.manage"), false
        );
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "trace");
    }
}
