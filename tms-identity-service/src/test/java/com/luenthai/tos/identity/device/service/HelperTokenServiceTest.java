package com.luenthai.tos.identity.device.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.device.config.DeviceIdentityProperties;
import com.luenthai.tos.identity.device.dto.DeviceChallengeCompleteRequest;
import com.luenthai.tos.identity.device.dto.DeviceChallengeResponse;
import com.luenthai.tos.identity.device.dto.HelperBindingRecoveryChallengeRequest;
import com.luenthai.tos.identity.device.dto.HelperBindingRecoveryResponse;
import com.luenthai.tos.identity.device.dto.HelperChallengeRequest;
import com.luenthai.tos.identity.device.dto.HelperTokenIntrospectionResponse;
import com.luenthai.tos.identity.device.dto.HelperTokenResponse;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.ActiveHelperTokenRecord;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DeviceChallengeRecord;
import com.luenthai.tos.identity.device.model.HelperTokenRecord;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

class HelperTokenServiceTest {

    private static final String INTROSPECTION_SECRET = "01234567890123456789012345678901";
    private DeviceMapper mapper;
    private HelperTokenService service;
    private KeyPair keyPair;

    @BeforeEach
    void setUp() throws Exception {
        mapper = mock(DeviceMapper.class);
        keyPair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        DeviceIdentityProperties properties = properties();
        service = new HelperTokenService(
                mapper,
                new DeviceCryptography(),
                new DevicePolicy(properties),
                properties,
                mock(AuditService.class)
        );
    }

    @Test
    void storesOnlyTokenHashAndReturnsDedicatedScopes() {
        when(mapper.insertHelperToken(any())).thenReturn(1);
        DeviceBindingRecord binding = binding();

        HelperTokenResponse response = service.issueForBinding(binding, Instant.now(), audit());

        ArgumentCaptor<HelperTokenRecord> captor = ArgumentCaptor.forClass(HelperTokenRecord.class);
        verify(mapper).insertHelperToken(captor.capture());
        assertNotEquals(response.accessToken(), captor.getValue().getTokenHash());
        assertEquals(64, captor.getValue().getTokenHash().length());
        assertEquals(HelperTokenService.HELPER_SCOPES, response.scopes());
        assertEquals("Helper", response.tokenType());
    }

    @Test
    void introspectionReturnsTrustedUsernameAndBecomesInactiveAfterRevocation() {
        ActiveHelperTokenRecord active = new ActiveHelperTokenRecord();
        active.setTokenId("token-1");
        active.setTenantId("tenant-1");
        active.setUserId("user-1");
        active.setUsername("jane.user");
        active.setBindingId("binding-1");
        active.setDeviceId("device-1");
        active.setScopeCsv(String.join(",", HelperTokenService.HELPER_SCOPES));
        active.setExpiresAt(Instant.now().plusSeconds(300));
        when(mapper.selectActiveHelperToken(anyString(), any())).thenReturn(active).thenReturn(null);
        when(mapper.touchDevice(anyString(), any())).thenReturn(1);
        when(mapper.touchBinding(anyString(), any())).thenReturn(1);
        when(mapper.touchHelperToken(anyString(), any())).thenReturn(1);

        HelperTokenIntrospectionResponse first = service.introspect(
                INTROSPECTION_SECRET, "a-valid-looking-helper-token-value-1234567890"
        );
        HelperTokenIntrospectionResponse revoked = service.introspect(
                INTROSPECTION_SECRET, "a-valid-looking-helper-token-value-1234567890"
        );

        assertTrue(first.active());
        assertEquals("jane.user", first.username());
        assertEquals(HelperTokenService.HELPER_SCOPES, first.scopes());
        assertFalse(revoked.active());
    }

    @Test
    void rejectsWrongInternalSecretBeforeTokenLookup() {
        assertThrows(BusinessException.class, () -> service.introspect(
                "wrong-secret", "a-valid-looking-helper-token-value-1234567890"
        ));
        verify(mapper, never()).selectActiveHelperToken(anyString(), any());
    }

    @Test
    void expiredChallengeAndWrongSignatureNeverIssueToken() {
        DeviceChallengeRecord expired = challenge();
        expired.setExpiresAt(Instant.now().minusSeconds(1));
        when(mapper.selectChallengeForUpdate("challenge-1")).thenReturn(expired);
        assertThrows(BusinessException.class, () -> service.completeChallenge(
                new DeviceChallengeCompleteRequest("challenge-1", "nonce-value", "bad-signature"), audit()
        ));
        verify(mapper, never()).insertHelperToken(any());
    }

