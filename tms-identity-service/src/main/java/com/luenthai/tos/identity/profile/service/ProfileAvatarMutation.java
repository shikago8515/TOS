package com.luenthai.tos.identity.profile.service;

/** 头像元数据切换结果，用于在事务提交后清理旧对象。 */
public record ProfileAvatarMutation(String previousObjectKey, boolean changed) {
}
