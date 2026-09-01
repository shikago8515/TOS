package com.luenthai.tos.identity.device.service;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DeviceRecord;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;

class DeviceBindingProvisionerTest {

    @Test
    void concurrentFirstEnrollmentReusesUniqueFingerprintWinner() {
        DeviceMapper mapper = mock(DeviceMapper.class);
        DeviceBindingProvisioner provisioner = new DeviceBindingProvisioner(mapper);
        DeviceRecord winner = activeDevice();
        DeviceBindingRecord binding = activeBinding();
        when(mapper.selectDeviceByFingerprintForUpdate("fingerprint")).thenReturn(winner);
        when(mapper.lockUserForDeviceBinding("user-1")).thenReturn("user-1");
        when(mapper.selectBindingByDeviceAndUserForUpdate("device-1", "user-1"))
                .thenReturn(binding);
        when(mapper.selectBindingByIdForUpdate("binding-1")).thenReturn(binding);

        DeviceBindingRecord result = provisioner.provision(
                "tenant-1", "user-1", "spki", "fingerprint", "Jane laptop", "win32",
                "1.2.3", "installation-1", Instant.parse("2026-08-29T00:00:00Z")
        );

        assertSame(binding, result);
        verify(mapper).insertDeviceIfAbsent(any(DeviceRecord.class));
        verify(mapper).updateActiveDeviceMetadata(winner);
        verify(mapper, never()).insertBinding(any(DeviceBindingRecord.class));
    }

    @Test
    void differentDeviceIsRejectedWhileUserHasActiveBinding() {
        DeviceMapper mapper = mock(DeviceMapper.class);
        DeviceBindingProvisioner provisioner = new DeviceBindingProvisioner(mapper);
        DeviceRecord candidate = activeDevice("device-2");
        DeviceBindingRecord occupied = activeBinding("binding-1", "device-1");
        when(mapper.selectDeviceByFingerprintForUpdate("fingerprint")).thenReturn(candidate);
        when(mapper.lockUserForDeviceBinding("user-1")).thenReturn("user-1");
        when(mapper.selectBindingByDeviceAndUserForUpdate("device-2", "user-1"))
                .thenReturn(null);
        when(mapper.selectActiveBindingByUserForUpdate("user-1")).thenReturn(occupied);

        BusinessException exception = assertThrows(BusinessException.class, () -> provisioner.provision(
                "tenant-1", "user-1", "spki", "fingerprint", "Jane desktop", "win32",
                "1.2.3", "installation-2", Instant.parse("2026-08-29T00:00:00Z")
        ));

        assertEquals(HttpStatus.CONFLICT, exception.getStatus());
        assertEquals(ErrorCode.DEVICE_BINDING_LIMIT_REACHED, exception.getErrorCode());
        assertEquals("当前账号已绑定另一台小助手，请先撤销后再连接", exception.getMessage());
        verify(mapper, never()).insertBinding(any(DeviceBindingRecord.class));
    }

    @Test
    void concurrentDifferentDeviceInsertReturnsStableConflict() {
        DeviceMapper mapper = mock(DeviceMapper.class);
        DeviceBindingProvisioner provisioner = new DeviceBindingProvisioner(mapper);
        DeviceRecord candidate = activeDevice("device-2");
        when(mapper.selectDeviceByFingerprintForUpdate("fingerprint")).thenReturn(candidate);
        when(mapper.lockUserForDeviceBinding("user-1")).thenReturn("user-1");
        when(mapper.selectBindingByDeviceAndUserForUpdate("device-2", "user-1"))
                .thenReturn(null);
        when(mapper.selectActiveBindingByUserForUpdate("user-1")).thenReturn(null);
        when(mapper.insertBinding(any(DeviceBindingRecord.class)))
                .thenThrow(new DuplicateKeyException("concurrent active binding"));

        BusinessException exception = assertThrows(BusinessException.class, () -> provisioner.provision(
                "tenant-1", "user-1", "spki", "fingerprint", "Jane desktop", "win32",
                "1.2.3", "installation-2", Instant.parse("2026-08-29T00:00:00Z")
        ));

        assertEquals(HttpStatus.CONFLICT, exception.getStatus());
        assertEquals(ErrorCode.DEVICE_BINDING_LIMIT_REACHED, exception.getErrorCode());
    }

