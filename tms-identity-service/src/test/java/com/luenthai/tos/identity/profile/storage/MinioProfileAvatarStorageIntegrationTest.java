package com.luenthai.tos.identity.profile.storage;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import com.luenthai.tos.identity.profile.config.ProfileAvatarStorageProperties;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;

/**
 * 对开发环境真实 MinIO 执行头像对象写入、读取、删除闭环。
 * 默认跳过，只有显式设置 TOS_IDENTITY_MINIO_INTEGRATION=true 才会运行。
 */
class MinioProfileAvatarStorageIntegrationTest {

    @Test
    void writesReadsAndDeletesAnIsolatedAvatarObject() {
        Assumptions.assumeTrue(Boolean.parseBoolean(environment("TOS_IDENTITY_MINIO_INTEGRATION")));
        ProfileAvatarStorageProperties properties = new ProfileAvatarStorageProperties(
                requiredEnvironment("TOS_IDENTITY_MINIO_ENDPOINT"),
                requiredEnvironment("TOS_IDENTITY_MINIO_ACCESS_KEY"),
                requiredEnvironment("TOS_IDENTITY_MINIO_SECRET_KEY"),
                requiredEnvironment("TOS_IDENTITY_MINIO_AVATAR_BUCKET"),
                3L * 1024L * 1024L,
                Boolean.parseBoolean(environment("TOS_IDENTITY_MINIO_CREATE_BUCKET"))
        );
        MinioProfileAvatarStorage storage = new MinioProfileAvatarStorage(properties);
        byte[] expected = new byte[] {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};

        StoredAvatarObject stored = storage.put(
                "integration-test", "avatar-chain", new ValidatedAvatarImage(expected, "image/png", "png")
        );
        try {
            assertFalse(stored.objectKey().isBlank());
            assertArrayEquals(expected, storage.get(stored.objectKey()));
        } finally {
            storage.delete(stored.objectKey());
        }
    }

    private String requiredEnvironment(String name) {
        String value = environment(name);
        if (value.isBlank()) {
            throw new IllegalStateException("Required integration environment is missing: " + name);
        }
        return value;
    }

    private String environment(String name) {
        String value = System.getenv(name);
        return value == null ? "" : value.trim();
    }
}
