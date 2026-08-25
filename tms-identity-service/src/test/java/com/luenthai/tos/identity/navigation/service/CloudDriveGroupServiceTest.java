package com.luenthai.tos.identity.navigation.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.dto.PageResponse;
import com.luenthai.tos.identity.integration.service.ExternalIdentityLinkService;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFilePageResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRelocateItem;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRelocateRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRelocateResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupInvitationRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupRecipientsResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupUserOptionResponse;
import com.luenthai.tos.identity.navigation.mapper.CloudDriveGroupMapper;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupFileRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupMemberRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupRecord;
import com.luenthai.tos.identity.notification.dto.NotificationPublishRequest;
import com.luenthai.tos.identity.notification.model.FactoryFileUploadedEvent;
import com.luenthai.tos.identity.notification.service.FactoryFileNotificationCommandService;
import com.luenthai.tos.identity.notification.service.PersonalNotificationCommandService;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** 共享群组文件同步的游标与边界测试。 */
class CloudDriveGroupServiceTest {

    private static final String GROUP_ID = "77777777-7777-4777-8777-777777777777";
    private static final String USER_ID = "66666666-6666-4666-8666-666666666666";

    private CloudDriveGroupMapper groupMapper;
    private ExternalIdentityLinkService identityLinkService;
    private UserQueryService userQueryService;
    private PersonalNotificationCommandService notificationCommandService;
    private FactoryFileNotificationCommandService factoryFileNotificationCommandService;
    private CloudDriveGroupService service;

    @BeforeEach
    void setUp() {
        groupMapper = mock(CloudDriveGroupMapper.class);
        identityLinkService = mock(ExternalIdentityLinkService.class);
        userQueryService = mock(UserQueryService.class);
        notificationCommandService = mock(PersonalNotificationCommandService.class);
        factoryFileNotificationCommandService = mock(FactoryFileNotificationCommandService.class);
        service = new CloudDriveGroupService(
                groupMapper, identityLinkService, userQueryService, notificationCommandService,
                factoryFileNotificationCommandService
        );
        when(identityLinkService.resolve("CLOUDREVE", "cloud-user")).thenReturn(activeUser());
    }

    @Test
    void firstFileRegistrationDispatchesOneStableFactoryNotification() {
        CloudDriveGroupRecord group = enabledGroup();
        AuditContext auditContext = new AuditContext("127.0.0.1", "Cloudreve", "trace-42");
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(groupMapper.countEnabledMembership(GROUP_ID, "user-1")).thenReturn(1);
        when(groupMapper.claimFactoryNotification(GROUP_ID, "cloud-file-99")).thenReturn(1);
        when(groupMapper.selectRecipientExternalSubjects(GROUP_ID, "CLOUDREVE"))
                .thenReturn(List.of("cloud-user"));

        CloudDriveGroupRecipientsResponse response = service.registerFile(
                GROUP_ID,
                new CloudDriveGroupFileRequest(
                        "cloud-user", "cloud-file-99", "cloudreve://share-id@share",
                        "packing-list.xlsx", "shipping", 4096L
                ),
                auditContext
        );

        assertEquals(List.of("cloud-user"), response.externalSubjects());
        ArgumentCaptor<FactoryFileUploadedEvent> event =
                ArgumentCaptor.forClass(FactoryFileUploadedEvent.class);
        verify(factoryFileNotificationCommandService).dispatch(event.capture(), eq(activeUser()), eq(auditContext));
        assertEquals(
                FactoryFileUploadedEvent.registeredFile(
                        "cloud-user", "cloud-file-99", GROUP_ID, group.getGroupName(),
                        "packing-list.xlsx", 4096L, event.getValue().occurredAt(), "trace-42"
                ).eventId(),
                event.getValue().eventId()
        );
        assertEquals("Factory Documents", event.getValue().groupName());
        assertEquals("packing-list.xlsx", event.getValue().fileName());
    }

