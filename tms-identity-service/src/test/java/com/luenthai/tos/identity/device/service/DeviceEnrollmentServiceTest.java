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
import com.luenthai.tos.identity.device.config.DeviceIdentityProperties;
import com.luenthai.tos.identity.device.dto.DeviceChallengeCompleteRequest;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.DeviceChallengeRecord;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class DeviceEnrollmentServiceTest {

    private DeviceMapper mapper;
    private DeviceBindingProvisioner provisioner;
    private DeviceEnrollmentService service;

    @BeforeEach
    void setUp() {
        mapper = mock(DeviceMapper.class);
        provisioner = mock(DeviceBindingProvisioner.class);
        DeviceIdentityProperties properties = new DeviceIdentityProperties(
                Duration.ofMinutes(2), Duration.ofMinutes(10), Duration.ofMinutes(15),
                Duration.ofSeconds(5), "/#/settings/devices/pair",
                "01234567890123456789012345678901", Duration.ofDays(7), Duration.ofDays(30), 1000
        );
        service = new DeviceEnrollmentService(
                mapper, new DeviceCryptography(), new DevicePolicy(properties), provisioner,
                mock(AuditService.class)
        );
    }

    @Test
    void challengeCannotBeCompletedByAnotherTenant() {
        DeviceChallengeRecord challenge = challenge();
        challenge.setTenantId("tenant-other");
        when(mapper.selectChallengeForUpdate("challenge-1")).thenReturn(challenge);

        assertThrows(BusinessException.class, () -> service.enroll(
                principal(), new DeviceChallengeCompleteRequest("challenge-1", "nonce-value", "signature"), audit()
        ));
        verify(provisioner, never()).provision(any(), any(), any(), any(), any(), any(), any(), any(), any());
    }

    @Test
    void consumedChallengeCannotBeReplayed() {
        DeviceChallengeRecord challenge = challenge();
        challenge.setConsumedAt(Instant.now().minusSeconds(1));
        when(mapper.selectChallengeForUpdate("challenge-1")).thenReturn(challenge);

        assertThrows(BusinessException.class, () -> service.enroll(
                principal(), new DeviceChallengeCompleteRequest("challenge-1", "nonce-value", "signature"), audit()
        ));
        verify(provisioner, never()).provision(any(), any(), any(), any(), any(), any(), any(), any(), any());
    }

    private DeviceChallengeRecord challenge() {
        DeviceChallengeRecord challenge = new DeviceChallengeRecord();
        challenge.setChallengeId("challenge-1");
        challenge.setChallengePurpose("ENROLL");
        challenge.setTenantId("tenant-1");
        challenge.setUserId("user-1");
        challenge.setNonceHash(new DeviceCryptography().hashSecret("nonce-value"));
        challenge.setExpiresAt(Instant.now().plusSeconds(60));
        return challenge;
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
