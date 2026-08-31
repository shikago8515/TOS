package com.luenthai.tos.identity.device.model;

import java.time.Instant;

/** Helper Token 持久化记录，tokenHash 之外不保存原始令牌。 */
public class HelperTokenRecord {
    private String tokenId;
    private String tokenHash;
    private String tenantId;
    private String userId;
    private String deviceId;
    private String bindingId;
    private String scopeCsv;
    private Instant expiresAt;
    private Instant lastSeenAt;
    private Instant revokedAt;
    private Instant createdAt;

    public String getTokenId() { return tokenId; }
    public void setTokenId(String tokenId) { this.tokenId = tokenId; }
    public String getTokenHash() { return tokenHash; }
    public void setTokenHash(String tokenHash) { this.tokenHash = tokenHash; }
    public String getTenantId() { return tenantId; }
    public void setTenantId(String tenantId) { this.tenantId = tenantId; }
    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public String getDeviceId() { return deviceId; }
    public void setDeviceId(String deviceId) { this.deviceId = deviceId; }
    public String getBindingId() { return bindingId; }
    public void setBindingId(String bindingId) { this.bindingId = bindingId; }
    public String getScopeCsv() { return scopeCsv; }
    public void setScopeCsv(String scopeCsv) { this.scopeCsv = scopeCsv; }
    public Instant getExpiresAt() { return expiresAt; }
    public void setExpiresAt(Instant expiresAt) { this.expiresAt = expiresAt; }
    public Instant getLastSeenAt() { return lastSeenAt; }
    public void setLastSeenAt(Instant lastSeenAt) { this.lastSeenAt = lastSeenAt; }
    public Instant getRevokedAt() { return revokedAt; }
    public void setRevokedAt(Instant revokedAt) { this.revokedAt = revokedAt; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
}
