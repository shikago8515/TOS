package com.luenthai.tos.identity.device.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.dto.PageResponse;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.device.dto.DeviceBindingResponse;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DeviceRecord;
import java.time.Instant;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 用户自助设备管理和管理员全局撤销用例。 */
@Service
public class DeviceManagementService {

    private static final int MAXIMUM_PAGE_SIZE = 100;
    private final DeviceMapper deviceMapper;
    private final AuditService auditService;

    public DeviceManagementService(DeviceMapper deviceMapper, AuditService auditService) {
        this.deviceMapper = deviceMapper;
        this.auditService = auditService;
    }

    /** 有界返回当前主体自己的设备绑定。 */
    @Transactional(readOnly = true, timeout = 5)
    public List<DeviceBindingResponse> listOwnDevices(IdentityPrincipal principal) {
        requirePermission(principal, PermissionCode.DEVICE_SELF_MANAGE);
        return deviceMapper.selectBindingsByUser(principal.tenantId(), principal.userId(), MAXIMUM_PAGE_SIZE)
                .stream().map(this::response).toList();
    }

    /** 当前主体按 tenantId+userId 双重归属撤销绑定，并立即撤销其全部 Helper Token。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public void revokeOwnDevice(
            IdentityPrincipal principal,
            String bindingId,
            AuditContext context
    ) {
        requirePermission(principal, PermissionCode.DEVICE_SELF_MANAGE);
        DeviceBindingRecord binding = deviceMapper.selectBindingByIdForUpdate(bindingId);
        if (binding == null
                || !principal.tenantId().equals(binding.getTenantId())
                || !principal.userId().equals(binding.getUserId())) {
            throw notFound();
        }
        if (!"ACTIVE".equals(binding.getBindingStatus())) {
            return;
        }
        Instant now = Instant.now();
        if (deviceMapper.revokeOwnedBinding(bindingId, principal.tenantId(), principal.userId(), now) != 1) {
            throw notFound();
        }
        deviceMapper.revokeHelperTokensByBinding(bindingId, now);
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(), "DEVICE_BINDING_REVOKED",
                "DEVICE_BINDING", bindingId, "SUCCESS", context
        );
    }

    /** 管理员按可选组织、用户和状态分页查看设备绑定。 */
    @Transactional(readOnly = true, timeout = 8)
    public PageResponse<DeviceBindingResponse> listAll(
            IdentityPrincipal principal,
            int page,
            int pageSize,
            String tenantId,
            String userId,
            String status
    ) {
        requirePermission(principal, PermissionCode.IAM_USER_MANAGE);
        if (page < 1 || pageSize < 1 || pageSize > MAXIMUM_PAGE_SIZE) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "分页参数无效");
        }
        String normalizedStatus = normalizeStatus(status);
        int offset = Math.multiplyExact(page - 1, pageSize);
        List<DeviceBindingResponse> items = deviceMapper.selectBindingPage(
                cleanFilter(tenantId), cleanFilter(userId), normalizedStatus, offset, pageSize
        ).stream().map(this::response).toList();
        long total = deviceMapper.countBindings(cleanFilter(tenantId), cleanFilter(userId), normalizedStatus);
        return new PageResponse<>(items, page, pageSize, total);
    }

    /** 管理员全局撤销设备、公钥绑定和所有派生 Helper Token。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public void revokeDevice(IdentityPrincipal principal, String deviceId, AuditContext context) {
        requirePermission(principal, PermissionCode.IAM_USER_MANAGE);
        DeviceRecord device = deviceMapper.selectDeviceByIdForUpdate(deviceId);
        if (device == null) {
            throw notFound();
        }
        if (!"ACTIVE".equals(device.getDeviceStatus())) {
            return;
        }
        Instant now = Instant.now();
        if (deviceMapper.revokeDevice(deviceId, principal.userId(), now) != 1) {
            throw notFound();
        }
        deviceMapper.revokeBindingsByDevice(deviceId, principal.userId(), now);
        deviceMapper.revokeHelperTokensByDevice(deviceId, now);
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(), "DEVICE_REVOKED",
                "DEVICE", deviceId, "SUCCESS", context
        );
    }

    private DeviceBindingResponse response(DeviceBindingRecord binding) {
        return new DeviceBindingResponse(
                binding.getBindingId(), binding.getTenantId(), binding.getUserId(), binding.getUsername(),
                binding.getDeviceId(), binding.getDeviceLabel(), binding.getPlatform(), binding.getAppVersion(),
                binding.getBindingStatus(), binding.getBoundAt(), binding.getLastUsedAt(), binding.getRevokedAt()
        );
    }

    private String normalizeStatus(String status) {
        String value = cleanFilter(status);
        if (value == null) {
            return null;
        }
        String normalized = value.toUpperCase();
        if (!"ACTIVE".equals(normalized) && !"REVOKED".equals(normalized)) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "设备绑定状态无效");
        }
        return normalized;
    }

    private String cleanFilter(String value) {
        String cleaned = value == null ? "" : value.trim();
        return cleaned.isBlank() ? null : cleaned;
    }

    private void requirePermission(IdentityPrincipal principal, String permission) {
        if (!principal.hasPermission(permission)) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "当前账号无权执行此操作");
        }
    }

    private BusinessException notFound() {
        return new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "可信设备不存在");
    }
}
