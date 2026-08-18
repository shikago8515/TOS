package com.luenthai.tos.identity.notification.model;

/** 工厂事件分发使用的最小接收人读模型。 */
public class FactoryNotificationRecipientRecord {

    private String userId;
    private String tenantId;
    private String email;
    private boolean emailEnabled;

    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public String getTenantId() { return tenantId; }
    public void setTenantId(String tenantId) { this.tenantId = tenantId; }
    public String getEmail() { return email; }
    public void setEmail(String email) { this.email = email; }
    public boolean isEmailEnabled() { return emailEnabled; }
    public void setEmailEnabled(boolean emailEnabled) { this.emailEnabled = emailEnabled; }
}
