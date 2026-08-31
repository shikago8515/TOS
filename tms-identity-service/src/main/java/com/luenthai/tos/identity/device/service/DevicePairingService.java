package com.luenthai.tos.identity.device.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.device.dto.DevicePairingAuthorizationRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingAuthorizationResponse;
import com.luenthai.tos.identity.device.dto.DevicePairingStartRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingStartResponse;
import com.luenthai.tos.identity.device.dto.DevicePairingTokenRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingTokenResponse;
import com.luenthai.tos.identity.device.dto.HelperTokenResponse;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DevicePairingRecord;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Web 优先的设备码授权配对，不把用户会话或密码交给本机 helper。 */
@Service
public class DevicePairingService {

    private final DeviceMapper deviceMapper;
    private final DeviceCryptography cryptography;
    private final DevicePolicy policy;
    private final DeviceBindingProvisioner provisioner;
    private final HelperTokenService helperTokenService;
    private final AuditService auditService;

    public DevicePairingService(
            DeviceMapper deviceMapper,
            DeviceCryptography cryptography,
            DevicePolicy policy,
            DeviceBindingProvisioner provisioner,
            HelperTokenService helperTokenService,
            AuditService auditService
    ) {
        this.deviceMapper = deviceMapper;
        this.cryptography = cryptography;
        this.policy = policy;
        this.provisioner = provisioner;
        this.helperTokenService = helperTokenService;
        this.auditService = auditService;
    }

    /** 匿名 helper 证明持有私钥后获取高熵 deviceCode 与短 userCode。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public DevicePairingStartResponse start(DevicePairingStartRequest request, AuditContext context) {
        DeviceCryptography.ValidatedPublicKey key = cryptography.requirePublicKey(request.publicKeySpki());
        cryptography.requireProofNonce(request.proofNonce());
        String proofPayload = startProofPayload(request.proofNonce());
        if (!cryptography.verify(key, proofPayload, request.proofSignature())) {
            throw invalidPairing();
        }

        String pairingId = UUID.randomUUID().toString();
        String deviceCode = cryptography.randomSecret();
        String userCode = cryptography.randomUserCode();
        Instant expiresAt = Instant.now().plus(policy.pairingTtl());
        DevicePairingRecord pairing = new DevicePairingRecord();
        pairing.setPairingId(pairingId);
        pairing.setStartProofHash(cryptography.hashSecret(key.fingerprint() + "\n" + request.proofNonce()));
        pairing.setDeviceCodeHash(cryptography.hashSecret(deviceCode));
        pairing.setUserCodeHash(cryptography.hashSecret(normalizeUserCode(userCode)));
        pairing.setPublicKeySpki(key.spkiBase64());
        pairing.setPublicKeyFingerprint(key.fingerprint());
        pairing.setDeviceLabel(request.deviceLabel().trim());
        pairing.setPlatform(request.platform().trim());
        pairing.setAppVersion(clean(request.appVersion(), 32));
        pairing.setInstallationId(clean(request.installationId(), 128));
        pairing.setPairingStatus("PENDING");
        pairing.setExpiresAt(expiresAt);
        try {
            deviceMapper.insertPairing(pairing);
        } catch (DuplicateKeyException exception) {
            // 同一 start proof 不可重放；随机码碰撞概率可忽略，统一要求重新开始。
            throw invalidPairing();
        }
        auditService.append(
                null, "", null, "DEVICE_PAIRING_STARTED", "DEVICE_PAIRING", pairingId, "SUCCESS", context
        );
        return new DevicePairingStartResponse(
                pairingId, deviceCode, userCode, policy.verificationUri(), expiresAt,
                policy.pairingPollIntervalSeconds()
        );
    }

    /** 已登录 Web 用户按短码预览设备信息，响应不包含设备码、公钥或安装编号。 */
    @Transactional(readOnly = true, timeout = 5)
    public DevicePairingAuthorizationResponse preview(
            IdentityPrincipal principal,
            DevicePairingAuthorizationRequest request
    ) {
        requireDeviceManage(principal);
        String normalizedCode = normalizeUserCode(request.userCode());
        DevicePairingRecord pairing = deviceMapper.selectPairingByUserCode(
                cryptography.hashSecret(normalizedCode)
        );
        requireVisiblePairing(pairing, Instant.now());
        return authorizationResponse(pairing, formatUserCode(normalizedCode));
    }

