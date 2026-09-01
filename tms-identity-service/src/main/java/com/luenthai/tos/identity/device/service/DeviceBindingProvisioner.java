package com.luenthai.tos.identity.device.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DeviceRecord;
import java.time.Instant;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** 在调用方短事务内幂等创建或复用设备及用户绑定。 */
@Component
public class DeviceBindingProvisioner {

    private final DeviceMapper deviceMapper;

    public DeviceBindingProvisioner(DeviceMapper deviceMapper) {
        this.deviceMapper = deviceMapper;
    }

    /**
     * 以公钥指纹和账号活跃绑定唯一约束为最终正确性边界；撤销过的身份不能自行复活。
     */
    public DeviceBindingRecord provision(
            String tenantId,
            String userId,
            String publicKeySpki,
            String fingerprint,
            String deviceLabel,
            String platform,
            String appVersion,
            String installationId,
            Instant now
    ) {
        return provision(
                tenantId, userId, publicKeySpki, fingerprint, deviceLabel, platform,
                appVersion, installationId, now, false
        );
    }

    /**
     * 仅供已经由登录用户在 Web 页面批准的配对恢复同一设备绑定。
     * Helper 的令牌恢复链路不会进入这里，因此撤销状态不能仅凭设备私钥自行绕过。
     */
    public DeviceBindingRecord provisionApprovedPairing(
            String tenantId,
            String userId,
            String publicKeySpki,
            String fingerprint,
            String deviceLabel,
            String platform,
            String appVersion,
            String installationId,
            Instant now
    ) {
        return provision(
                tenantId, userId, publicKeySpki, fingerprint, deviceLabel, platform,
                appVersion, installationId, now, true
        );
    }

