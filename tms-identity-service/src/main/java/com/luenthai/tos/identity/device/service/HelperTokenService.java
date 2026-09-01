package com.luenthai.tos.identity.device.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.device.dto.DeviceChallengeCompleteRequest;
import com.luenthai.tos.identity.device.dto.DeviceChallengeResponse;
import com.luenthai.tos.identity.device.dto.HelperBindingRecoveryChallengeRequest;
import com.luenthai.tos.identity.device.dto.HelperBindingRecoveryResponse;
import com.luenthai.tos.identity.device.dto.HelperChallengeRequest;
import com.luenthai.tos.identity.device.dto.HelperTokenIntrospectionResponse;
import com.luenthai.tos.identity.device.dto.HelperTokenResponse;
import com.luenthai.tos.identity.device.config.DeviceIdentityProperties;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.ActiveHelperTokenRecord;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DeviceChallengeRecord;
import com.luenthai.tos.identity.device.model.HelperTokenRecord;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 设备签名续期、短期 opaque Helper Token 签发和服务间 introspection。 */
@Service
public class HelperTokenService {

    public static final List<String> HELPER_SCOPES = List.of(
            "run.monitor.helper.poll",
            "run.monitor.evidence.submit"
    );
    private static final String PURPOSE = "HELPER_TOKEN";
    private static final String RECOVERY_PURPOSE = "HELPER_BINDING_RECOVERY";
    private static final int RECOVERY_CANDIDATE_LIMIT = 2;
    private static final int INSERT_ATTEMPTS = 3;

    private final DeviceMapper deviceMapper;
    private final DeviceCryptography cryptography;
    private final DevicePolicy policy;
    private final DeviceIdentityProperties deviceProperties;
    private final AuditService auditService;

    public HelperTokenService(
            DeviceMapper deviceMapper,
            DeviceCryptography cryptography,
            DevicePolicy policy,
            DeviceIdentityProperties deviceProperties,
            AuditService auditService
    ) {
        this.deviceMapper = deviceMapper;
        this.cryptography = cryptography;
        this.policy = policy;
        this.deviceProperties = deviceProperties;
        this.auditService = auditService;
    }

