package com.luenthai.tos.identity.navigation.model;

import java.time.Instant;

/** 已登记到共享群组的 Cloudreve 文件记录。 */
public class CloudDriveGroupFileRecord {

    private String groupId;
    private String groupName;
    private String externalFileId;
    private String shareUri;
    private String fileName;
    private String relativePath;
    private long sizeBytes;
    private String uploaderUserId;
    private String uploaderExternalSubject;
    private Instant createdAt;

    public String getGroupId() { return groupId; }
    public void setGroupId(String groupId) { this.groupId = groupId; }
    public String getGroupName() { return groupName; }
    public void setGroupName(String groupName) { this.groupName = groupName; }
    public String getExternalFileId() { return externalFileId; }
    public void setExternalFileId(String externalFileId) { this.externalFileId = externalFileId; }
    public String getShareUri() { return shareUri; }
    public void setShareUri(String shareUri) { this.shareUri = shareUri; }
    public String getFileName() { return fileName; }
    public void setFileName(String fileName) { this.fileName = fileName; }
    public String getRelativePath() { return relativePath; }
    public void setRelativePath(String relativePath) { this.relativePath = relativePath; }
    public long getSizeBytes() { return sizeBytes; }
    public void setSizeBytes(long sizeBytes) { this.sizeBytes = sizeBytes; }
    public String getUploaderUserId() { return uploaderUserId; }
    public void setUploaderUserId(String uploaderUserId) { this.uploaderUserId = uploaderUserId; }
    public String getUploaderExternalSubject() { return uploaderExternalSubject; }
    public void setUploaderExternalSubject(String uploaderExternalSubject) { this.uploaderExternalSubject = uploaderExternalSubject; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
}
