package com.luenthai.tos.identity.profile.storage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.profile.config.ProfileAvatarStorageProperties;
import java.io.ByteArrayInputStream;
import org.junit.jupiter.api.Test;

/** 头像白名单声明类型、真实格式识别和大小边界测试。 */
class ProfileAvatarImageValidatorTest {

    @Test
    void acceptsMatchingPngSignature() {
        ProfileAvatarImageValidator validator = validator(1024);
        byte[] png = pngHeader();

        ValidatedAvatarImage result = validator.validate(
                new ByteArrayInputStream(png), "image/png", png.length
        );

        assertEquals("image/png", result.contentType());
        assertEquals("png", result.extension());
    }

    @Test
    void acceptsJpgContentTypeAliases() {
        ProfileAvatarImageValidator validator = validator(1024);
        byte[] jpg = jpegHeader();

        ValidatedAvatarImage jpgAlias = validator.validate(
                new ByteArrayInputStream(jpg), "image/jpg", jpg.length
        );
        ValidatedAvatarImage progressiveJpegAlias = validator.validate(
                new ByteArrayInputStream(jpg), "image/pjpeg; charset=binary", jpg.length
        );

        assertEquals("image/jpeg", jpgAlias.contentType());
        assertEquals("jpg", jpgAlias.extension());
        assertEquals("image/jpeg", progressiveJpegAlias.contentType());
    }

    @Test
    void storesTheDetectedFormatWhenAJpgSuffixActuallyContainsWebp() {
        ProfileAvatarImageValidator validator = validator(1024);
        byte[] webp = webpHeader();

        ValidatedAvatarImage result = validator.validate(
                new ByteArrayInputStream(webp), "image/jpeg", webp.length
        );

        assertEquals("image/webp", result.contentType());
        assertEquals("webp", result.extension());
    }

    @Test
    void rejectsUnsupportedBodiesAndOversizeBodies() {
        ProfileAvatarImageValidator validator = validator(8);
        BusinessException formatError = assertThrows(BusinessException.class, () ->
                validator.validate(new ByteArrayInputStream("<svg/>".getBytes()), "image/png", 6)
        );
        assertEquals(ErrorCode.AVATAR_FORMAT_INVALID, formatError.getErrorCode());

        BusinessException sizeError = assertThrows(BusinessException.class, () ->
                validator.validate(new ByteArrayInputStream(new byte[9]), "image/png", 9)
        );
        assertEquals(ErrorCode.AVATAR_TOO_LARGE, sizeError.getErrorCode());
    }

    private ProfileAvatarImageValidator validator(long maximumBytes) {
        return new ProfileAvatarImageValidator(new ProfileAvatarStorageProperties(
                "http://127.0.0.1:9000", "access", "secret", "avatars", maximumBytes, true
        ));
    }

    private byte[] pngHeader() {
        return new byte[] {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
    }

    private byte[] jpegHeader() {
        return new byte[] {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0};
    }

    private byte[] webpHeader() {
        return new byte[] {'R', 'I', 'F', 'F', 0x04, 0x00, 0x00, 0x00, 'W', 'E', 'B', 'P'};
    }
}
