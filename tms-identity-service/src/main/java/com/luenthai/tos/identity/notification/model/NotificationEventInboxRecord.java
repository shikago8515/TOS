package com.luenthai.tos.identity.notification.model;

import java.time.Instant;

/** 外部通知事件的幂等收件箱记录。 */
public class NotificationEventInboxRecord {

    private String eventId;
    private String eventType;
    private int schemaVersion;
    private String providerCode;
    private String externalActorId;
    private String externalFileId;
    private String payloadHash;
    private String sourceTenantId;
    private int matchedRecipientCount;
    private Instant occurredAt;
    private Instant receivedAt;
    private Instant processedAt;

    public String getEventId() { return eventId; }
    public void setEventId(String eventId) { this.eventId = eventId; }
    public String getEventType() { return eventType; }
    public void setEventType(String eventType) { this.eventType = eventType; }
    public int getSchemaVersion() { return schemaVersion; }
    public void setSchemaVersion(int schemaVersion) { this.schemaVersion = schemaVersion; }
    public String getProviderCode() { return providerCode; }
    public void setProviderCode(String providerCode) { this.providerCode = providerCode; }
    public String getExternalActorId() { return externalActorId; }
    public void setExternalActorId(String externalActorId) { this.externalActorId = externalActorId; }
    public String getExternalFileId() { return externalFileId; }
    public void setExternalFileId(String externalFileId) { this.externalFileId = externalFileId; }
    public String getPayloadHash() { return payloadHash; }
    public void setPayloadHash(String payloadHash) { this.payloadHash = payloadHash; }
    public String getSourceTenantId() { return sourceTenantId; }
    public void setSourceTenantId(String sourceTenantId) { this.sourceTenantId = sourceTenantId; }
    public int getMatchedRecipientCount() { return matchedRecipientCount; }
    public void setMatchedRecipientCount(int matchedRecipientCount) { this.matchedRecipientCount = matchedRecipientCount; }
    public Instant getOccurredAt() { return occurredAt; }
    public void setOccurredAt(Instant occurredAt) { this.occurredAt = occurredAt; }
    public Instant getReceivedAt() { return receivedAt; }
    public void setReceivedAt(Instant receivedAt) { this.receivedAt = receivedAt; }
    public Instant getProcessedAt() { return processedAt; }
    public void setProcessedAt(Instant processedAt) { this.processedAt = processedAt; }
}
