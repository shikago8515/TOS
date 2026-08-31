package com.luenthai.tos.identity.device.model;

import java.time.Instant;

/** Web 设备码配对记录；设备码与用户码只保存摘要。 */
public class DevicePairingRecord {
    private String pairingId;
    private String startProofHash;
    private String deviceCodeHash;
    private String userCodeHash;
    private String publicKeySpki;
    private String publicKeyFingerprint;
    private String deviceLabel;
    private String platform;
    private String appVersion;
    private String installationId;
    private String pairingStatus;
    private String tenantId;
    private String userId;
    private Instant approvedAt;
    private Instant rejectedAt;
    private Instant consumedAt;
    private Instant lastPolledAt;
    private Instant expiresAt;
    private Instant createdAt;

    public String getPairingId() { return pairingId; }
    public void setPairingId(String pairingId) { this.pairingId = pairingId; }
    public String getStartProofHash() { return startProofHash; }
    public void setStartProofHash(String startProofHash) { this.startProofHash = startProofHash; }
    public String getDeviceCodeHash() { return deviceCodeHash; }
    public void setDeviceCodeHash(String deviceCodeHash) { this.deviceCodeHash = deviceCodeHash; }
    public String getUserCodeHash() { return userCodeHash; }
    public void setUserCodeHash(String userCodeHash) { this.userCodeHash = userCodeHash; }
    public String getPublicKeySpki() { return publicKeySpki; }
    public void setPublicKeySpki(String publicKeySpki) { this.publicKeySpki = publicKeySpki; }
    public String getPublicKeyFingerprint() { return publicKeyFingerprint; }
    public void setPublicKeyFingerprint(String publicKeyFingerprint) { this.publicKeyFingerprint = publicKeyFingerprint; }
    public String getDeviceLabel() { return deviceLabel; }
    public void setDeviceLabel(String deviceLabel) { this.deviceLabel = deviceLabel; }
    public String getPlatform() { return platform; }
    public void setPlatform(String platform) { this.platform = platform; }
    public String getAppVersion() { return appVersion; }
    public void setAppVersion(String appVersion) { this.appVersion = appVersion; }
    public String getInstallationId() { return installationId; }
    public void setInstallationId(String installationId) { this.installationId = installationId; }
    public String getPairingStatus() { return pairingStatus; }
    public void setPairingStatus(String pairingStatus) { this.pairingStatus = pairingStatus; }
    public String getTenantId() { return tenantId; }
    public void setTenantId(String tenantId) { this.tenantId = tenantId; }
    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public Instant getApprovedAt() { return approvedAt; }
    public void setApprovedAt(Instant approvedAt) { this.approvedAt = approvedAt; }
    public Instant getRejectedAt() { return rejectedAt; }
    public void setRejectedAt(Instant rejectedAt) { this.rejectedAt = rejectedAt; }
    public Instant getConsumedAt() { return consumedAt; }
    public void setConsumedAt(Instant consumedAt) { this.consumedAt = consumedAt; }
    public Instant getLastPolledAt() { return lastPolledAt; }
    public void setLastPolledAt(Instant lastPolledAt) { this.lastPolledAt = lastPolledAt; }
    public Instant getExpiresAt() { return expiresAt; }
    public void setExpiresAt(Instant expiresAt) { this.expiresAt = expiresAt; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
}
