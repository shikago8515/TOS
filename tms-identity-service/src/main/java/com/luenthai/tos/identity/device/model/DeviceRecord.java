package com.luenthai.tos.identity.device.model;

import java.time.Instant;

/** 设备公钥与撤销状态持久化记录。 */
public class DeviceRecord {
    private String deviceId;
    private String publicKeyFingerprint;
    private String publicKeySpki;
    private String keyAlgorithm;
    private String deviceLabel;
    private String platform;
    private String appVersion;
    private String installationId;
    private String deviceStatus;
    private Instant lastSeenAt;
    private Instant revokedAt;
    private String revokedByUserId;
    private Instant createdAt;
    private Instant updatedAt;

    public String getDeviceId() { return deviceId; }
    public void setDeviceId(String deviceId) { this.deviceId = deviceId; }
    public String getPublicKeyFingerprint() { return publicKeyFingerprint; }
    public void setPublicKeyFingerprint(String publicKeyFingerprint) { this.publicKeyFingerprint = publicKeyFingerprint; }
    public String getPublicKeySpki() { return publicKeySpki; }
    public void setPublicKeySpki(String publicKeySpki) { this.publicKeySpki = publicKeySpki; }
    public String getKeyAlgorithm() { return keyAlgorithm; }
    public void setKeyAlgorithm(String keyAlgorithm) { this.keyAlgorithm = keyAlgorithm; }
    public String getDeviceLabel() { return deviceLabel; }
    public void setDeviceLabel(String deviceLabel) { this.deviceLabel = deviceLabel; }
    public String getPlatform() { return platform; }
    public void setPlatform(String platform) { this.platform = platform; }
    public String getAppVersion() { return appVersion; }
    public void setAppVersion(String appVersion) { this.appVersion = appVersion; }
    public String getInstallationId() { return installationId; }
    public void setInstallationId(String installationId) { this.installationId = installationId; }
    public String getDeviceStatus() { return deviceStatus; }
    public void setDeviceStatus(String deviceStatus) { this.deviceStatus = deviceStatus; }
    public Instant getLastSeenAt() { return lastSeenAt; }
    public void setLastSeenAt(Instant lastSeenAt) { this.lastSeenAt = lastSeenAt; }
    public Instant getRevokedAt() { return revokedAt; }
    public void setRevokedAt(Instant revokedAt) { this.revokedAt = revokedAt; }
    public String getRevokedByUserId() { return revokedByUserId; }
    public void setRevokedByUserId(String revokedByUserId) { this.revokedByUserId = revokedByUserId; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
    public Instant getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(Instant updatedAt) { this.updatedAt = updatedAt; }
}