    @Test
    void signedVersionedRenewalUpdatesVersionOnlyAfterChallengeConsumption() throws Exception {
        DeviceBindingRecord binding = binding();
        when(mapper.selectActiveBindingForHelper("binding-1")).thenReturn(binding);
        when(mapper.insertChallenge(any())).thenReturn(1);

        DeviceChallengeResponse response = service.createChallenge(
                new HelperChallengeRequest("binding-1", "1.0.0-beta.4.21"), audit()
        );

        ArgumentCaptor<DeviceChallengeRecord> challengeCaptor =
                ArgumentCaptor.forClass(DeviceChallengeRecord.class);
        verify(mapper).insertChallenge(challengeCaptor.capture());
        DeviceChallengeRecord challenge = challengeCaptor.getValue();
        assertEquals("Jane PC", challenge.getDeviceLabel());
        assertEquals("win32", challenge.getPlatform());
        assertEquals("1.0.0-beta.4.21", challenge.getAppVersion());
        assertEquals("", challenge.getInstallationId());
        assertEquals(
                "tos-helper-token-v2\n" + response.challengeId() + "\n" + response.nonce()
                        + "\n1.0.0-beta.4.21",
                response.signingPayload()
        );

        when(mapper.selectChallengeForUpdate(response.challengeId())).thenReturn(challenge);
        when(mapper.consumeChallenge(anyString(), any())).thenReturn(1);
        when(mapper.updateActiveDeviceAppVersion("device-1", "1.0.0-beta.4.21")).thenReturn(1);
        when(mapper.insertHelperToken(any())).thenReturn(1);

        service.completeChallenge(
                new DeviceChallengeCompleteRequest(
                        response.challengeId(), response.nonce(), sign(response.signingPayload())
                ),
                audit()
        );

        InOrder renewalOrder = inOrder(mapper);
        renewalOrder.verify(mapper).consumeChallenge(anyString(), any());
        renewalOrder.verify(mapper).updateActiveDeviceAppVersion("device-1", "1.0.0-beta.4.21");
        renewalOrder.verify(mapper).insertHelperToken(any());
    }

    @Test
    void signedRecoveryRestoresTheUniqueActiveBindingAndIssuesToken() throws Exception {
        DeviceBindingRecord binding = binding();
        when(mapper.selectActiveBindingsForRecovery(anyString(), anyString(), anyInt()))
                .thenReturn(List.of(binding));
        when(mapper.insertChallenge(any())).thenReturn(1);

        DeviceChallengeResponse response = service.createRecoveryChallenge(
                new HelperBindingRecoveryChallengeRequest(
                        binding.getPublicKeySpki(), "installation-1", "1.0.0-beta.4.22"
                ),
                audit()
        );

        ArgumentCaptor<DeviceChallengeRecord> challengeCaptor =
                ArgumentCaptor.forClass(DeviceChallengeRecord.class);
        verify(mapper).insertChallenge(challengeCaptor.capture());
        DeviceChallengeRecord challenge = challengeCaptor.getValue();
        assertEquals("HELPER_BINDING_RECOVERY", challenge.getChallengePurpose());
        assertEquals("binding-1", challenge.getBindingId());
        assertEquals("installation-1", challenge.getInstallationId());
        assertEquals(
                "tos-helper-binding-recovery-v1\n" + response.challengeId() + "\n" + response.nonce()
                        + "\ninstallation-1\n1.0.0-beta.4.22",
                response.signingPayload()
        );

        when(mapper.selectChallengeForUpdate(response.challengeId())).thenReturn(challenge);
        when(mapper.selectActiveBindingForHelper("binding-1")).thenReturn(binding);
        when(mapper.consumeChallenge(anyString(), any())).thenReturn(1);
        when(mapper.updateActiveDeviceAppVersion("device-1", "1.0.0-beta.4.22")).thenReturn(1);
        when(mapper.insertHelperToken(any())).thenReturn(1);

        HelperBindingRecoveryResponse recovered = service.completeRecoveryChallenge(
                new DeviceChallengeCompleteRequest(
                        response.challengeId(), response.nonce(), sign(response.signingPayload())
                ),
                audit()
        );

        assertEquals("binding-1", recovered.bindingId());
        assertEquals("device-1", recovered.deviceId());
        assertEquals("user-1", recovered.userId());
        assertEquals(binding.getBoundAt(), recovered.boundAt());
        InOrder recoveryOrder = inOrder(mapper);
        recoveryOrder.verify(mapper).consumeChallenge(anyString(), any());
        recoveryOrder.verify(mapper).updateActiveDeviceAppVersion("device-1", "1.0.0-beta.4.22");
        recoveryOrder.verify(mapper).insertHelperToken(any());
    }

    @Test
    void recoveryRejectsMissingOrAmbiguousActiveBindings() {
        DeviceBindingRecord binding = binding();
        when(mapper.selectActiveBindingsForRecovery(anyString(), anyString(), anyInt()))
                .thenReturn(List.of(binding, binding));

        assertThrows(BusinessException.class, () -> service.createRecoveryChallenge(
                new HelperBindingRecoveryChallengeRequest(
                        binding.getPublicKeySpki(), "installation-1", "1.0.0-beta.4.22"
                ),
                audit()
        ));

        verify(mapper, never()).insertChallenge(any());
    }

