package com.luenthai.tos.identity.profile.storage;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.profile.config.ProfileAvatarStorageProperties;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** 以魔数判定头像真实格式，并拒绝 SVG、GIF 及其他非白名单内容。 */
@Component
public class ProfileAvatarImageValidator {

    private final ProfileAvatarStorageProperties properties;

    public ProfileAvatarImageValidator(ProfileAvatarStorageProperties properties) {
        this.properties = properties;
    }

    public ValidatedAvatarImage validate(InputStream input, String declaredContentType, long declaredLength) {
        int maximumBytes = properties.boundedMaximumBytes();
        if (declaredLength > maximumBytes) {
            throw tooLarge();
        }

        byte[] bytes;
        try {
            bytes = input.readNBytes(maximumBytes + 1);
        } catch (IOException exception) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST, ErrorCode.AVATAR_FORMAT_INVALID, "无法读取头像文件，请重新选择"
            );
        }
        if (bytes.length == 0) {
            throw invalidFormat();
        }
        if (bytes.length > maximumBytes) {
            throw tooLarge();
        }

        String contentType = normalizeContentType(declaredContentType);
        String detected = detectContentType(bytes);
        if (!isSupportedContentType(contentType) || detected.isEmpty()) {
            throw invalidFormat();
        }
        // 浏览器可能按 .jpg 后缀声明 image/jpeg，但文件实际是 WebP；两者均在白名单时以真实格式入库。
        return new ValidatedAvatarImage(bytes, detected, extensionFor(detected));
    }

    private boolean isSupportedContentType(String contentType) {
        return "image/png".equals(contentType)
                || "image/jpeg".equals(contentType)
                || "image/webp".equals(contentType);
    }

    private String normalizeContentType(String value) {
        String normalized = value == null ? "" : value.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
        return switch (normalized) {
            case "image/jpg", "image/pjpeg" -> "image/jpeg";
            default -> normalized;
        };
    }

    private String detectContentType(byte[] bytes) {
        if (bytes.length >= 8
                && unsigned(bytes[0]) == 0x89 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G'
                && unsigned(bytes[4]) == 0x0D && unsigned(bytes[5]) == 0x0A
                && unsigned(bytes[6]) == 0x1A && unsigned(bytes[7]) == 0x0A) {
            return "image/png";
        }
        if (bytes.length >= 3
                && unsigned(bytes[0]) == 0xFF && unsigned(bytes[1]) == 0xD8 && unsigned(bytes[2]) == 0xFF) {
            return "image/jpeg";
        }
        if (bytes.length >= 12
                && matchesAscii(bytes, 0, "RIFF") && matchesAscii(bytes, 8, "WEBP")) {
            return "image/webp";
        }
        return "";
    }

    private boolean matchesAscii(byte[] bytes, int offset, String expected) {
        for (int index = 0; index < expected.length(); index++) {
            if (bytes[offset + index] != expected.charAt(index)) return false;
        }
        return true;
    }

    private int unsigned(byte value) {
        return value & 0xFF;
    }

    private String extensionFor(String contentType) {
        return switch (contentType) {
            case "image/png" -> "png";
            case "image/webp" -> "webp";
            default -> "jpg";
        };
    }

    private BusinessException invalidFormat() {
        return new BusinessException(
                HttpStatus.UNSUPPORTED_MEDIA_TYPE,
                ErrorCode.AVATAR_FORMAT_INVALID,
                "头像仅支持 PNG、JPG、JPEG 或 WebP 图片"
        );
    }

    private BusinessException tooLarge() {
        return new BusinessException(
                HttpStatus.PAYLOAD_TOO_LARGE,
                ErrorCode.AVATAR_TOO_LARGE,
                "头像文件不能超过 3 MB"
        );
    }
}
