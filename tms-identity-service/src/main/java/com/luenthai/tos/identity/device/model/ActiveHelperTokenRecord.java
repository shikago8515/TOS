package com.luenthai.tos.identity.device.model;

import java.time.Instant;

/** 联表校验用户、组织、设备和绑定仍有效后的 Helper Token 视图。 */
public class ActiveHelperTokenRecord {
    private String tokenId;
    private String tenantId;
    private String userId;
    private String username;
    private String deviceId;
    private String bindingId;
    private String scopeCsv;
    private Instant expiresAt;

    public String getTokenId() { return tokenId; }
    public void setTokenId(String tokenId) { this.tokenId = tokenId; }
    public String getTenantId() { return tenantId; }
    public void setTenantId(String tenantId) { this.tenantId = tenantId; }
    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    public String getDeviceId() { return deviceId; }
    public void setDeviceId(String deviceId) { this.deviceId = deviceId; }
    public String getBindingId() { return bindingId; }
    public void setBindingId(String bindingId) { this.bindingId = bindingId; }
    public String getScopeCsv() { return scopeCsv; }
    public void setScopeCsv(String scopeCsv) { this.scopeCsv = scopeCsv; }
    public Instant getExpiresAt() { return expiresAt; }
    public void setExpiresAt(Instant expiresAt) { this.expiresAt = expiresAt; }
}
