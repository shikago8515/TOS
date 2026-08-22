package com.luenthai.tos.identity.profile.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.profile.dto.ProfileOverviewResponse;
import com.luenthai.tos.identity.profile.dto.ProfileUpdateRequest;
import com.luenthai.tos.identity.profile.mapper.ProfileMapper;
import com.luenthai.tos.identity.profile.model.ProfileOverviewRecord;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * 个人主页主体归属、乐观锁和当前会话保护单元测试。
 */
class ProfileServiceTest {

    private ProfileMapper profileMapper;
    private AuditService auditService;
    private ProfileQueryService queryService;
    private ProfileCommandService commandService;

    @BeforeEach
    void setUp() {
        profileMapper = mock(ProfileMapper.class);
        auditService = mock(AuditService.class);
        queryService = new ProfileQueryService(profileMapper);
        commandService = new ProfileCommandService(profileMapper, queryService, auditService);
    }

    @Test
    void overviewAlwaysUsesAuthenticatedUserId() {
        ProfileOverviewRecord record = overviewRecord();
        when(profileMapper.selectOverviewByUserId("user-1")).thenReturn(record);
        when(profileMapper.selectRoleCodesByUserId("user-1")).thenReturn(List.of("TOS_BUSINESS"));
        when(profileMapper.selectPermissionCodesByUserId("user-1")).thenReturn(List.of("tos.portal.use"));
        when(profileMapper.countActiveSessionsByUserId(eq("user-1"), any(Instant.class))).thenReturn(2);

        ProfileOverviewResponse response = queryService.overview(principal());

        assertEquals("user-1", response.id());
        assertEquals("Factory A", response.tenantName());
        assertEquals(2, response.activeSessionCount());
        verify(profileMapper).selectOverviewByUserId("user-1");
    }

    @Test
    void displayNameUpdateUsesPrincipalAndOptimisticVersion() {
        when(profileMapper.updateDisplayNameIfVersionMatches("user-1", "更新姓名", 4L)).thenReturn(1);
        when(profileMapper.selectOverviewByUserId("user-1")).thenReturn(overviewRecord());
        when(profileMapper.selectRoleCodesByUserId("user-1")).thenReturn(List.of("TOS_BUSINESS"));
        when(profileMapper.selectPermissionCodesByUserId("user-1")).thenReturn(List.of("tos.portal.use"));

        commandService.updateProfile(principal(), new ProfileUpdateRequest(" 更新姓名 ", 4L), audit());

        verify(profileMapper).updateDisplayNameIfVersionMatches("user-1", "更新姓名", 4L);
        verify(auditService).append(
                eq("user-1"), eq("factory.user"), eq("tenant-1"),
                eq("PROFILE_DISPLAY_NAME_UPDATED"), eq("USER"), eq("user-1"), eq("SUCCESS"), any()
        );
    }

    @Test
    void cannotRevokeCurrentOrAnotherUsersSession() {
        String currentSessionId = "11111111-1111-1111-1111-111111111111";
        BusinessException currentError = assertThrows(BusinessException.class, () ->
                commandService.revokeSession(principal(), currentSessionId, currentSessionId, audit())
        );
        assertEquals(ErrorCode.CURRENT_SESSION_PROTECTED, currentError.getErrorCode());
        verify(profileMapper, never()).revokeSessionByIdForUser(any(), any(), any(), any());

        String foreignSessionId = "22222222-2222-2222-2222-222222222222";
        when(profileMapper.revokeSessionByIdForUser(
                eq("user-1"), eq(foreignSessionId), eq(currentSessionId), any(Instant.class)
        )).thenReturn(0);
        BusinessException foreignError = assertThrows(BusinessException.class, () ->
                commandService.revokeSession(principal(), currentSessionId, foreignSessionId, audit())
        );
        assertEquals(ErrorCode.RESOURCE_NOT_FOUND, foreignError.getErrorCode());
    }

    @Test
    void revokeOthersAlwaysExcludesCurrentSession() {
        String currentSessionId = "11111111-1111-1111-1111-111111111111";
        when(profileMapper.revokeOtherSessionsByUserId(
                eq("user-1"), eq(currentSessionId), any(Instant.class)
        )).thenReturn(3);

        assertEquals(
                3,
                commandService.revokeOtherSessions(principal(), currentSessionId, audit()).revokedCount()
        );
        verify(profileMapper).revokeOtherSessionsByUserId(
                eq("user-1"), eq(currentSessionId), any(Instant.class)
        );
    }

    @Test
    void activityLimitIsBoundedInsideService() {
        BusinessException error = assertThrows(
                BusinessException.class,
                () -> queryService.activities(principal(), 51)
        );
        assertEquals(ErrorCode.VALIDATION_FAILED, error.getErrorCode());
        verify(profileMapper, never()).selectActivitiesByUserId(any(), anyInt());
    }

    private IdentityPrincipal principal() {
        return new IdentityPrincipal(
                "user-1", "factory.user", "tenant-1", "FACTORY",
                List.of("TOS_BUSINESS"), List.of("tos.portal.use"), false
        );
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "trace");
    }

    private ProfileOverviewRecord overviewRecord() {
        ProfileOverviewRecord record = new ProfileOverviewRecord();
        record.setUserId("user-1");
        record.setUsername("factory.user");
        record.setEmail("factory.user@example.test");
        record.setDisplayName("Factory User");
        record.setTenantId("tenant-1");
        record.setTenantName("Factory A");
        record.setTenantType("FACTORY");
        record.setUserStatus("ACTIVE");
        record.setEnabled(true);
        record.setLastLoginAt(Instant.parse("2026-08-10T01:00:00Z"));
        record.setCreatedAt(Instant.parse("2026-01-01T00:00:00Z"));
        record.setVersion(4L);
        return record;
    }
}
