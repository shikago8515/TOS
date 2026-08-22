package com.luenthai.tos.identity.profile.storage;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.profile.config.ProfileAvatarStorageProperties;
import io.minio.BucketExistsArgs;
import io.minio.MinioClient;
import io.minio.PutObjectArgs;
import io.minio.errors.ErrorResponseException;
import io.minio.messages.ErrorResponse;
import org.junit.jupiter.api.Test;

/** 头像 MinIO 最小权限边界测试。 */
class MinioProfileAvatarStorageTest {

    @Test
    void skipsBucketManagementProbeWhenBucketIsPreProvisioned() throws Exception {
        MinioClient client = mock(MinioClient.class);
        when(client.putObject(any(PutObjectArgs.class))).thenThrow(new IllegalStateException("simulated write failure"));
        MinioProfileAvatarStorage storage = new MinioProfileAvatarStorage(
                new ProfileAvatarStorageProperties(
                        "http://127.0.0.1:19000", "avatar-user", "avatar-secret",
                        "tos-profile-assets", 3L * 1024L * 1024L, false
                ),
                client
        );

        BusinessException exception = assertThrows(BusinessException.class, () -> storage.put(
                "tenant-1", "user-1", new ValidatedAvatarImage(new byte[] {1, 2, 3}, "image/png", "png")
        ));

        assertEquals(ErrorCode.AVATAR_STORAGE_UNAVAILABLE, exception.getErrorCode());
        verify(client, never()).bucketExists(any(BucketExistsArgs.class));
    }

    @Test
    void reportsCredentialMismatchWithStableStorageAuthenticationCode() throws Exception {
        MinioClient client = mock(MinioClient.class);
        ErrorResponseException failure = s3Failure("SignatureDoesNotMatch");
        when(client.putObject(any(PutObjectArgs.class))).thenThrow(failure);
        MinioProfileAvatarStorage storage = storage(client, false);

        BusinessException exception = assertThrows(BusinessException.class, () -> storage.put(
                "tenant-1", "user-1", avatar()
        ));

        assertEquals(ErrorCode.AVATAR_STORAGE_AUTH_FAILED, exception.getErrorCode());
    }

    @Test
    void reportsMissingPreProvisionedBucketWithStableCode() throws Exception {
        MinioClient client = mock(MinioClient.class);
        ErrorResponseException failure = s3Failure("NoSuchBucket");
        when(client.putObject(any(PutObjectArgs.class))).thenThrow(failure);
        MinioProfileAvatarStorage storage = storage(client, false);

        BusinessException exception = assertThrows(BusinessException.class, () -> storage.put(
                "tenant-1", "user-1", avatar()
        ));

        assertEquals(ErrorCode.AVATAR_STORAGE_BUCKET_MISSING, exception.getErrorCode());
    }

    @Test
    void rejectsAnUnconfiguredStorageBeforeAttemptingAnObjectWrite() {
        MinioProfileAvatarStorage storage = new MinioProfileAvatarStorage(
                new ProfileAvatarStorageProperties(
                        "http://127.0.0.1:19010", "", "", "tos-profile-assets",
                        3L * 1024L * 1024L, false
                ),
                null
        );

        BusinessException exception = assertThrows(BusinessException.class, () -> storage.put(
                "tenant-1", "user-1", avatar()
        ));

        assertEquals(ErrorCode.AVATAR_STORAGE_CONFIGURATION_INVALID, exception.getErrorCode());
    }

    private MinioProfileAvatarStorage storage(MinioClient client, boolean createBucket) {
        return new MinioProfileAvatarStorage(
                new ProfileAvatarStorageProperties(
                        "http://127.0.0.1:19010", "avatar-user", "avatar-secret",
                        "tos-profile-assets", 3L * 1024L * 1024L, createBucket
                ),
                client
        );
    }

    private ValidatedAvatarImage avatar() {
        return new ValidatedAvatarImage(new byte[] {1, 2, 3}, "image/png", "png");
    }

    private ErrorResponseException s3Failure(String code) {
        ErrorResponseException exception = mock(ErrorResponseException.class);
        ErrorResponse response = mock(ErrorResponse.class);
        when(exception.errorResponse()).thenReturn(response);
        when(response.code()).thenReturn(code);
        return exception;
    }
}
