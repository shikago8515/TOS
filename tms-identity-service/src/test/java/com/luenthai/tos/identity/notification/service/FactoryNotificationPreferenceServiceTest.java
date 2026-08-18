package com.luenthai.tos.identity.notification.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.dto.FactoryNotificationPreferencesResponse;
import com.luenthai.tos.identity.notification.dto.FactoryNotificationPreferencesUpdateRequest;
import com.luenthai.tos.identity.notification.mapper.FactoryNotificationSubscriptionMapper;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.service.OrganizationService;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** 个人主页工厂订阅与邮件开关的主体权限和原子替换测试。 */
class FactoryNotificationPreferenceServiceTest {

    private static final String USER_ID = "11111111-1111-4111-8111-111111111111";
    private static final String TENANT_ID = "22222222-2222-4222-8222-222222222222";
    private static final String FACTORY_ID = "33333333-3333-4333-8333-333333333333";
    private FactoryNotificationSubscriptionMapper mapper;
    private OrganizationService organizationService;
    private AuditService auditService;
    private FactoryNotificationPreferenceService service;

    @BeforeEach
    void setUp() {
        mapper = mock(FactoryNotificationSubscriptionMapper.class);
        organizationService = mock(OrganizationService.class);
        auditService = mock(AuditService.class);
        service = new FactoryNotificationPreferenceService(mapper, organizationService, auditService);
    }

    @Test
    void atomicallyReplacesFactoriesAndPersistsEmailOptInForCurrentBusinessUser() {
        when(mapper.lockSubscriber(USER_ID)).thenReturn(USER_ID);
        when(organizationService.listEnabledFactories()).thenReturn(List.of(factory()));

        FactoryNotificationPreferencesResponse response = service.update(
                principal(), new FactoryNotificationPreferencesUpdateRequest(List.of(FACTORY_ID), true),
                new AuditContext("127.0.0.1", "test", "trace-1")
        );

        assertEquals(true, response.emailEnabled());
        assertEquals(true, response.factories().getFirst().selected());
        verify(mapper).deleteBySubscriber(USER_ID);
        verify(mapper).insertBatch(USER_ID, List.of(FACTORY_ID));
        verify(mapper).upsertEmailEnabled(USER_ID, true);
        verify(auditService).append(
                eq(USER_ID), eq("business.user"), eq(TENANT_ID),
                eq("FACTORY_NOTIFICATION_PREFERENCES_UPDATED"), eq("USER"), eq(USER_ID),
                eq("SUCCESS"), any(AuditContext.class)
        );
    }

    @Test
    void rejectsAnAdministratorBecausePreferencesArePersonalToBusinessUsers() {
        IdentityPrincipal administrator = new IdentityPrincipal(
                USER_ID, "admin", TENANT_ID, "HEADQUARTERS",
                List.of("PLATFORM_ADMIN"), List.of("iam.user.manage"), false
        );

        BusinessException error = assertThrows(
                BusinessException.class,
                () -> service.update(
                        administrator,
                        new FactoryNotificationPreferencesUpdateRequest(List.of(), false),
                        new AuditContext("127.0.0.1", "test", "trace-2")
                )
        );

        assertEquals(ErrorCode.ACCESS_DENIED, error.getErrorCode());
    }

    private IdentityPrincipal principal() {
        return new IdentityPrincipal(
                USER_ID, "business.user", TENANT_ID, "HEADQUARTERS",
                List.of("TOS_BUSINESS"), List.of("tos.portal.use"), false
        );
    }

    private TenantResponse factory() {
        return new TenantResponse(
                FACTORY_ID, "DG", "东莞工厂", "FACTORY", true,
                Instant.parse("2026-01-01T00:00:00Z"), 1L
        );
    }
}
