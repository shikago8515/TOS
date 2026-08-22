package com.luenthai.tos.identity.profile.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 当前用户头像的私有 MinIO 存储配置。
 *
 * @param endpoint MinIO 服务地址
 * @param accessKey 访问密钥
 * @param secretKey 私有密钥
 * @param bucket 私有头像桶名称
 * @param maximumBytes 单个头像允许的最大字节数
 * @param createBucket 桶不存在时是否允许身份服务创建
 */
@ConfigurationProperties(prefix = "identity.profile-avatar")
public record ProfileAvatarStorageProperties(
        String endpoint,
        String accessKey,
        String secretKey,
        String bucket,
        long maximumBytes,
        boolean createBucket
) {

    public int boundedMaximumBytes() {
        long normalized = maximumBytes > 0 ? maximumBytes : 3L * 1024L * 1024L;
        return Math.toIntExact(Math.min(normalized, 10L * 1024L * 1024L));
    }
}