    @Test
    void repeatedFileRegistrationDoesNotDispatchFactoryNotificationAgain() {
        CloudDriveGroupRecord group = enabledGroup();
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(groupMapper.countEnabledMembership(GROUP_ID, "user-1")).thenReturn(1);
        when(groupMapper.claimFactoryNotification(GROUP_ID, "cloud-file-99")).thenReturn(0);
        when(groupMapper.selectRecipientExternalSubjects(GROUP_ID, "CLOUDREVE"))
                .thenReturn(List.of("cloud-user"));

        service.registerFile(
                GROUP_ID,
                new CloudDriveGroupFileRequest(
                        "cloud-user", "cloud-file-99", "cloudreve://share-id@share",
                        "packing-list.xlsx", "shipping", 4096L
                ),
                new AuditContext("127.0.0.1", "Cloudreve", "trace-42")
        );

        verify(factoryFileNotificationCommandService, never()).dispatch(any(), any(), any());
    }

    @Test
    void filePageUsesStableCursorAndReturnsNextCursor() {
        Instant firstCreatedAt = Instant.parse("2026-08-12T09:31:00Z");
        Instant lastCreatedAt = Instant.parse("2026-08-12T09:30:00Z");
        CloudDriveGroupFileRecord first = file("file-1", firstCreatedAt);
        CloudDriveGroupFileRecord last = file("file-2", lastCreatedAt);
        when(groupMapper.selectEnabledFilesByUserId("user-1", null, null, null, 2))
                .thenReturn(List.of(first, last));

        CloudDriveGroupFilePageResponse response = service.filesForExternalSubject(
                "cloud-user", null, null, null, 2
        );

        assertEquals(2, response.files().size());
        assertEquals(lastCreatedAt, response.nextCreatedAt());
        assertEquals("file-2", response.nextExternalFileId());
        assertEquals("group-1", response.nextGroupId());
        verify(groupMapper).selectEnabledFilesByUserId("user-1", null, null, null, 2);
    }

    @Test
    void filePageRejectsIncompleteCursor() {
        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.filesForExternalSubject(
                        "cloud-user", Instant.parse("2026-08-12T09:30:00Z"), " ", "group-1", 100
                )
        );

