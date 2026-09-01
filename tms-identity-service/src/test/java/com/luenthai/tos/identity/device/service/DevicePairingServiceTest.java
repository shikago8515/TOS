package com.luenthai.tos.identity.device.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.device.config.DeviceIdentityProperties;
import com.luenthai.tos.identity.device.dto.DevicePairingAuthorizationRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingStartRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingStartResponse;
import com.luenthai.tos.identity.device.dto.DevicePairingTokenRequest;
import com.luenthai.tos.identity.device.dto.DevicePairingTokenResponse;
import com.luenthai.tos.identity.device.dto.HelperTokenResponse;
import com.luenthai.tos.identity.device.mapper.DeviceMapper;
import com.luenthai.tos.identity.device.model.DeviceBindingRecord;
import com.luenthai.tos.identity.device.model.DevicePairingRecord;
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
import org.springframework.http.HttpStatus;

class DevicePairingServiceTest {

    private DeviceMapper mapper;
    private DeviceBindingProvisioner provisioner;
    private HelperTokenService tokenService;
    private DevicePairingService service;
    private KeyPair keyPair;

    @BeforeEach
    void setUp() throws Exception {
        mapper = mock(DeviceMapper.class);
        provisioner = mock(DeviceBindingProvisioner.class);
        tokenService = mock(HelperTokenService.class);
        DeviceIdentityProperties properties = properties();
        service = new DevicePairingService(
                mapper, new DeviceCryptography(), new DevicePolicy(properties), provisioner,
                tokenService, mock(AuditService.class)
        );
        keyPair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
    }

    @Test
    void startStoresOnlyCodeHashesAndReturnsWebVerificationContract() throws Exception {
        when(mapper.insertPairing(any())).thenReturn(1);
        String proofNonce = Base64.getEncoder().encodeToString(new byte[32]);
        DevicePairingStartRequest request = new DevicePairingStartRequest(
                publicKey(), proofNonce, sign("tos-device-pairing-start-v1\n" + proofNonce),
                "Jane laptop", "win32", "1.0.0", "install-1"
        );

        DevicePairingStartResponse response = service.start(request, audit());

        ArgumentCaptor<DevicePairingRecord> captor = ArgumentCaptor.forClass(DevicePairingRecord.class);
        verify(mapper).insertPairing(captor.capture());
        assertNotEquals(response.deviceCode(), captor.getValue().getDeviceCodeHash());
        assertNotEquals(response.userCode().replace("-", ""), captor.getValue().getUserCodeHash());
        assertEquals(64, captor.getValue().getDeviceCodeHash().length());
        assertEquals("/#/settings/devices/pair", response.verificationUri());
        assertEquals(5, response.pollIntervalSeconds());
    }

    @Test
    void signedPendingPollDoesNotCreateBindingOrToken() throws Exception {
        String deviceCode = "device-code-value-with-enough-entropy-123456";
        String nonce = Base64.getEncoder().encodeToString(new byte[32]);
        DevicePairingRecord pairing = pairing("PENDING");
        when(mapper.selectPairingByDeviceCodeForUpdate(any())).thenReturn(pairing);

        DevicePairingTokenResponse response = service.pollToken(
                new DevicePairingTokenRequest(
                        deviceCode,
                        nonce,
                        sign("tos-device-pairing-token-v1\n" + deviceCode + "\n" + nonce)
                ),
                audit()
        );

        assertEquals("PENDING", response.status());
        verify(mapper).touchPairingPoll(any(), any());
    }