    /** 当前登录主体批准配对；tenantId/userId 只来自可信身份上下文。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public DevicePairingAuthorizationResponse approve(
            IdentityPrincipal principal,
            DevicePairingAuthorizationRequest request,
            AuditContext context
    ) {
        requireDeviceManage(principal);
        String normalizedCode = normalizeUserCode(request.userCode());
        Instant now = Instant.now();
        DevicePairingRecord pairing = deviceMapper.selectPairingByUserCodeForUpdate(
                cryptography.hashSecret(normalizedCode)
        );
        requireVisiblePairing(pairing, now);
        boolean pending = "PENDING".equals(pairing.getPairingStatus());
        if (!pending && (!"APPROVED".equals(pairing.getPairingStatus())
                || !principal.tenantId().equals(pairing.getTenantId())
                || !principal.userId().equals(pairing.getUserId()))) {
            throw invalidPairing();
        }
        provisioner.requirePairingAllowed(principal.userId(), pairing.getPublicKeyFingerprint());
        if (pending) {
            if (deviceMapper.approvePairing(pairing.getPairingId(), principal.tenantId(), principal.userId(), now) != 1) {
                throw invalidPairing();
            }
            pairing.setPairingStatus("APPROVED");
            pairing.setTenantId(principal.tenantId());
            pairing.setUserId(principal.userId());
            pairing.setApprovedAt(now);
        }
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(), "DEVICE_PAIRING_APPROVED",
                "DEVICE_PAIRING", pairing.getPairingId(), "SUCCESS", context
        );
        return authorizationResponse(pairing, formatUserCode(normalizedCode));
    }

    /** 当前登录主体拒绝仍待确认的短码，阻止 helper 后续建立绑定。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public DevicePairingAuthorizationResponse reject(
            IdentityPrincipal principal,
            DevicePairingAuthorizationRequest request,
            AuditContext context
    ) {
        requireDeviceManage(principal);
        String normalizedCode = normalizeUserCode(request.userCode());
        Instant now = Instant.now();
        DevicePairingRecord pairing = deviceMapper.selectPairingByUserCodeForUpdate(
                cryptography.hashSecret(normalizedCode)
        );
        requireVisiblePairing(pairing, now);
        if ("PENDING".equals(pairing.getPairingStatus())) {
            if (deviceMapper.rejectPairing(pairing.getPairingId(), now) != 1) {
                throw invalidPairing();
            }
            pairing.setPairingStatus("REJECTED");
            pairing.setRejectedAt(now);
        } else if (!"REJECTED".equals(pairing.getPairingStatus())) {
            throw invalidPairing();
        }
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(), "DEVICE_PAIRING_REJECTED",
                "DEVICE_PAIRING", pairing.getPairingId(), "SUCCESS", context
        );
        return authorizationResponse(pairing, formatUserCode(normalizedCode));
    }

    /** helper 每次用新 nonce 对 deviceCode 签名；批准后只允许消费一次并返回令牌。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public DevicePairingTokenResponse pollToken(DevicePairingTokenRequest request, AuditContext context) {
        cryptography.requireProofNonce(request.nonce());
        Instant now = Instant.now();
        DevicePairingRecord pairing = deviceMapper.selectPairingByDeviceCodeForUpdate(
                cryptography.hashSecret(request.deviceCode())
        );
        if (pairing == null) {
            throw invalidPairing();
        }
        DeviceCryptography.ValidatedPublicKey key = cryptography.requirePublicKey(pairing.getPublicKeySpki());
        if (!cryptography.verify(
                key, tokenPollPayload(request.deviceCode(), request.nonce()), request.signature()
        )) {
            throw invalidPairing();
        }
        if (!pairing.getExpiresAt().isAfter(now) || "CONSUMED".equals(pairing.getPairingStatus())) {
            return state("EXPIRED", pairing.getExpiresAt());
        }
        if ("REJECTED".equals(pairing.getPairingStatus())) {
            return state("REJECTED", pairing.getExpiresAt());
        }
        if ("PENDING".equals(pairing.getPairingStatus())) {
            deviceMapper.touchPairingPoll(pairing.getPairingId(), now);
            return state("PENDING", pairing.getExpiresAt());
        }
        if (!"APPROVED".equals(pairing.getPairingStatus())
                || pairing.getTenantId() == null || pairing.getUserId() == null) {
            throw invalidPairing();
        }

        DeviceBindingRecord binding = provisioner.provision(
                pairing.getTenantId(), pairing.getUserId(), key.spkiBase64(), key.fingerprint(),
                pairing.getDeviceLabel(), pairing.getPlatform(), pairing.getAppVersion(),
                pairing.getInstallationId(), now
        );
        if (deviceMapper.consumePairing(pairing.getPairingId(), now) != 1) {
            throw invalidPairing();
        }
        HelperTokenResponse token = helperTokenService.issueForBinding(binding, now, context);
        auditService.append(
                pairing.getUserId(), binding.getUsername(), pairing.getTenantId(), "DEVICE_PAIRING_CONSUMED",
                "DEVICE_PAIRING", pairing.getPairingId(), "SUCCESS", context
        );
        return new DevicePairingTokenResponse(
                "AUTHORIZED", policy.pairingPollIntervalSeconds(), token.expiresAt(), token.accessToken(),
                token.tokenType(), token.bindingId(), token.deviceId(), token.scopes()
        );
    }

    private DevicePairingTokenResponse state(String status, Instant expiresAt) {
        return new DevicePairingTokenResponse(
                status, policy.pairingPollIntervalSeconds(), expiresAt,
                null, null, null, null, List.of()
        );
    }

    private void requireVisiblePairing(DevicePairingRecord pairing, Instant now) {
        if (pairing == null || !pairing.getExpiresAt().isAfter(now) || "CONSUMED".equals(pairing.getPairingStatus())) {
            throw invalidPairing();
        }
    }

    private DevicePairingAuthorizationResponse authorizationResponse(
            DevicePairingRecord pairing,
            String userCode
    ) {
        return new DevicePairingAuthorizationResponse(
                pairing.getPairingId(), userCode, pairing.getDeviceLabel(), pairing.getPlatform(),
                pairing.getAppVersion(), pairing.getPairingStatus(), pairing.getExpiresAt()
        );
    }

    private String startProofPayload(String nonce) {
        return "tos-device-pairing-start-v1\n" + nonce;
    }

    private String tokenPollPayload(String deviceCode, String nonce) {
        return "tos-device-pairing-token-v1\n" + deviceCode + "\n" + nonce;
    }

    private String normalizeUserCode(String userCode) {
        String normalized = String.valueOf(userCode == null ? "" : userCode)
                .replaceAll("[\\s-]", "")
                .toUpperCase(Locale.ROOT);
        if (!normalized.matches("[A-HJ-NP-Z2-9]{8}")) {
            throw invalidPairing();
        }
        return normalized;
    }

    private String formatUserCode(String normalized) {
        return normalized.substring(0, 4) + "-" + normalized.substring(4);
    }

    private String clean(String value, int maximumLength) {
        String cleaned = String.valueOf(value == null ? "" : value)
                .replaceAll("[\\r\\n\\t\\p{Cntrl}]", " ")
                .trim();
        return cleaned.length() <= maximumLength ? cleaned : cleaned.substring(0, maximumLength);
    }

    private BusinessException invalidPairing() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST, ErrorCode.DEVICE_PAIRING_INVALID, "设备配对码无效、已过期或已被使用"
        );
    }

    private void requireDeviceManage(IdentityPrincipal principal) {
        if (!principal.hasPermission(PermissionCode.DEVICE_SELF_MANAGE)) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "当前账号无权管理可信设备");
        }
    }
}
