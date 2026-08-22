package com.luenthai.tos.identity.profile.storage;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.profile.config.ProfileAvatarStorageProperties;
import io.minio.BucketExistsArgs;
import io.minio.GetObjectArgs;
import io.minio.GetObjectResponse;
import io.minio.MakeBucketArgs;
import io.minio.MinioClient;
import io.minio.ObjectWriteResponse;
import io.minio.PutObjectArgs;
import io.minio.RemoveObjectArgs;
import io.minio.errors.ErrorResponseException;
import java.io.ByteArrayInputStream;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import okhttp3.OkHttpClient;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** 使用私有 MinIO 桶保存头像对象，绝不生成公开 URL。 */
@Component
public class MinioProfileAvatarStorage implements ProfileAvatarStorage {

    private static final Logger LOGGER = LoggerFactory.getLogger(MinioProfileAvatarStorage.class);
    private static final Set<String> AUTHENTICATION_ERROR_CODES = Set.of(
            "signaturedoesnotmatch", "invalidaccesskeyid", "accessdenied",
            "expiredtoken", "invalidtoken"
    );
    private final ProfileAvatarStorageProperties properties;
    private final MinioClient client;
    private final AtomicBoolean bucketReady = new AtomicBoolean(false);

    @Autowired
    public MinioProfileAvatarStorage(ProfileAvatarStorageProperties properties) {
        this.properties = properties;
        this.client = buildClient(properties);
    }

    MinioProfileAvatarStorage(ProfileAvatarStorageProperties properties, MinioClient client) {
        this.properties = properties;
        this.client = client;
    }

    @Override
    public StoredAvatarObject put(String tenantId, String userId, ValidatedAvatarImage image) {
        ensureBucket();
        MinioClient currentClient = requireClient();
        String bucket = requireBucket();
        String objectKey = "avatars/%s/%s/%s.%s".formatted(
                safeSegment(tenantId), safeSegment(userId), UUID.randomUUID(), image.extension()
        );
        try (ByteArrayInputStream input = new ByteArrayInputStream(image.bytes())) {
            ObjectWriteResponse response = currentClient.putObject(PutObjectArgs.builder()
                    .bucket(bucket)
                    .object(objectKey)
                    .contentType(image.contentType())
                    .stream(input, (long) image.bytes().length, -1L)
                    .build());
            return new StoredAvatarObject(objectKey, cleanEtag(response.etag()));
        } catch (Exception exception) {
            throw storageFailure("上传头像", exception);
        }
    }

    @Override
    public byte[] get(String objectKey) {
        ensureBucket();
        MinioClient currentClient = requireClient();
        String bucket = requireBucket();
        try (GetObjectResponse response = currentClient.getObject(GetObjectArgs.builder()
                .bucket(bucket)
                .object(objectKey)
                .build())) {
            byte[] bytes = response.readNBytes(properties.boundedMaximumBytes() + 1);
            if (bytes.length > properties.boundedMaximumBytes()) {
                throw new IllegalStateException("stored avatar exceeds configured maximum");
            }
            return bytes;
        } catch (Exception exception) {
            throw storageFailure("读取头像", exception);
        }
    }

    @Override
    public void delete(String objectKey) {
        if (objectKey == null || objectKey.isBlank()) return;
        ensureBucket();
        MinioClient currentClient = requireClient();
        String bucket = requireBucket();
        try {
            currentClient.removeObject(RemoveObjectArgs.builder()
                    .bucket(bucket)
                    .object(objectKey)
                    .build());
        } catch (Exception exception) {
            throw storageFailure("清理头像对象", exception);
        }
    }

    private void ensureBucket() {
        if (!properties.createBucket() || bucketReady.get()) return;
        synchronized (bucketReady) {
            if (bucketReady.get()) return;
            // 生产环境由运维预建私有桶。关闭自动建桶时不得再调用 bucketExists，
            // 否则头像服务账号会被迫拥有桶管理权限，违背最小权限边界。
            try {
                MinioClient currentClient = requireClient();
                String bucket = requireBucket();
                boolean exists = currentClient.bucketExists(BucketExistsArgs.builder().bucket(bucket).build());
                if (!exists) {
                    currentClient.makeBucket(MakeBucketArgs.builder().bucket(bucket).build());
                }
                bucketReady.set(true);
            } catch (BusinessException exception) {
                throw exception;
            } catch (Exception exception) {
                throw storageFailure("初始化头像存储桶", exception);
            }
        }
    }

