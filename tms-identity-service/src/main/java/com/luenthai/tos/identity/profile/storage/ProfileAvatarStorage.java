package com.luenthai.tos.identity.profile.storage;

/** 头像对象存储边界，业务层不直接依赖 MinIO SDK。 */
public interface ProfileAvatarStorage {

    StoredAvatarObject put(String tenantId, String userId, ValidatedAvatarImage image);

    byte[] get(String objectKey);

    void delete(String objectKey);
}
