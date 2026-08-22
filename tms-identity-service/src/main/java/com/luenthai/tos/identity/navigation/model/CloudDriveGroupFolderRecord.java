package com.luenthai.tos.identity.navigation.model;

import java.time.Instant;

/** 共享群组逻辑文件夹持久化记录。 */
public class CloudDriveGroupFolderRecord {
    private String groupId;
    private String groupName;
    private String relativePath;
    private String createdByUserId;
    private Instant createdAt;

    public String getGroupId() { return groupId; }
    public void setGroupId(String groupId) { this.groupId = groupId; }
    public String getGroupName() { return groupName; }
    public void setGroupName(String groupName) { this.groupName = groupName; }
    public String getRelativePath() { return relativePath; }
    public void setRelativePath(String relativePath) { this.relativePath = relativePath; }
    public String getCreatedByUserId() { return createdByUserId; }
    public void setCreatedByUserId(String createdByUserId) { this.createdByUserId = createdByUserId; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
}