    private DeviceBindingRecord provision(
            String tenantId,
            String userId,
            String publicKeySpki,
            String fingerprint,
            String deviceLabel,
            String platform,
            String appVersion,
            String installationId,
            Instant now,
            boolean allowApprovedReactivation
    ) {
        DeviceRecord candidate = newDevice(
                publicKeySpki, fingerprint, deviceLabel, platform, appVersion, installationId
        );
        // 先做幂等插入再锁定读取，避免两个首次绑定同时“查无记录”后竞争普通 INSERT。
        deviceMapper.insertDeviceIfAbsent(candidate);
        DeviceRecord device = deviceMapper.selectDeviceByFingerprintForUpdate(fingerprint);
        if (device == null) {
            throw new IllegalStateException("Device upsert completed without a readable fingerprint");
        }
        if (!"ACTIVE".equals(device.getDeviceStatus())) {
            throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.DEVICE_REVOKED, "该设备密钥已撤销，请重置设备身份");
        }
        if (!publicKeySpki.equals(device.getPublicKeySpki())) {
            throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.DEVICE_KEY_INVALID, "设备公钥指纹冲突");
        }
        device.setDeviceLabel(clean(deviceLabel, 96));
        device.setPlatform(clean(platform, 32));
        device.setAppVersion(clean(appVersion, 32));
        device.setInstallationId(clean(installationId, 128));
        deviceMapper.updateActiveDeviceMetadata(device);

        DeviceBindingRecord activeBinding = lockActiveBinding(userId);
        if (activeBinding != null && !device.getDeviceId().equals(activeBinding.getDeviceId())) {
            if (!allowApprovedReactivation) {
                throw bindingLimitReached();
            }
            if (deviceMapper.revokeOwnedBinding(
                    activeBinding.getBindingId(), activeBinding.getTenantId(), userId, now
            ) != 1) {
                throw bindingLimitReached();
            }
            deviceMapper.revokeHelperTokensByBinding(activeBinding.getBindingId(), now);
            activeBinding = null;
        }
        DeviceBindingRecord binding = deviceMapper.selectBindingByDeviceAndUserForUpdate(
                device.getDeviceId(), userId
        );
        if (binding != null) {
            if (allowApprovedReactivation && "REVOKED".equals(binding.getBindingStatus())) {
                if (activeBinding != null && !binding.getBindingId().equals(activeBinding.getBindingId())) {
                    throw bindingLimitReached();
                }
                if (deviceMapper.reactivateRevokedBinding(binding.getBindingId(), tenantId, now) != 1) {
                    throw new BusinessException(
                            HttpStatus.CONFLICT, ErrorCode.DEVICE_BINDING_REVOKED,
                            "设备绑定状态已变化，请重新发起配对"
                    );
                }
                return deviceMapper.selectBindingByIdForUpdate(binding.getBindingId());
            }
            return reuseBinding(binding, tenantId, now);
        }

        if (activeBinding != null) {
            if (device.getDeviceId().equals(activeBinding.getDeviceId())) {
                // 防御性处理同设备并发可见性差异，仍保持幂等复用语义。
                return reuseBinding(activeBinding, tenantId, now);
            }
            throw bindingLimitReached();
        }

        DeviceBindingRecord created = new DeviceBindingRecord();
        created.setBindingId(UUID.randomUUID().toString());
        created.setTenantId(tenantId);
        created.setUserId(userId);
        created.setDeviceId(device.getDeviceId());
        created.setBindingStatus("ACTIVE");
        created.setBoundAt(now);
        try {
            deviceMapper.insertBinding(created);
        } catch (DuplicateKeyException exception) {
            // 两台新设备并发首次绑定时，数据库生成列唯一键负责最终裁决。
            throw bindingLimitReached();
        }
        return deviceMapper.selectBindingByIdForUpdate(created.getBindingId());
    }

    private DeviceBindingRecord lockActiveBinding(String userId) {
        // 真实账号行始终存在；先锁账号再判断绑定，避免“查无活跃绑定”的间隙锁竞争。
        if (!userId.equals(deviceMapper.lockUserForDeviceBinding(userId))) {
            throw new IllegalStateException("Device binding user is no longer available");
        }
        return deviceMapper.selectActiveBindingByUserForUpdate(userId);
    }

    private DeviceBindingRecord reuseBinding(DeviceBindingRecord binding, String tenantId, Instant now) {
        if (!"ACTIVE".equals(binding.getBindingStatus())) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.DEVICE_BINDING_REVOKED,
                    "当前账号与该设备的绑定已撤销，请重置设备身份后重新配对"
            );
        }
        if (!tenantId.equals(binding.getTenantId())) {
            // 只有重新通过当前登录账号授权才会进入本分支，同时撤销旧组织范围令牌。
            deviceMapper.revokeHelperTokensByBinding(binding.getBindingId(), now);
            deviceMapper.updateActiveBindingTenant(binding.getBindingId(), tenantId);
        }
        return deviceMapper.selectBindingByIdForUpdate(binding.getBindingId());
    }

    private BusinessException bindingLimitReached() {
        return new BusinessException(
                HttpStatus.CONFLICT,
                ErrorCode.DEVICE_BINDING_LIMIT_REACHED,
                "当前账号已绑定另一台小助手，请先撤销后再连接"
        );
    }

    private DeviceRecord newDevice(
            String publicKeySpki,
            String fingerprint,
            String deviceLabel,
            String platform,
            String appVersion,
            String installationId
    ) {
        DeviceRecord device = new DeviceRecord();
        device.setDeviceId(UUID.randomUUID().toString());
        device.setPublicKeyFingerprint(fingerprint);
        device.setPublicKeySpki(publicKeySpki);
        device.setKeyAlgorithm("Ed25519");
        device.setDeviceLabel(clean(deviceLabel, 96));
        device.setPlatform(clean(platform, 32));
        device.setAppVersion(clean(appVersion, 32));
        device.setInstallationId(clean(installationId, 128));
        device.setDeviceStatus("ACTIVE");
        return device;
    }

    private String clean(String value, int maximumLength) {
        String cleaned = String.valueOf(value == null ? "" : value)
                .replaceAll("[\\r\\n\\t\\p{Cntrl}]", " ")
                .trim();
        return cleaned.length() <= maximumLength ? cleaned : cleaned.substring(0, maximumLength);
    }
}
