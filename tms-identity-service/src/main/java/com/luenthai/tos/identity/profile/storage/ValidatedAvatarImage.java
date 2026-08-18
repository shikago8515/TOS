package com.luenthai.tos.identity.profile.storage;

/** 通过服务端文件头校验后的头像内容。 */
public record ValidatedAvatarImage(byte[] bytes, String contentType, String extension) {
}
