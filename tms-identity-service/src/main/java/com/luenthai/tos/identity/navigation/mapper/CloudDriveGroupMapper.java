package com.luenthai.tos.identity.navigation.mapper;

import com.luenthai.tos.identity.navigation.model.CloudDriveGroupFileRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupFolderRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupMemberRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupOptionRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupRecord;
import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/** 共享云盘群组、成员和文件清单的 MySQL 访问边界。 */
@Mapper
public interface CloudDriveGroupMapper {

    List<CloudDriveGroupRecord> selectAllOrdered();
    CloudDriveGroupRecord selectById(@Param("groupId") String groupId);
    CloudDriveGroupRecord selectByIdForUpdate(@Param("groupId") String groupId);
    List<CloudDriveGroupMemberRecord> selectMembersByGroupId(@Param("groupId") String groupId);
    CloudDriveGroupMemberRecord selectMembership(
            @Param("groupId") String groupId,
            @Param("userId") String userId
    );
    List<CloudDriveGroupOptionRecord> selectEnabledGroupsByUserId(@Param("userId") String userId);
    List<CloudDriveGroupRecord> selectInvitedGroupsByUserId(@Param("userId") String userId);
    /** 只统计仍有效且处于待处理状态的共享群组邀请。 */
    long countInvitationsByUserId(@Param("userId") String userId);
    List<String> selectRecipientExternalSubjects(
            @Param("groupId") String groupId,
            @Param("providerCode") String providerCode
    );
    List<CloudDriveGroupFileRecord> selectEnabledFilesByUserId(
            @Param("userId") String userId,
            @Param("cursorCreatedAt") Instant cursorCreatedAt,
            @Param("cursorExternalFileId") String cursorExternalFileId,
            @Param("cursorGroupId") String cursorGroupId,
            @Param("limit") int limit
    );
    List<CloudDriveGroupFileRecord> selectFilesByGroupAndExternalFileIdsForUpdate(
            @Param("groupId") String groupId,
            @Param("externalFileIds") List<String> externalFileIds
    );
    List<CloudDriveGroupFolderRecord> selectEnabledFoldersByUserId(@Param("userId") String userId);
    int countEnabledMembership(@Param("groupId") String groupId, @Param("userId") String userId);
    int insertGroup(CloudDriveGroupRecord record);
    int updateGroupIfVersionMatches(CloudDriveGroupRecord record);
    int deleteMembers(@Param("groupId") String groupId);
    int insertMember(
            @Param("groupId") String groupId,
            @Param("userId") String userId,
            @Param("memberRole") String memberRole
    );
    int upsertInvitation(
            @Param("groupId") String groupId,
            @Param("userId") String userId,
            @Param("invitedByUserId") String invitedByUserId
    );
    int updateInvitationStatus(
            @Param("groupId") String groupId,
            @Param("userId") String userId,
            @Param("expectedStatus") String expectedStatus,
            @Param("newStatus") String newStatus
    );
    int deleteMember(@Param("groupId") String groupId, @Param("userId") String userId);
    int upsertFolder(CloudDriveGroupFolderRecord record);
    int upsertFile(CloudDriveGroupFileRecord record);
    /** 原子领取新登记文件的工厂通知；返回 1 表示当前事务负责写入通知 Inbox/Outbox。 */
    int claimFactoryNotification(
            @Param("groupId") String groupId,
            @Param("externalFileId") String externalFileId
    );
    int updateFileRelativePathIfCurrent(
            @Param("groupId") String groupId,
            @Param("externalFileId") String externalFileId,
            @Param("sourceRelativePath") String sourceRelativePath,
            @Param("destinationRelativePath") String destinationRelativePath
    );
}