    /** 为仍有效绑定创建一次性 Ed25519 签名挑战。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public DeviceChallengeResponse createChallenge(HelperChallengeRequest request, AuditContext context) {
        DeviceBindingRecord binding = deviceMapper.selectActiveBindingForHelper(request.bindingId());
        if (binding == null) {
            throw invalidTokenChallenge();
        }
        String challengeId = UUID.randomUUID().toString();
        String nonce = cryptography.randomSecret();
        Instant expiresAt = Instant.now().plus(policy.challengeTtl());
        DeviceChallengeRecord challenge = new DeviceChallengeRecord();
        challenge.setChallengeId(challengeId);
        challenge.setChallengePurpose(PURPOSE);
        challenge.setTenantId(binding.getTenantId());
        challenge.setUserId(binding.getUserId());
        challenge.setDeviceId(binding.getDeviceId());
        challenge.setBindingId(binding.getBindingId());
        challenge.setPublicKeySpki(binding.getPublicKeySpki());
        challenge.setPublicKeyFingerprint(binding.getPublicKeyFingerprint());
        challenge.setNonceHash(cryptography.hashSecret(nonce));
        // HELPER_TOKEN challenge 复用统一表，显式满足所有 NOT NULL 元数据列；旧 Helper 的版本保持空串。
        challenge.setDeviceLabel(normalizeMetadata(binding.getDeviceLabel(), 96));
        challenge.setPlatform(normalizeMetadata(binding.getPlatform(), 32));
        challenge.setAppVersion(normalizeAppVersion(request.appVersion()));
        challenge.setInstallationId("");
        challenge.setExpiresAt(expiresAt);
        deviceMapper.insertChallenge(challenge);
        auditService.append(
                binding.getUserId(), binding.getUsername(), binding.getTenantId(), "HELPER_TOKEN_CHALLENGE_CREATED",
                "DEVICE_BINDING", binding.getBindingId(), "SUCCESS", context
        );
        return new DeviceChallengeResponse(
                challengeId,
                nonce,
                helperPayload(challengeId, nonce, challenge.getAppVersion()),
                expiresAt
        );
    }

    /**
     * 当本机仍持有原设备私钥、但本地绑定元数据缺失时，为唯一活跃绑定创建恢复挑战。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public DeviceChallengeResponse createRecoveryChallenge(
            HelperBindingRecoveryChallengeRequest request,
            AuditContext context
    ) {
        DeviceCryptography.ValidatedPublicKey key = cryptography.requirePublicKey(request.publicKeySpki());
        String installationId = normalizeMetadata(request.installationId(), 128);
        if (installationId.isBlank()) {
            throw invalidTokenChallenge();
        }
        List<DeviceBindingRecord> candidates = deviceMapper.selectActiveBindingsForRecovery(
                key.fingerprint(), installationId, RECOVERY_CANDIDATE_LIMIT
        );
        // 一个设备密钥若同时落入多个账号范围，必须重新显式配对，不能自动选择账号。
        if (candidates == null || candidates.size() != 1) {
            throw invalidTokenChallenge();
        }
        DeviceBindingRecord binding = candidates.getFirst();
        String challengeId = UUID.randomUUID().toString();
        String nonce = cryptography.randomSecret();
        String appVersion = normalizeAppVersion(request.appVersion());
        Instant expiresAt = Instant.now().plus(policy.challengeTtl());
        DeviceChallengeRecord challenge = new DeviceChallengeRecord();
        challenge.setChallengeId(challengeId);
        challenge.setChallengePurpose(RECOVERY_PURPOSE);
        challenge.setTenantId(binding.getTenantId());
        challenge.setUserId(binding.getUserId());
        challenge.setDeviceId(binding.getDeviceId());
        challenge.setBindingId(binding.getBindingId());
        challenge.setPublicKeySpki(binding.getPublicKeySpki());
        challenge.setPublicKeyFingerprint(binding.getPublicKeyFingerprint());
        challenge.setNonceHash(cryptography.hashSecret(nonce));
        challenge.setDeviceLabel(normalizeMetadata(binding.getDeviceLabel(), 96));
        challenge.setPlatform(normalizeMetadata(binding.getPlatform(), 32));
        challenge.setAppVersion(appVersion);
        challenge.setInstallationId(installationId);
        challenge.setExpiresAt(expiresAt);
        deviceMapper.insertChallenge(challenge);
        auditService.append(
                binding.getUserId(), binding.getUsername(), binding.getTenantId(),
                "HELPER_BINDING_RECOVERY_CHALLENGE_CREATED", "DEVICE_BINDING", binding.getBindingId(),
                "SUCCESS", context
        );
        return new DeviceChallengeResponse(
                challengeId,
                nonce,
                recoveryPayload(challengeId, nonce, installationId, appVersion),
                expiresAt
        );
    }

    /** 消费签名挑战并签发只具备轮询和证据提交范围的短期令牌。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public HelperTokenResponse completeChallenge(DeviceChallengeCompleteRequest request, AuditContext context) {
        Instant now = Instant.now();
        DeviceChallengeRecord challenge = deviceMapper.selectChallengeForUpdate(request.challengeId());
        if (challenge == null
                || !PURPOSE.equals(challenge.getChallengePurpose())
                || challenge.getConsumedAt() != null
                || !challenge.getExpiresAt().isAfter(now)
                || !cryptography.constantEquals(challenge.getNonceHash(), cryptography.hashSecret(request.nonce()))) {
            throw invalidTokenChallenge();
        }
        DeviceBindingRecord binding = deviceMapper.selectActiveBindingForHelper(challenge.getBindingId());
        if (binding == null
                || !binding.getTenantId().equals(challenge.getTenantId())
                || !binding.getUserId().equals(challenge.getUserId())
                || !binding.getDeviceId().equals(challenge.getDeviceId())) {
            throw invalidTokenChallenge();
        }
        DeviceCryptography.ValidatedPublicKey key = cryptography.requirePublicKey(binding.getPublicKeySpki());
        if (!cryptography.verify(
                key,
                helperPayload(challenge.getChallengeId(), request.nonce(), challenge.getAppVersion()),
                request.signature()
        )) {
            throw invalidTokenChallenge();
        }
        if (deviceMapper.consumeChallenge(challenge.getChallengeId(), now) != 1) {
            throw invalidTokenChallenge();
        }
        String appVersion = normalizeAppVersion(challenge.getAppVersion());
        if (!appVersion.isBlank()
                && deviceMapper.updateActiveDeviceAppVersion(binding.getDeviceId(), appVersion) != 1) {
            throw invalidTokenChallenge();
        }
        return issueForBinding(binding, now, context);
    }

    /** 验证原设备私钥后恢复本地绑定元数据，并签发新的短期 Helper Token。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public HelperBindingRecoveryResponse completeRecoveryChallenge(
            DeviceChallengeCompleteRequest request,
            AuditContext context
    ) {
        Instant now = Instant.now();
        DeviceChallengeRecord challenge = deviceMapper.selectChallengeForUpdate(request.challengeId());
        if (challenge == null
                || !RECOVERY_PURPOSE.equals(challenge.getChallengePurpose())
                || challenge.getConsumedAt() != null
                || !challenge.getExpiresAt().isAfter(now)
                || !cryptography.constantEquals(challenge.getNonceHash(), cryptography.hashSecret(request.nonce()))) {
            throw invalidTokenChallenge();
        }
        DeviceBindingRecord binding = deviceMapper.selectActiveBindingForHelper(challenge.getBindingId());
        if (binding == null
                || !binding.getTenantId().equals(challenge.getTenantId())
                || !binding.getUserId().equals(challenge.getUserId())
                || !binding.getDeviceId().equals(challenge.getDeviceId())
                || !binding.getPublicKeyFingerprint().equals(challenge.getPublicKeyFingerprint())
                || !String.valueOf(binding.getInstallationId()).equals(challenge.getInstallationId())) {
            throw invalidTokenChallenge();
        }
        DeviceCryptography.ValidatedPublicKey key = cryptography.requirePublicKey(binding.getPublicKeySpki());
        String payload = recoveryPayload(
                challenge.getChallengeId(), request.nonce(), challenge.getInstallationId(), challenge.getAppVersion()
        );
        if (!cryptography.verify(key, payload, request.signature())) {
            throw invalidTokenChallenge();
        }
        if (deviceMapper.consumeChallenge(challenge.getChallengeId(), now) != 1) {
            throw invalidTokenChallenge();
        }
        String appVersion = normalizeAppVersion(challenge.getAppVersion());
        if (!appVersion.isBlank()
                && deviceMapper.updateActiveDeviceAppVersion(binding.getDeviceId(), appVersion) != 1) {
            throw invalidTokenChallenge();
        }
        HelperTokenResponse token = issueForBinding(binding, now, context);
        auditService.append(
                binding.getUserId(), binding.getUsername(), binding.getTenantId(), "HELPER_BINDING_RECOVERED",
                "DEVICE_BINDING", binding.getBindingId(), "SUCCESS", context
        );
        return new HelperBindingRecoveryResponse(
                token.accessToken(), token.tokenType(), token.expiresAt(), token.bindingId(), token.deviceId(),
                binding.getUserId(), binding.getBoundAt(), token.scopes()
        );
    }

    /**
     * 在调用方事务内签发令牌；数据库只接收 SHA-256 摘要，明文只存在于返回值。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public HelperTokenResponse issueForBinding(DeviceBindingRecord binding, Instant now, AuditContext context) {
        Instant expiresAt = now.plus(policy.helperTokenTtl());
        for (int attempt = 0; attempt < INSERT_ATTEMPTS; attempt++) {
            String rawToken = cryptography.randomSecret();
            HelperTokenRecord token = new HelperTokenRecord();
            token.setTokenId(UUID.randomUUID().toString());
            token.setTokenHash(cryptography.hashSecret(rawToken));
            token.setTenantId(binding.getTenantId());
            token.setUserId(binding.getUserId());
            token.setDeviceId(binding.getDeviceId());
            token.setBindingId(binding.getBindingId());
            token.setScopeCsv(String.join(",", HELPER_SCOPES));
            token.setExpiresAt(expiresAt);
            try {
                deviceMapper.insertHelperToken(token);
                deviceMapper.touchDevice(binding.getDeviceId(), now);
                deviceMapper.touchBinding(binding.getBindingId(), now);
                auditService.append(
                        binding.getUserId(), binding.getUsername(), binding.getTenantId(), "HELPER_TOKEN_ISSUED",
                        "DEVICE_BINDING", binding.getBindingId(), "SUCCESS", context
                );
                return new HelperTokenResponse(
                        rawToken, "Helper", expiresAt, binding.getBindingId(), binding.getDeviceId(),
                        binding.getUserId(), HELPER_SCOPES
                );
            } catch (DuplicateKeyException ignored) {
                // 256-bit 随机令牌碰撞只有限重试，绝不把数据库异常或候选令牌写入日志。
            }
        }
        throw new IllegalStateException("Unable to allocate a unique helper token");
    }

    /** 使用专用共享秘密保护 introspection，并实时联表检查全部撤销状态。 */
    @Transactional(rollbackFor = Exception.class, timeout = 5)
    public HelperTokenIntrospectionResponse introspect(String introspectionSecret, String rawToken) {
        requireIntrospectionSecret(introspectionSecret);
        if (rawToken == null || rawToken.length() < 40 || rawToken.length() > 128) {
            return HelperTokenIntrospectionResponse.inactive();
        }
        Instant now = Instant.now();
        ActiveHelperTokenRecord token = deviceMapper.selectActiveHelperToken(
                cryptography.hashSecret(rawToken), now
        );
        if (token == null) {
            return HelperTokenIntrospectionResponse.inactive();
        }
        // 与撤销路径保持 device -> binding -> token 的固定锁顺序；任一状态并发失效都返回 inactive。
        if (deviceMapper.touchDevice(token.getDeviceId(), now) != 1
                || deviceMapper.touchBinding(token.getBindingId(), now) != 1
                || deviceMapper.touchHelperToken(token.getTokenId(), now) != 1) {
            return HelperTokenIntrospectionResponse.inactive();
        }
        return new HelperTokenIntrospectionResponse(
                true, token.getTenantId(), token.getUserId(), token.getUsername(), token.getBindingId(), token.getDeviceId(),
                scopes(token.getScopeCsv()), token.getExpiresAt()
        );
    }

