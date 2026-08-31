package com.luenthai.tos.identity.device.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.device.config.DeviceIdentityProperties;
import java.time.Duration;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** 对设备安全时限和确认地址实施硬边界，错误配置时 fail closed。 */
@Component
public class DevicePolicy {

    private final DeviceIdentityProperties properties;

    public DevicePolicy(DeviceIdentityProperties properties) {
        this.properties = properties;
    }

    public Duration challengeTtl() {
        return bounded(properties.challengeTtl(), Duration.ofSeconds(30), Duration.ofMinutes(5));
    }

    public Duration pairingTtl() {
        return bounded(properties.pairingTtl(), Duration.ofMinutes(1), Duration.ofMinutes(15));
    }

    public Duration helperTokenTtl() {
        return bounded(properties.helperTokenTtl(), Duration.ofMinutes(1), Duration.ofHours(1));
    }

    public int pairingPollIntervalSeconds() {
        Duration duration = bounded(properties.pairingPollInterval(), Duration.ofSeconds(2), Duration.ofSeconds(30));
        return Math.toIntExact(duration.toSeconds());
    }

    public String verificationUri() {
        String value = properties.verificationUri() == null ? "" : properties.verificationUri().trim();
        if (value.isBlank() || value.length() > 512 || value.matches(".*[\\r\\n\\t\\p{Cntrl}].*")) {
            throw invalidConfiguration();
        }
        return value;
    }

    private Duration bounded(Duration value, Duration minimum, Duration maximum) {
        if (value == null || value.compareTo(minimum) < 0 || value.compareTo(maximum) > 0) {
            throw invalidConfiguration();
        }
        return value;
    }

    private BusinessException invalidConfiguration() {
        return new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.CONFIGURATION_INVALID, "可信设备服务尚未正确配置"
        );
    }
}
