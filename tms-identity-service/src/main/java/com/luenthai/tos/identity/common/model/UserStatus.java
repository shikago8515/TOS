package com.luenthai.tos.identity.common.model;

/**
 * 账号生命周期状态；待审批和已拒绝账号不能创建登录会话。
 */
public enum UserStatus {
    PENDING,
    ACTIVE,
    REJECTED
}
