package com.luenthai.tos.identity.user.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.auth.service.SessionService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.RoleCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.service.PasswordPolicy;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.service.OrganizationService;
import com.luenthai.tos.identity.user.dto.UserCreateRequest;
import com.luenthai.tos.identity.user.dto.UserUpdateRequest;
import com.luenthai.tos.identity.user.mapper.RoleMapper;
import com.luenthai.tos.identity.user.mapper.UserMapper;
import com.luenthai.tos.identity.user.model.UserRecord;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * 验证创建和编辑都在 Service 层强制执行组织角色不变量。
 */
class UserCommandServiceInvariantTest {

    private UserMapper userMapper;
    private OrganizationService organizationService;
    private UserCommandService service;

    @BeforeEach
    void setUp() {
        userMapper = mock(UserMapper.class);
        RoleMapper roleMapper = mock(RoleMapper.class);
        WorkspaceService workspaceService = mock(WorkspaceService.class);
        organizationService = mock(OrganizationService.class);
        service = new UserCommandService(
                userMapper,
                roleMapper,
                workspaceService,
                organizationService,
                new RoleAssignmentPolicy(),
                mock(PasswordEncoder.class),
                new PasswordPolicy(),
                mock(SessionService.class),
                mock(AuditService.class),
                mock(UserQueryService.class)
        );
    }

    @Test
    void createFactoryCannotReceivePortalRole() {
        when(organizationService.requireEnabledTenantForUpdate("factory-1"))
                .thenReturn(tenant("factory-1", "FACTORY"));
        UserCreateRequest request = new UserCreateRequest(
                "factory.user", "factory.user@example.test", "Factory User", "factory-1",
                Set.of(RoleCode.TOS_BUSINESS.name()), Set.of(), "StrongPassw0rd!"
        );

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.createUser(request, actor(), audit())
        );

        assertEquals(ErrorCode.TENANT_ROLE_MISMATCH, exception.getErrorCode());
        verify(userMapper, never()).insert(any(UserRecord.class));
    }

    @Test
    void editHeadquartersCannotBindFactoryCloud() {
        UserRecord current = new UserRecord();
        current.setUserId("user-1");
        current.setUsername("business.user");
        current.setEmail("business.user@example.test");
        current.setEnabled(true);
        current.setUserStatus("ACTIVE");
        when(userMapper.selectByIdForUpdate("user-1")).thenReturn(current);
        when(organizationService.requireEnabledTenantForUpdate("hq-1"))
                .thenReturn(tenant("hq-1", "HEADQUARTERS"));
        UserUpdateRequest request = new UserUpdateRequest(
                "business.user", "business.user@example.test", "Business User", "hq-1",
                Set.of(RoleCode.FACTORY_CLOUD.name()), Set.of(), 0
        );

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.updateUser("user-1", request, actor(), audit())
        );

        assertEquals(ErrorCode.TENANT_ROLE_MISMATCH, exception.getErrorCode());
        verify(userMapper, never()).updateProfileIfVersionMatches(any(UserRecord.class));
    }

    private TenantResponse tenant(String id, String type) {
        return new TenantResponse(id, id.toUpperCase(), id, type, true, null, 0);
    }

    private IdentityPrincipal actor() {
        return new IdentityPrincipal("admin", "admin", "hq-1", "HEADQUARTERS",
                List.of(RoleCode.PLATFORM_ADMIN.name()), List.of("iam.user.manage"), false);
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "trace");
    }
}