        assertEquals(ErrorCode.VALIDATION_FAILED, exception.getErrorCode());
    }

    @Test
    void relocateFilesUpdatesCentralPathAndReturnsEveryActiveRecipient() {
        CloudDriveGroupRecord group = enabledGroup();
        CloudDriveGroupFileRecord first = file("file-1", Instant.parse("2026-08-12T09:31:00Z"));
        CloudDriveGroupFileRecord second = file("file-2", Instant.parse("2026-08-12T09:30:00Z"));
        first.setGroupId(GROUP_ID);
        second.setGroupId(GROUP_ID);
        first.setGroupName(group.getGroupName());
        second.setGroupName(group.getGroupName());
        first.setRelativePath("");
        second.setRelativePath("");
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(groupMapper.countEnabledMembership(GROUP_ID, "user-1")).thenReturn(1);
        when(groupMapper.selectFilesByGroupAndExternalFileIdsForUpdate(
                GROUP_ID, List.of("file-1", "file-2")
        )).thenReturn(List.of(first, second));
        when(groupMapper.updateFileRelativePathIfCurrent(GROUP_ID, "file-1", "", "222")).thenReturn(1);
        when(groupMapper.updateFileRelativePathIfCurrent(GROUP_ID, "file-2", "", "222")).thenReturn(1);
        when(groupMapper.selectRecipientExternalSubjects(GROUP_ID, "CLOUDREVE"))
                .thenReturn(List.of("cloud-user", "cloud-user-2"));

        CloudDriveGroupFileRelocateResponse response = service.relocateFiles(
                GROUP_ID,
                new CloudDriveGroupFileRelocateRequest(
                        "cloud-user",
                        List.of(
                                new CloudDriveGroupFileRelocateItem("file-1", ""),
                                new CloudDriveGroupFileRelocateItem("file-2", "")
                        ),
                        "222"
                )
        );

        assertEquals(List.of("cloud-user", "cloud-user-2"), response.externalSubjects());
        assertEquals(List.of("222", "222"), response.files().stream()
                .map(file -> file.relativePath()).toList());
        verify(groupMapper).updateFileRelativePathIfCurrent(GROUP_ID, "file-1", "", "222");
        verify(groupMapper).updateFileRelativePathIfCurrent(GROUP_ID, "file-2", "", "222");
    }

    @Test
    void relocateFilesIsIdempotentWhenCentralPathAlreadyMatchesDestination() {
        CloudDriveGroupRecord group = enabledGroup();
        CloudDriveGroupFileRecord record = file("file-1", Instant.parse("2026-08-12T09:31:00Z"));
        record.setGroupId(GROUP_ID);
        record.setGroupName(group.getGroupName());
        record.setRelativePath("222");
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(groupMapper.countEnabledMembership(GROUP_ID, "user-1")).thenReturn(1);
        when(groupMapper.selectFilesByGroupAndExternalFileIdsForUpdate(GROUP_ID, List.of("file-1")))
                .thenReturn(List.of(record));
        when(groupMapper.selectRecipientExternalSubjects(GROUP_ID, "CLOUDREVE"))
                .thenReturn(List.of("cloud-user"));

        CloudDriveGroupFileRelocateResponse response = service.relocateFiles(
                GROUP_ID,
                new CloudDriveGroupFileRelocateRequest(
                        "cloud-user",
                        List.of(new CloudDriveGroupFileRelocateItem("file-1", "")),
                        "222"
                )
        );

        assertEquals("222", response.files().getFirst().relativePath());
    }

    @Test
    void relocateFilesRejectsStaleSourcePath() {
        CloudDriveGroupRecord group = enabledGroup();
        CloudDriveGroupFileRecord record = file("file-1", Instant.parse("2026-08-12T09:31:00Z"));
        record.setGroupId(GROUP_ID);
        record.setRelativePath("already-moved");
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(groupMapper.countEnabledMembership(GROUP_ID, "user-1")).thenReturn(1);
        when(groupMapper.selectFilesByGroupAndExternalFileIdsForUpdate(GROUP_ID, List.of("file-1")))
                .thenReturn(List.of(record));

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.relocateFiles(
                        GROUP_ID,
                        new CloudDriveGroupFileRelocateRequest(
                                "cloud-user",
                                List.of(new CloudDriveGroupFileRelocateItem("file-1", "")),
                                "222"
                        )
                )
        );

        assertEquals(ErrorCode.RESOURCE_CONFLICT, exception.getErrorCode());
    }

    @Test
    void resolvesGroupNameOnlyForEnabledMember() {
        CloudDriveGroupRecord group = new CloudDriveGroupRecord();
        group.setGroupId(GROUP_ID);
        group.setGroupName("出货资料组");
        group.setEnabled(true);
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(groupMapper.countEnabledMembership(GROUP_ID, USER_ID)).thenReturn(1);

        assertEquals("出货资料组", service.requireEnabledGroupNameForUser(GROUP_ID, USER_ID));
        verify(groupMapper).countEnabledMembership(GROUP_ID, USER_ID);
    }

    @Test
    void groupDetailCarriesCloudDriveAndAvatarIdentityForEveryMember() {
        Instant avatarUpdatedAt = Instant.parse("2026-08-14T02:30:00Z");
        CloudDriveGroupRecord group = new CloudDriveGroupRecord();
        group.setGroupId(GROUP_ID);
        group.setGroupName("Factory Documents");
        group.setOwnerUserId(USER_ID);
        group.setEnabled(true);
        CloudDriveGroupMemberRecord member = new CloudDriveGroupMemberRecord();
        member.setGroupId(GROUP_ID);
        member.setUserId(USER_ID);
        member.setUsername("factory.user");
        member.setEmail("factory.user@example.test");
        member.setDisplayName("Factory User");
        member.setMemberRole("OWNER");
        member.setEnabled(true);
        member.setExternalSubject("cloud-user-1");
        member.setAvatarUpdatedAt(avatarUpdatedAt);
        when(groupMapper.selectAllOrdered()).thenReturn(List.of(group));
        when(groupMapper.selectMembersByGroupId(GROUP_ID)).thenReturn(List.of(member));

        CloudDriveGroupResponse response = service.listGroups().getFirst();

        assertEquals("cloud-user-1", response.members().getFirst().cloudDriveUserId());
        assertEquals(avatarUpdatedAt, response.members().getFirst().avatarUpdatedAt());
        assertEquals(true, response.members().getFirst().cloudDriveReady());
    }

    @Test
    void inviteeSearchHidesOwnerAndOccupiedMembersButAllowsDeclinedUserAgain() {
        CloudDriveGroupRecord group = new CloudDriveGroupRecord();
        group.setGroupId(GROUP_ID);
        group.setGroupName("Factory Documents");
        group.setOwnerUserId("user-1");
        group.setEnabled(true);

        CloudDriveGroupMemberRecord owner = member("user-1", "OWNER", "ACTIVE");
        CloudDriveGroupMemberRecord activeMember = member("user-2", "MEMBER", "ACTIVE");
        CloudDriveGroupMemberRecord declinedMember = member("user-3", "MEMBER", "DECLINED");
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(groupMapper.selectMembership(GROUP_ID, "user-1")).thenReturn(owner);
        when(groupMapper.selectMembersByGroupId(GROUP_ID))
                .thenReturn(List.of(owner, activeMember, declinedMember));
        when(userQueryService.listUsers(1, 100, "factory", null, true, "ACTIVE", null))
                .thenReturn(new PageResponse<>(List.of(
                        activeUser("user-1", "owner@example.test"),
                        activeUser("user-2", "member@example.test"),
                        activeUser("user-3", "declined@example.test")
                ), 1, 100, 3));

        List<CloudDriveGroupUserOptionResponse> response = service.searchInvitees(
                GROUP_ID, "factory", "cloud-user"
        );

        assertEquals(List.of("user-3"), response.stream().map(CloudDriveGroupUserOptionResponse::userId).toList());
    }

    @Test
    void invitationPublishesOnePersonalNotificationForTheInvitee() {
        CloudDriveGroupRecord group = enabledGroup();
        group.setOwnerUserId("user-1");
        CloudDriveGroupMemberRecord owner = member("user-1", "OWNER", "ACTIVE");
        UserResponse invitee = activeUser(USER_ID, "invitee@example.test");
        when(groupMapper.selectByIdForUpdate(GROUP_ID)).thenReturn(group);
        when(groupMapper.selectMembership(GROUP_ID, "user-1")).thenReturn(owner);
        when(groupMapper.selectMembership(GROUP_ID, USER_ID)).thenReturn(null);
        when(groupMapper.selectMembersByGroupId(GROUP_ID)).thenReturn(List.of(owner));
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(userQueryService.requireUser(USER_ID)).thenReturn(invitee);

        service.invite(GROUP_ID, new CloudDriveGroupInvitationRequest(USER_ID), "cloud-user");

        ArgumentCaptor<NotificationPublishRequest> notification =
                ArgumentCaptor.forClass(NotificationPublishRequest.class);
        verify(notificationCommandService).publishTrusted(notification.capture());
        assertEquals(USER_ID, notification.getValue().recipientUserId());
        assertEquals("CLOUD_DRIVE", notification.getValue().sourceType());
        assertEquals("FILE", notification.getValue().category());
        assertEquals("共享文件夹邀请", notification.getValue().title());
        assertEquals("/cloud-drive", notification.getValue().actionPath());
        assertEquals(
                "cloud-drive-group-invitation:" + GROUP_ID + ":initial",
                notification.getValue().eventKey()
        );
    }

    @Test
    void repeatedPendingInvitationDoesNotPublishAnotherNotification() {
        CloudDriveGroupRecord group = enabledGroup();
        group.setOwnerUserId("user-1");
        CloudDriveGroupMemberRecord owner = member("user-1", "OWNER", "ACTIVE");
        CloudDriveGroupMemberRecord invited = member(USER_ID, "MEMBER", "INVITED");
        when(groupMapper.selectByIdForUpdate(GROUP_ID)).thenReturn(group);
        when(groupMapper.selectMembership(GROUP_ID, "user-1")).thenReturn(owner);
        when(groupMapper.selectMembership(GROUP_ID, USER_ID)).thenReturn(invited);
        when(groupMapper.selectMembersByGroupId(GROUP_ID)).thenReturn(List.of(owner, invited));
        when(groupMapper.selectById(GROUP_ID)).thenReturn(group);
        when(userQueryService.requireUser(USER_ID)).thenReturn(activeUser(USER_ID, "invitee@example.test"));

        service.invite(GROUP_ID, new CloudDriveGroupInvitationRequest(USER_ID), "cloud-user");

        verify(notificationCommandService, never()).publishTrusted(any(NotificationPublishRequest.class));
    }

    @Test
    void listingPendingInvitationsBackfillsTheLegacyNotificationIdempotently() {
        CloudDriveGroupRecord group = enabledGroup();
        group.setOwnerUserId(USER_ID);
        CloudDriveGroupMemberRecord invited = member("user-1", "MEMBER", "INVITED");
        invited.setInvitedByUserId(USER_ID);
        when(groupMapper.selectInvitedGroupsByUserId("user-1")).thenReturn(List.of(group));
        when(groupMapper.selectMembership(GROUP_ID, "user-1")).thenReturn(invited);
        when(userQueryService.requireUser(USER_ID)).thenReturn(activeUser(USER_ID, "owner@example.test"));

        List<CloudDriveGroupResponse> response = service.invitationsForExternalSubject("cloud-user");

        assertEquals(1, response.size());
        ArgumentCaptor<NotificationPublishRequest> notification =
                ArgumentCaptor.forClass(NotificationPublishRequest.class);
        verify(notificationCommandService).publishTrusted(notification.capture());
        assertEquals("user-1", notification.getValue().recipientUserId());
        assertEquals(
                "cloud-drive-group-invitation:" + GROUP_ID + ":initial",
                notification.getValue().eventKey()
        );
    }

    @Test
    void invitationCountUsesTheLinkedAccountOnly() {
        when(groupMapper.countInvitationsByUserId("user-1")).thenReturn(3L);

        assertEquals(3L, service.invitationCountForExternalSubject("cloud-user").count());
        verify(groupMapper).countInvitationsByUserId("user-1");
    }

    private CloudDriveGroupFileRecord file(String externalFileId, Instant createdAt) {
        CloudDriveGroupFileRecord file = new CloudDriveGroupFileRecord();
        file.setGroupId("group-1");
        file.setGroupName("采购组");
        file.setExternalFileId(externalFileId);
        file.setShareUri("cloudreve://share-id@share");
        file.setFileName(externalFileId + ".xlsx");
        file.setSizeBytes(10);
        file.setUploaderExternalSubject("owner-1");
        file.setCreatedAt(createdAt);
        return file;
    }

    private UserResponse activeUser() {
        return activeUser("user-1", "factory.user@example.test");
    }

    private CloudDriveGroupRecord enabledGroup() {
        CloudDriveGroupRecord group = new CloudDriveGroupRecord();
        group.setGroupId(GROUP_ID);
        group.setGroupName("Factory Documents");
        group.setOwnerUserId(USER_ID);
        group.setEnabled(true);
        return group;
    }

    private UserResponse activeUser(String userId, String email) {
        return new UserResponse(
                userId, "factory.user", email, "Factory User",
                "factory-1", "Factory One", "FACTORY", List.of(), List.of(), List.of(),
                false, "ACTIVE", true, null, null, null, 0
        );
    }

    private CloudDriveGroupMemberRecord member(String userId, String role, String status) {
        CloudDriveGroupMemberRecord member = new CloudDriveGroupMemberRecord();
        member.setGroupId(GROUP_ID);
        member.setUserId(userId);
        member.setMemberRole(role);
        member.setMembershipStatus(status);
        member.setEnabled(true);
        return member;
    }
}