    @Test
    void approvedPairingReplacesAnotherActiveHelperOnlyWhenCollectingTheToken() {
        DeviceMapper mapper = mock(DeviceMapper.class);
        DeviceBindingProvisioner provisioner = new DeviceBindingProvisioner(mapper);
        DeviceBindingRecord occupied = activeBinding("binding-1", "device-1");
        DeviceBindingRecord replacement = activeBinding("binding-2", "device-2");
        DeviceRecord candidate = activeDevice("device-2");
        Instant collectedAt = Instant.parse("2026-09-01T00:00:00Z");
        when(mapper.selectDeviceByFingerprintForUpdate("fingerprint")).thenReturn(candidate);
        when(mapper.lockUserForDeviceBinding("user-1")).thenReturn("user-1");
        when(mapper.selectActiveBindingByUserForUpdate("user-1")).thenReturn(occupied);
        when(mapper.revokeOwnedBinding("binding-1", "tenant-1", "user-1", collectedAt)).thenReturn(1);
        when(mapper.selectBindingByDeviceAndUserForUpdate("device-2", "user-1")).thenReturn(null);
        when(mapper.selectBindingByIdForUpdate(any())).thenReturn(replacement);

        DeviceBindingRecord result = provisioner.provisionApprovedPairing(
                "tenant-1", "user-1", "spki", "fingerprint", "Jane desktop", "win32",
                "1.2.3", "installation-2", collectedAt
        );

        assertSame(replacement, result);
        verify(mapper).revokeOwnedBinding("binding-1", "tenant-1", "user-1", collectedAt);
        verify(mapper).revokeHelperTokensByBinding("binding-1", collectedAt);
        verify(mapper).insertBinding(any(DeviceBindingRecord.class));
    }

    @Test
    void approvedPairingReactivatesTheSameRevokedBinding() {
        DeviceMapper mapper = mock(DeviceMapper.class);
        DeviceBindingProvisioner provisioner = new DeviceBindingProvisioner(mapper);
        DeviceRecord device = activeDevice();
        DeviceBindingRecord revoked = activeBinding();
        revoked.setBindingStatus("REVOKED");
        DeviceBindingRecord reactivated = activeBinding();
        Instant approvedAt = Instant.parse("2026-08-31T06:03:51Z");
        when(mapper.selectDeviceByFingerprintForUpdate("fingerprint")).thenReturn(device);
        when(mapper.lockUserForDeviceBinding("user-1")).thenReturn("user-1");
        when(mapper.selectActiveBindingByUserForUpdate("user-1")).thenReturn(null);
        when(mapper.selectBindingByDeviceAndUserForUpdate("device-1", "user-1"))
                .thenReturn(revoked);
        when(mapper.reactivateRevokedBinding("binding-1", "tenant-1", approvedAt)).thenReturn(1);
        when(mapper.selectBindingByIdForUpdate("binding-1")).thenReturn(reactivated);

        DeviceBindingRecord result = provisioner.provisionApprovedPairing(
                "tenant-1", "user-1", "spki", "fingerprint", "Jane laptop", "win32",
                "1.2.3", "installation-1", approvedAt
        );

        assertSame(reactivated, result);
        verify(mapper).reactivateRevokedBinding("binding-1", "tenant-1", approvedAt);
        verify(mapper, never()).insertBinding(any(DeviceBindingRecord.class));
    }

    @Test
    void ordinaryEnrollmentCannotReactivateARevokedBinding() {
        DeviceMapper mapper = mock(DeviceMapper.class);
        DeviceBindingProvisioner provisioner = new DeviceBindingProvisioner(mapper);
        DeviceBindingRecord revoked = activeBinding();
        revoked.setBindingStatus("REVOKED");
        when(mapper.selectDeviceByFingerprintForUpdate("fingerprint")).thenReturn(activeDevice());
        when(mapper.lockUserForDeviceBinding("user-1")).thenReturn("user-1");
        when(mapper.selectActiveBindingByUserForUpdate("user-1")).thenReturn(null);
        when(mapper.selectBindingByDeviceAndUserForUpdate("device-1", "user-1"))
                .thenReturn(revoked);

        BusinessException exception = assertThrows(BusinessException.class, () -> provisioner.provision(
                "tenant-1", "user-1", "spki", "fingerprint", "Jane laptop", "win32",
                "1.2.3", "installation-1", Instant.parse("2026-08-31T06:03:51Z")
        ));

        assertEquals(ErrorCode.DEVICE_BINDING_REVOKED, exception.getErrorCode());
        verify(mapper, never()).reactivateRevokedBinding(any(), any(), any());
    }

    private DeviceRecord activeDevice() {
        return activeDevice("device-1");
    }

    private DeviceRecord activeDevice(String deviceId) {
        DeviceRecord device = new DeviceRecord();
        device.setDeviceId(deviceId);
        device.setPublicKeyFingerprint("fingerprint");
        device.setPublicKeySpki("spki");
        device.setDeviceStatus("ACTIVE");
        return device;
    }

    private DeviceBindingRecord activeBinding() {
        return activeBinding("binding-1", "device-1");
    }

    private DeviceBindingRecord activeBinding(String bindingId, String deviceId) {
        DeviceBindingRecord binding = new DeviceBindingRecord();
        binding.setBindingId(bindingId);
        binding.setTenantId("tenant-1");
        binding.setUserId("user-1");
        binding.setDeviceId(deviceId);
        binding.setBindingStatus("ACTIVE");
        return binding;
    }
}
