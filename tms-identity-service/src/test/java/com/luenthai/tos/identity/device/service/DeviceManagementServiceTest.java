package com.luenthai.tos.identity.device.service;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class DeviceManagementServiceTest {

    private DeviceMapper mapper;
    private DeviceManagementService service;

    @BeforeEach
    void setUp() {
        mapper = mock(DeviceMapper.class);
        service = new DeviceManagementService(mapper, mock(AuditService.class));
    }

    @Test
    void crossTenantBindingCannotBeRevokedByCurrentUser() {
        DeviceBindingRecord binding = binding("tenant-other", "user-1");
        when(mapper.selectBindingByIdForUpdate("binding-1")).thenReturn(binding);

        assertThrows(BusinessException.class, () -> service.revokeOwnDevice(
                principal(), "binding-1", audit()
        ));
        verify(mapper, never()).revokeOwnedBinding(any(), any(), any(), any());
    }

    @Test
    void ownRevocationImmediatelyInvalidatesAllDerivedTokens() {
        DeviceBindingRecord binding = binding("tenant-1", "user-1");
        when(mapper.selectBindingByIdForUpdate("binding-1")).thenReturn(binding);
        when(mapper.revokeOwnedBinding(any(), any(), any(), any())).thenReturn(1);

        service.revokeOwnDevice(principal(), "binding-1", audit());

        verify(mapper).revokeHelperTokensByBinding(org.mockito.ArgumentMatchers.eq("binding-1"), any(Instant.class));
    }

    private DeviceBindingRecord binding(String tenantId, String userId) {
        DeviceBindingRecord binding = new DeviceBindingRecord();
        binding.setBindingId("binding-1");
        binding.setTenantId(tenantId);
        binding.setUserId(userId);
        binding.setBindingStatus("ACTIVE");
        return binding;
    }

    private IdentityPrincipal principal() {
        return new IdentityPrincipal(
                "user-1", "jane.user", "tenant-1", "HEADQUARTERS", List.of("TOS_BUSINESS"),
                List.of(PermissionCode.DEVICE_SELF_MANAGE), false
        );
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "trace-1");
    }
}
