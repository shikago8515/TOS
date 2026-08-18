package com.luenthai.tos.identity.navigation.model;

/** 当前用户可选择的启用共享群组。 */
public class CloudDriveGroupOptionRecord {

    private String groupId;
    private String groupName;
    private String description;
    private String memberRole;

    public String getGroupId() { return groupId; }
    public void setGroupId(String groupId) { this.groupId = groupId; }
    public String getGroupName() { return groupName; }
    public void setGroupName(String groupName) { this.groupName = groupName; }
    public String getDescription() { return description; }
    public void setDescription(String description) { this.description = description; }
    public String getMemberRole() { return memberRole; }
    public void setMemberRole(String memberRole) { this.memberRole = memberRole; }
}