    private List<String> scopes(String scopeCsv) {
        if (scopeCsv == null || scopeCsv.isBlank()) {
            return List.of();
        }
        return Arrays.stream(scopeCsv.split(","))
                .map(String::trim)
                .filter(value -> !value.isBlank())
                .distinct()
                .toList();
    }

    private void requireIntrospectionSecret(String supplied) {
        String expected = deviceProperties.introspectionSecret();
        if (expected == null || expected.length() < 32) {
            throw new BusinessException(
                    HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.CONFIGURATION_INVALID, "网关鉴权尚未配置"
            );
        }
        if (!cryptography.constantEquals(expected, supplied)) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.GATEWAY_AUTH_FAILED, "网关鉴权失败");
        }
    }

    private String helperPayload(String challengeId, String nonce, String appVersion) {
        String normalizedVersion = normalizeAppVersion(appVersion);
        if (normalizedVersion.isBlank()) {
            // 旧 Helper 只提交 bindingId，继续使用原 v1 payload，且后续不会覆盖设备元数据。
            return "tos-helper-token-v1\n" + challengeId + "\n" + nonce;
        }
        // 版本进入签名正文，只有持有设备私钥并完成 challenge 的 Helper 才能刷新设备版本。
        return "tos-helper-token-v2\n" + challengeId + "\n" + nonce + "\n" + normalizedVersion;
    }

    private String recoveryPayload(String challengeId, String nonce, String installationId, String appVersion) {
        return "tos-helper-binding-recovery-v1\n" + challengeId + "\n" + nonce + "\n"
                + installationId + "\n" + normalizeAppVersion(appVersion);
    }

    private String normalizeAppVersion(String value) {
        return normalizeMetadata(value, 32);
    }

    private String normalizeMetadata(String value, int maximumLength) {
        String normalized = String.valueOf(value == null ? "" : value)
                .replaceAll("[\\r\\n\\t\\p{Cntrl}]", " ")
                .trim();
        return normalized.length() <= maximumLength ? normalized : normalized.substring(0, maximumLength);
    }

    private BusinessException invalidTokenChallenge() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST, ErrorCode.HELPER_TOKEN_INVALID, "Helper 设备签名无效或绑定已撤销"
        );
    }
}
