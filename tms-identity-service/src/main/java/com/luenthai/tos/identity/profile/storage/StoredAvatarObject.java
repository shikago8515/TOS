package com.luenthai.tos.identity.profile.storage;

/** MinIO 写入后的稳定对象引用。 */
public record StoredAvatarObject(String objectKey, String etag) {
}
