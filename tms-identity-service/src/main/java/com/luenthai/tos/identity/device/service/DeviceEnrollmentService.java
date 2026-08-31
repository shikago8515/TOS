package com.luenthai.tos.identity.device.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.device.dto.DeviceBindingResponse;
import com.luenthai.tos.identity.device.dto.DeviceChallengeCompleteRequest;
import com.luenthai.tos.identity.device.dto.DeviceChallengeResponse;
import com.luenthai.tos.identity.device.dto.EnrollmentChallengeRequest;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DeviceChallengeRecord;
import java.time.Instant;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 兼容 Electron Bearer 客户端的登录态设备公钥绑定用例。 */
@Service
public class DeviceEnrollmentService {

    private static final String PURPOSE = "ENROLL";
    private final DeviceMapper deviceMapper;
    private final DeviceCryptography cryptography;
    private final DevicePolicy policy;
    private final DeviceBindingProvisioner provisioner;
    private final AuditService auditService;

    public DeviceEnrollmentService(
            DeviceMapper deviceMapper,
            DeviceCryptography cryptography,
            DevicePolicy policy,
            DeviceBindingProvisioner provisioner,
            AuditService auditService
    ) {
        this.deviceMapper = deviceMapper;
        this.cryptography = cryptography;
        this.policy = policy;
        this.provisioner = provisioner;
        this.auditService = auditService;
    }

    /** 为当前登录主体及提交公钥创建短期一次性挑战。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public DeviceChallengeResponse createChallenge(
            IdentityPrincipal principal,
            EnrollmentChallengeRequest request,
            AuditContext context
    ) {
        requireDeviceManage(principal);
        DeviceCryptography.ValidatedPublicKey key = cryptography.requirePublicKey(request.publicKeySpki());
        String challengeId = UUID.randomUUID().toString();
        String nonce = cryptography.randomSecret();
        Instant expiresAt = Instant.now().plus(policy.challengeTtl());
        DeviceChallengeRecord record = new DeviceChallengeRecord();
        record.setChallengeId(challengeId);
        record.setChallengePurpose(PURPOSE);
        record.setTenantId(principal.tenantId());
        record.setUserId(principal.userId());
        record.setPublicKeySpki(key.spkiBase64());
        record.setPublicKeyFingerprint(key.fingerprint());
        record.setNonceHash(cryptography.hashSecret(nonce));
        record.setDeviceLabel(request.deviceLabel());
        record.setPlatform(request.platform());
        record.setAppVersion(request.appVersion());
        record.setInstallationId(request.installationId());
        record.setExpiresAt(expiresAt);
        deviceMapper.insertChallenge(record);
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(), "DEVICE_ENROLL_CHALLENGE_CREATED",
                "DEVICE_CHALLENGE", challengeId, "SUCCESS", context
        );
        return new DeviceChallengeResponse(challengeId, nonce, enrollPayload(challengeId, nonce), expiresAt);
    }

    /** 校验登录主体、公钥签名和一次性 nonce 后幂等建立绑定。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public DeviceBindingResponse enroll(
            IdentityPrincipal principal,
            DeviceChallengeCompleteRequest request,
            AuditContext context
    ) {
        requireDeviceManage(principal);
        Instant now = Instant.now();
        DeviceChallengeRecord challenge = deviceMapper.selectChallengeForUpdate(request.challengeId());
        requireChallenge(challenge, principal, request.nonce(), now);
        DeviceCryptography.ValidatedPublicKey key = cryptography.requirePublicKey(challenge.getPublicKeySpki());
        if (!cryptography.verify(key, enrollPayload(challenge.getChallengeId(), request.nonce()), request.signature())) {
            throw invalidChallenge();
        }
        if (deviceMapper.consumeChallenge(challenge.getChallengeId(), now) != 1) {
            throw invalidChallenge();
        }
        DeviceBindingRecord binding = provisioner.provision(
                principal.tenantId(), principal.userId(), key.spkiBase64(), key.fingerprint(),
                challenge.getDeviceLabel(), challenge.getPlatform(), challenge.getAppVersion(),
                challenge.getInstallationId(), now
        );
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(), "DEVICE_ENROLLED",
                "DEVICE_BINDING", binding.getBindingId(), "SUCCESS", context
        );
        return response(binding);
    }

    private void requireChallenge(
            DeviceChallengeRecord challenge,
            IdentityPrincipal principal,
            String nonce,
            Instant now
    ) {
        boolean matches = challenge != null
                && PURPOSE.equals(challenge.getChallengePurpose())
                && principal.tenantId().equals(challenge.getTenantId())
                && principal.userId().equals(challenge.getUserId())
                && challenge.getConsumedAt() == null
                && challenge.getExpiresAt().isAfter(now)
                && cryptography.constantEquals(challenge.getNonceHash(), cryptography.hashSecret(nonce));
        if (!matches) {
            throw invalidChallenge();
        }
    }

    private String enrollPayload(String challengeId, String nonce) {
        return "tos-device-enroll-v1\n" + challengeId + "\n" + nonce;
    }

    private DeviceBindingResponse response(DeviceBindingRecord binding) {
        return new DeviceBindingResponse(
                binding.getBindingId(), binding.getTenantId(), binding.getUserId(), binding.getUsername(),
                binding.getDeviceId(), binding.getDeviceLabel(), binding.getPlatform(), binding.getAppVersion(),
                binding.getBindingStatus(), binding.getBoundAt(), binding.getLastUsedAt(), binding.getRevokedAt()
        );
    }

    private BusinessException invalidChallenge() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST, ErrorCode.DEVICE_CHALLENGE_INVALID, "设备签名挑战无效或已过期"
        );
    }

    private void requireDeviceManage(IdentityPrincipal principal) {
        if (!principal.hasPermission(PermissionCode.DEVICE_SELF_MANAGE)) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "当前账号无权管理可信设备");
        }
    }
}
