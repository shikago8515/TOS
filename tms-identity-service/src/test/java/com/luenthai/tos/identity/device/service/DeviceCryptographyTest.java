package com.luenthai.tos.identity.device.service;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.luenthai.tos.identity.common.error.BusinessException;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Base64;
import org.junit.jupiter.api.Test;

class DeviceCryptographyTest {

    private final DeviceCryptography cryptography = new DeviceCryptography();

    @Test
    void verifiesOnlyTheExactEd25519Payload() throws Exception {
        KeyPair pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        String encodedKey = Base64.getEncoder().encodeToString(pair.getPublic().getEncoded());
        DeviceCryptography.ValidatedPublicKey key = cryptography.requirePublicKey(encodedKey);
        String signature = sign(pair, "trusted-payload");

        assertTrue(cryptography.verify(key, "trusted-payload", signature));
        assertFalse(cryptography.verify(key, "changed-payload", signature));
        assertFalse(cryptography.verify(key, "trusted-payload", Base64.getEncoder().encodeToString(new byte[63])));
    }

    @Test
    void rejectsNonSpkiAndShortProofNonce() {
        assertThrows(BusinessException.class, () -> cryptography.requirePublicKey("not-a-key"));
        assertThrows(BusinessException.class, () -> cryptography.requireProofNonce(
                Base64.getEncoder().encodeToString(new byte[8])
        ));
    }

    private String sign(KeyPair pair, String payload) throws Exception {
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(pair.getPrivate());
        signer.update(payload.getBytes(StandardCharsets.UTF_8));
        return Base64.getEncoder().encodeToString(signer.sign());
    }
}
