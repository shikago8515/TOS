package com.luenthai.tos.identity.device.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.device.config.DeviceIdentityProperties;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

class DeviceCredentialRetentionServiceTest {

    @Test
    void cleanupUsesConfiguredRetentionAndOneBoundedBatchPerTable() {
        DeviceMapper mapper = mock(DeviceMapper.class);
        when(mapper.deleteChallengesBefore(any(), eq(250))).thenReturn(3);
        when(mapper.deletePairingsBefore(any(), eq(250))).thenReturn(4);
        when(mapper.deleteHelperTokensBefore(any(), eq(250))).thenReturn(5);
        DeviceIdentityProperties properties = new DeviceIdentityProperties(
                Duration.ofMinutes(2), Duration.ofMinutes(10), Duration.ofMinutes(15),
                Duration.ofSeconds(5), "/#/settings/devices/pair",
                "01234567890123456789012345678901", Duration.ofDays(7), Duration.ofDays(30), 250
        );
        DeviceCredentialRetentionService service = new DeviceCredentialRetentionService(mapper, properties);

        DeviceCredentialRetentionService.CleanupResult result = service.cleanupExpiredCredentials();

        assertEquals(new DeviceCredentialRetentionService.CleanupResult(3, 4, 5), result);
        verify(mapper).deleteChallengesBefore(any(Instant.class), eq(250));
        verify(mapper).deletePairingsBefore(any(Instant.class), eq(250));
        verify(mapper).deleteHelperTokensBefore(any(Instant.class), eq(250));
    }
}