    @Test
    void approvedPollConsumesOnceAndIssuesBoundToken() throws Exception {
        String deviceCode = "device-code-value-with-enough-entropy-123456";
        String nonce = Base64.getEncoder().encodeToString(new byte[32]);
        DevicePairingRecord pairing = pairing("APPROVED");
        pairing.setTenantId("tenant-1");
        pairing.setUserId("user-1");
        DeviceBindingRecord binding = new DeviceBindingRecord();
        binding.setBindingId("binding-1");
        binding.setDeviceId("device-1");
        when(mapper.selectPairingByDeviceCodeForUpdate(any())).thenReturn(pairing);
        when(provisioner.provisionApprovedPairing(any(), any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(binding);
        when(mapper.consumePairing(eq("pairing-1"), any())).thenReturn(1);
        when(tokenService.issueForBinding(any(), any(), any())).thenReturn(new HelperTokenResponse(
                "helper-token", "Helper", Instant.now().plusSeconds(600),
                "binding-1", "device-1", "user-1", HelperTokenService.HELPER_SCOPES
        ));

        DevicePairingTokenResponse response = service.pollToken(
                new DevicePairingTokenRequest(
                        deviceCode, nonce,
                        sign("tos-device-pairing-token-v1\n" + deviceCode + "\n" + nonce)
                ),
                audit()
        );

        assertEquals("AUTHORIZED", response.status());
        assertEquals("helper-token", response.accessToken());
        assertEquals(HelperTokenService.HELPER_SCOPES, response.scopes());
    }

    @Test
    void alreadyApprovedCodeCannotBeClaimedAcrossTenant() {
        DevicePairingRecord pairing = pairing("APPROVED");
        pairing.setTenantId("tenant-other");
        pairing.setUserId("user-other");
        when(mapper.selectPairingByUserCodeForUpdate(any())).thenReturn(pairing);

        assertThrows(BusinessException.class, () -> service.approve(
                principal(), new DevicePairingAuthorizationRequest("ABCD-EFGH"), audit()
        ));
    }

    @Test
    void automaticApprovalRejectsAChangedAuthenticatedSubject() {
        assertThrows(BusinessException.class, () -> service.approve(
                principal(),
                new DevicePairingAuthorizationRequest(
                        "ABCD-EFGH",
                        "99999999-9999-4999-8999-999999999999"
                ),
                audit()
        ));

        verify(mapper, never()).selectPairingByUserCodeForUpdate(any());
        verify(mapper, never()).approvePairing(any(), any(), any(), any());
    }

    @Test
    void pendingApprovalDefersBindingChangesUntilTheNewHelperCollectsItsToken() {
        DevicePairingRecord pairing = pairing("PENDING");
        when(mapper.selectPairingByUserCodeForUpdate(any())).thenReturn(pairing);
        when(mapper.approvePairing(any(), any(), any(), any())).thenReturn(1);

        service.approve(
                principal(), new DevicePairingAuthorizationRequest("ABCD-EFGH"), audit()
        );

        verify(mapper).approvePairing(any(), any(), any(), any());
        verify(provisioner, never()).provisionApprovedPairing(
                any(), any(), any(), any(), any(), any(), any(), any(), any()
        );
    }

    @Test
    void wrongPollSignatureIsRejectedBeforeStatusDisclosure() {
        DevicePairingRecord pairing = pairing("PENDING");
        when(mapper.selectPairingByDeviceCodeForUpdate(any())).thenReturn(pairing);
        String nonce = Base64.getEncoder().encodeToString(new byte[32]);

        assertThrows(BusinessException.class, () -> service.pollToken(
                new DevicePairingTokenRequest(
                        "device-code-value-with-enough-entropy-123456", nonce,
                        Base64.getEncoder().encodeToString(new byte[64])
                ),
                audit()
        ));
    }

    private DevicePairingRecord pairing(String status) {
        DevicePairingRecord pairing = new DevicePairingRecord();
        pairing.setPairingId("pairing-1");
        pairing.setPublicKeySpki(publicKey());
        pairing.setPublicKeyFingerprint("fingerprint-1");
        pairing.setDeviceLabel("Jane laptop");
        pairing.setPlatform("win32");
        pairing.setAppVersion("1.0.0");
        pairing.setInstallationId("install-1");
        pairing.setPairingStatus(status);
        pairing.setExpiresAt(Instant.now().plusSeconds(600));
        return pairing;
    }

    private IdentityPrincipal principal() {
        return new IdentityPrincipal(
                "user-1", "jane.user", "tenant-1", "HEADQUARTERS", List.of("TOS_BUSINESS"),
                List.of(), false
        );
    }

    private String publicKey() {
        return Base64.getEncoder().encodeToString(keyPair.getPublic().getEncoded());
    }

    private String sign(String payload) throws Exception {
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(keyPair.getPrivate());
        signer.update(payload.getBytes(StandardCharsets.UTF_8));
        return Base64.getEncoder().encodeToString(signer.sign());
    }

    private DeviceIdentityProperties properties() {
        return new DeviceIdentityProperties(
                Duration.ofMinutes(2), Duration.ofMinutes(10), Duration.ofMinutes(15),
                Duration.ofSeconds(5), "/#/settings/devices/pair",
                "01234567890123456789012345678901", Duration.ofDays(7), Duration.ofDays(30), 1000
        );
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "trace-1");
    }
}
