package com.luenthai.tos.identity.device.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.HexFormat;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** Ed25519、公钥指纹和不可逆凭据摘要的集中安全实现。 */
@Component
public class DeviceCryptography {

    private static final int SECRET_BYTES = 32;
    private static final char[] USER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".toCharArray();
    private final SecureRandom secureRandom = new SecureRandom();

    /** 解析标准 Base64 SPKI DER，并返回规范化公钥和 SHA-256 指纹。 */
    public ValidatedPublicKey requirePublicKey(String publicKeySpki) {
        try {
            byte[] encoded = Base64.getDecoder().decode(publicKeySpki);
            if (encoded.length < 32 || encoded.length > 128) {
                throw invalidKey();
            }
            PublicKey key = KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(encoded));
            String normalized = Base64.getEncoder().encodeToString(key.getEncoded());
            return new ValidatedPublicKey(key, normalized, sha256Hex(key.getEncoded()));
        } catch (IllegalArgumentException | GeneralSecurityException exception) {
            throw invalidKey();
        }
    }

    /** 校验标准 Base64 Ed25519 签名；格式或算法错误一律返回 false。 */
    public boolean verify(ValidatedPublicKey publicKey, String payload, String encodedSignature) {
        try {
            byte[] signatureBytes = Base64.getDecoder().decode(encodedSignature);
            if (signatureBytes.length != 64) {
                return false;
            }
            Signature verifier = Signature.getInstance("Ed25519");
            verifier.initVerify(publicKey.key());
            verifier.update(payload.getBytes(StandardCharsets.UTF_8));
            return verifier.verify(signatureBytes);
        } catch (IllegalArgumentException | GeneralSecurityException exception) {
            return false;
        }
    }

    /** 限制客户端随机 nonce 的解码后长度，阻止异常大输入进入签名路径。 */
    public void requireProofNonce(String encodedNonce) {
        try {
            byte[] nonce = Base64.getDecoder().decode(encodedNonce);
            if (nonce.length < 16 || nonce.length > 64) {
                throw invalidChallenge();
            }
        } catch (IllegalArgumentException exception) {
            throw invalidChallenge();
        }
    }

    /** 生成 256-bit URL-safe 随机凭据。 */
    public String randomSecret() {
        byte[] bytes = new byte[SECRET_BYTES];
        secureRandom.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    /** 生成约 40-bit、排除易混字符的短用户码。 */
    public String randomUserCode() {
        StringBuilder value = new StringBuilder(9);
        for (int index = 0; index < 8; index++) {
            if (index == 4) {
                value.append('-');
            }
            value.append(USER_CODE_ALPHABET[secureRandom.nextInt(USER_CODE_ALPHABET.length)]);
        }
        return value.toString();
    }

    /** 对 opaque 凭据生成固定长度不可逆摘要。 */
    public String hashSecret(String value) {
        return sha256Hex(value.getBytes(StandardCharsets.UTF_8));
    }

    /** 使用常量时间比较两个短文本，避免共享秘密比较泄漏前缀。 */
    public boolean constantEquals(String expected, String supplied) {
        byte[] left = String.valueOf(expected == null ? "" : expected).getBytes(StandardCharsets.UTF_8);
        byte[] right = String.valueOf(supplied == null ? "" : supplied).getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(left, right);
    }

    private String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private BusinessException invalidKey() {
        return new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.DEVICE_KEY_INVALID, "设备公钥格式无效");
    }

    private BusinessException invalidChallenge() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST, ErrorCode.DEVICE_CHALLENGE_INVALID, "设备签名挑战无效或已过期"
        );
    }

    /** 已解析且规范化的 Ed25519 公钥。 */
    public record ValidatedPublicKey(PublicKey key, String spkiBase64, String fingerprint) {
    }
}
