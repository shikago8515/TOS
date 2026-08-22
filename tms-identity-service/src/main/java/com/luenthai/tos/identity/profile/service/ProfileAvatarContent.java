package com.luenthai.tos.identity.profile.service;

import java.time.Instant;

/** 返回给已授权调用方的头像内容及安全响应元数据。 */
public record ProfileAvatarContent(byte[] bytes, String contentType, String etag, Instant updatedAt) {
}
