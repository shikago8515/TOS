package com.luenthai.tos.identity.integration.model;

import java.time.Instant;

/** 外部系统稳定主体与 TOS 用户之间的持久化映射。 */
public class ExternalIdentityLinkRecord {

    private String providerCode;
    private String externalSubject;
    private String userId;
    private Instant createdAt;
    private Instant updatedAt;

    public String getProviderCode() { return providerCode; }
    public void setProviderCode(String providerCode) { this.providerCode = providerCode; }
    public String getExternalSubject() { return externalSubject; }
    public void setExternalSubject(String externalSubject) { this.externalSubject = externalSubject; }
    public String getUserId() { return userId; }
    public void setUserId(String userId) { this.userId = userId; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
    public Instant getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(Instant updatedAt) { this.updatedAt = updatedAt; }
}