    private MinioClient requireClient() {
        if (client == null) {
            throw configurationFailure("头像存储尚未正确配置，请联系管理员");
        }
        return client;
    }

    private String requireBucket() {
        String bucket = properties.bucket() == null ? "" : properties.bucket().trim();
        if (bucket.isEmpty()) throw configurationFailure("头像存储桶尚未配置，请联系管理员");
        return bucket;
    }

    private String safeSegment(String value) {
        String normalized = value == null ? "unknown" : value.replaceAll("[^A-Za-z0-9_-]", "_");
        return normalized.isBlank() ? "unknown" : normalized.substring(0, Math.min(64, normalized.length()));
    }

    private String cleanEtag(String value) {
        return value == null ? "" : value.replace("\"", "").trim();
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    private static MinioClient buildClient(ProfileAvatarStorageProperties properties) {
        if (isBlank(properties.accessKey()) || isBlank(properties.secretKey())) {
            return null;
        }
        if (isBlank(properties.endpoint())) {
            throw configurationFailure("头像存储地址尚未配置，请联系管理员");
        }
        try {
            OkHttpClient httpClient = new OkHttpClient.Builder()
                    .connectTimeout(5, TimeUnit.SECONDS)
                    .writeTimeout(15, TimeUnit.SECONDS)
                    .readTimeout(15, TimeUnit.SECONDS)
                    .callTimeout(20, TimeUnit.SECONDS)
                    .build();
            return MinioClient.builder()
                    .endpoint(properties.endpoint().trim())
                    .credentials(properties.accessKey().trim(), properties.secretKey().trim())
                    .httpClient(httpClient)
                    .build();
        } catch (RuntimeException exception) {
            LOGGER.warn(
                    "Profile avatar storage client configuration is invalid ({})",
                    exception.getClass().getSimpleName()
            );
            throw configurationFailure("头像存储配置无效，请联系管理员");
        }
    }

    private BusinessException storageFailure(String operation, Exception exception) {
        String s3Code = readS3Code(exception);
        if (!s3Code.isBlank()) {
            LOGGER.warn("Profile avatar storage operation failed: {} (s3Code={})", operation, s3Code);
        } else {
            LOGGER.warn(
                    "Profile avatar storage operation failed: {} ({})",
                    operation,
                    exception.getClass().getSimpleName()
            );
        }

        String normalizedCode = s3Code.toLowerCase(Locale.ROOT);
        if (AUTHENTICATION_ERROR_CODES.contains(normalizedCode)) {
            return new BusinessException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    ErrorCode.AVATAR_STORAGE_AUTH_FAILED,
                    "头像存储认证失败，请联系管理员检查 MinIO 配置"
            );
        }
        if ("nosuchbucket".equals(normalizedCode)) {
            return new BusinessException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    ErrorCode.AVATAR_STORAGE_BUCKET_MISSING,
                    "头像存储桶不存在，请联系管理员完成初始化"
            );
        }
        return new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE,
                ErrorCode.AVATAR_STORAGE_UNAVAILABLE,
                "头像存储暂时不可用，请稍后重试"
        );
    }

    private String readS3Code(Exception exception) {
        if (!(exception instanceof ErrorResponseException errorResponseException)
                || errorResponseException.errorResponse() == null
                || errorResponseException.errorResponse().code() == null) {
            return "";
        }
        return errorResponseException.errorResponse().code().trim();
    }

    private static BusinessException configurationFailure(String message) {
        LOGGER.warn("Profile avatar storage configuration is unavailable");
        return new BusinessException(
                HttpStatus.SERVICE_UNAVAILABLE,
                ErrorCode.AVATAR_STORAGE_CONFIGURATION_INVALID,
                message
        );
    }
}
