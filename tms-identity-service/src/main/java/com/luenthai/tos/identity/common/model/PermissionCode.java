package com.luenthai.tos.identity.common.model;

/**
 * 身份服务对前端与网关公开的稳定权限码。
 */
public final class PermissionCode {

    public static final String TOS_PORTAL_USE = "tos.portal.use";
    public static final String CLOUD_DRIVE_OPEN = "cloud.drive.open";
    public static final String IAM_USER_MANAGE = "iam.user.manage";

    private PermissionCode() {
    }
}