    @Test
    void legacyRenewalWithoutVersionUsesV1AndNeverOverwritesMetadata() throws Exception {
        DeviceBindingRecord binding = binding();
        when(mapper.selectActiveBindingForHelper("binding-1")).thenReturn(binding);
        when(mapper.insertChallenge(any())).thenReturn(1);

        DeviceChallengeResponse response = service.createChallenge(
                new HelperChallengeRequest("binding-1", null), audit()
        );

        ArgumentCaptor<DeviceChallengeRecord> challengeCaptor =
                ArgumentCaptor.forClass(DeviceChallengeRecord.class);
        verify(mapper).insertChallenge(challengeCaptor.capture());
        DeviceChallengeRecord challenge = challengeCaptor.getValue();
        assertEquals("Jane PC", challenge.getDeviceLabel());
        assertEquals("win32", challenge.getPlatform());
        assertEquals("", challenge.getAppVersion());
        assertEquals("", challenge.getInstallationId());
        assertEquals(
                "tos-helper-token-v1\n" + response.challengeId() + "\n" + response.nonce(),
                response.signingPayload()
        );

        when(mapper.selectChallengeForUpdate(response.challengeId())).thenReturn(challenge);
        when(mapper.consumeChallenge(anyString(), any())).thenReturn(1);
        when(mapper.insertHelperToken(any())).thenReturn(1);

        service.completeChallenge(
                new DeviceChallengeCompleteRequest(
                        response.challengeId(), response.nonce(), sign(response.signingPayload())
                ),
                audit()
        );

        verify(mapper, never()).updateActiveDeviceAppVersion(anyString(), anyString());
        verify(mapper).insertHelperToken(any());
    }

    @Test
    void wrongSignatureNeverConsumesChallengeOrUpdatesVersion() {
        DeviceBindingRecord binding = binding();
        when(mapper.selectActiveBindingForHelper("binding-1")).thenReturn(binding);
        when(mapper.insertChallenge(any())).thenReturn(1);
        DeviceChallengeResponse response = service.createChallenge(
                new HelperChallengeRequest("binding-1", "1.0.0-beta.4.21"), audit()
        );
        ArgumentCaptor<DeviceChallengeRecord> challengeCaptor =
                ArgumentCaptor.forClass(DeviceChallengeRecord.class);
        verify(mapper).insertChallenge(challengeCaptor.capture());
        when(mapper.selectChallengeForUpdate(response.challengeId())).thenReturn(challengeCaptor.getValue());

        assertThrows(BusinessException.class, () -> service.completeChallenge(
                new DeviceChallengeCompleteRequest(
                        response.challengeId(), response.nonce(), Base64.getEncoder().encodeToString(new byte[64])
                ),
                audit()
        ));

        verify(mapper, never()).consumeChallenge(anyString(), any());
        verify(mapper, never()).updateActiveDeviceAppVersion(anyString(), anyString());
        verify(mapper, never()).insertHelperToken(any());
    }

    private DeviceIdentityProperties properties() {
        return new DeviceIdentityProperties(
                Duration.ofMinutes(2), Duration.ofMinutes(10), Duration.ofMinutes(15),
                Duration.ofSeconds(5), "/#/settings/devices/pair", INTROSPECTION_SECRET,
                Duration.ofDays(7), Duration.ofDays(30), 1000
        );
    }

    private DeviceBindingRecord binding() {
        DeviceBindingRecord binding = new DeviceBindingRecord();
        binding.setBindingId("binding-1");
        binding.setTenantId("tenant-1");
        binding.setUserId("user-1");
        binding.setUsername("jane.user");
        binding.setDeviceId("device-1");
        binding.setDeviceLabel("Jane PC");
        binding.setPlatform("win32");
        binding.setAppVersion("1.0.0-beta.4.19");
        binding.setInstallationId("installation-1");
        binding.setPublicKeySpki(Base64.getEncoder().encodeToString(keyPair.getPublic().getEncoded()));
        binding.setPublicKeyFingerprint("fingerprint-1");
        binding.setBindingStatus("ACTIVE");
        binding.setBoundAt(Instant.parse("2026-08-29T18:20:45Z"));
        return binding;
    }

    private DeviceChallengeRecord challenge() {
        DeviceChallengeRecord challenge = new DeviceChallengeRecord();
        challenge.setChallengeId("challenge-1");
        challenge.setChallengePurpose("HELPER_TOKEN");
        challenge.setNonceHash(new DeviceCryptography().hashSecret("nonce-value"));
        return challenge;
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "trace-1");
    }

    private String sign(String payload) throws Exception {
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(keyPair.getPrivate());
        signer.update(payload.getBytes(StandardCharsets.UTF_8));
        return Base64.getEncoder().encodeToString(signer.sign());
    }
}
