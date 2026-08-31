package com.luenthai.tos.identity.common.model;

/**
 * 身份服务对前端与网关公开的稳定权限码。
 */
public final class PermissionCode {

    public static final String TOS_PORTAL_USE = "tos.portal.use";
    public static final String CLOUD_DRIVE_OPEN = "cloud.drive.open";
    public static final String IAM_USER_MANAGE = "iam.user.manage";
    public static final String DEVICE_SELF_MANAGE = "device.self.manage";
    public static final String RUN_MONITOR_VIEW = "run.monitor.view";
    public static final String RUN_MONITOR_EVIDENCE_READ = "run.monitor.evidence.read";

    private PermissionCode() {
    }
}
