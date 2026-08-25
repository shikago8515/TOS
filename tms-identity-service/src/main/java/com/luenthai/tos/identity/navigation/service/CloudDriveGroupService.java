package com.luenthai.tos.identity.navigation.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.integration.service.ExternalIdentityLinkService;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupCreateRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFilePageResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRelocateItem;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRelocateRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRelocateResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFolderRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFolderResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupInvitationRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupInvitationCountResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupMemberResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupOptionResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupRecipientsResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupUpdateRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupUserCreateRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupUserOptionResponse;
import com.luenthai.tos.identity.navigation.mapper.CloudDriveGroupMapper;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupFileRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupFolderRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupMemberRecord;
import com.luenthai.tos.identity.navigation.model.CloudDriveGroupRecord;
import com.luenthai.tos.identity.notification.dto.NotificationPublishRequest;
import com.luenthai.tos.identity.notification.model.FactoryFileUploadedEvent;
import com.luenthai.tos.identity.notification.service.FactoryFileNotificationCommandService;
import com.luenthai.tos.identity.notification.service.PersonalNotificationCommandService;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.net.URI;
import java.net.URISyntaxException;
import java.text.Normalizer;
import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 管理共享群组成员，并为受信 Cloudreve 边缘提供群组与文件投递清单。
 */
@Service
public class CloudDriveGroupService {

    private static final String PROVIDER_CODE = "CLOUDREVE";
    private static final int MAX_MEMBERS = 200;
    private static final int MAX_FILE_PAGE_SIZE = 200;
    private final CloudDriveGroupMapper groupMapper;
    private final ExternalIdentityLinkService identityLinkService;
    private final UserQueryService userQueryService;
    private final PersonalNotificationCommandService notificationCommandService;
    private final FactoryFileNotificationCommandService factoryFileNotificationCommandService;

    public CloudDriveGroupService(
            CloudDriveGroupMapper groupMapper,
            ExternalIdentityLinkService identityLinkService,
            UserQueryService userQueryService,
            PersonalNotificationCommandService notificationCommandService,
            FactoryFileNotificationCommandService factoryFileNotificationCommandService
    ) {
        this.groupMapper = groupMapper;
        this.identityLinkService = identityLinkService;
        this.userQueryService = userQueryService;
        this.notificationCommandService = notificationCommandService;
        this.factoryFileNotificationCommandService = factoryFileNotificationCommandService;
    }

    /** 返回管理员可见的全部共享群组及其现有账号成员。 */
    @Transactional(readOnly = true, timeout = 8)
    public List<CloudDriveGroupResponse> listGroups() {
        return groupMapper.selectAllOrdered().stream().map(this::toGroupResponse).toList();
    }

    /** 创建群组；创建人固定为所有者，并自动进入成员集合。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public CloudDriveGroupResponse create(CloudDriveGroupCreateRequest request, IdentityPrincipal actor) {
        CloudDriveGroupRecord record = new CloudDriveGroupRecord();
        record.setGroupId(UUID.randomUUID().toString());
        record.setGroupName(normalizeName(request.name()));
        record.setDescription(normalizeDescription(request.description()));
        record.setOwnerUserId(actor.userId());
        record.setEnabled(true);

        Set<String> members = validatedMembers(request.memberUserIds(), actor.userId());
        try {
            groupMapper.insertGroup(record);
            replaceMembers(record.getGroupId(), record.getOwnerUserId(), members);
        } catch (DuplicateKeyException exception) {
            throw conflict("共享群组名称已存在");
        }
        return requireResponse(record.getGroupId());
    }

    /** 普通云盘账号创建自己的共享群组，并立即成为唯一群主。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public CloudDriveGroupResponse createForExternalSubject(
            CloudDriveGroupUserCreateRequest request,
            String externalSubject
    ) {
        UserResponse actor = activeLinkedUser(externalSubject);
        CloudDriveGroupRecord record = new CloudDriveGroupRecord();
        record.setGroupId(UUID.randomUUID().toString());
        record.setGroupName(normalizeName(request.name()));
        record.setDescription(normalizeDescription(request.description()));
        record.setOwnerUserId(actor.id());
        record.setEnabled(true);
        try {
            groupMapper.insertGroup(record);
            groupMapper.insertMember(record.getGroupId(), actor.id(), "OWNER");
        } catch (DuplicateKeyException exception) {
            throw conflict("共享群组名称已存在");
        }
        return requireResponse(record.getGroupId());
    }

    /** 返回当前账号尚未处理的共享群组邀请，并幂等补偿功能上线前遗留的通知。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public List<CloudDriveGroupResponse> invitationsForExternalSubject(String externalSubject) {
        UserResponse actor = activeLinkedUser(externalSubject);
        List<CloudDriveGroupRecord> invitations = groupMapper.selectInvitedGroupsByUserId(actor.id());
        backfillPendingInvitationNotifications(actor, invitations);
        return invitations.stream().map(this::toGroupResponse).toList();
    }

    /** 返回当前账号仍可处理的邀请数量，供云盘导航低成本刷新徽标。 */
    @Transactional(readOnly = true, timeout = 5)
    public CloudDriveGroupInvitationCountResponse invitationCountForExternalSubject(String externalSubject) {
        UserResponse actor = activeLinkedUser(externalSubject);
        return new CloudDriveGroupInvitationCountResponse(groupMapper.countInvitationsByUserId(actor.id()));
    }

    /** 群主邀请一个已启用账号；重复邀请保持幂等。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public CloudDriveGroupResponse invite(
            String groupId,
            CloudDriveGroupInvitationRequest request,
            String actorExternalSubject
    ) {
        UserResponse actor = activeLinkedUser(actorExternalSubject);
        // 锁住群组行，使并发重复邀请只能有一个请求创建新的通知周期。
        CloudDriveGroupRecord group = requireOwnerForUpdate(groupId, actor.id());
        UserResponse invitee = userQueryService.requireUser(normalizeUuid(request.userId()));
        if (!invitee.enabled() || !"ACTIVE".equals(invitee.status())) {
            throw validation("只能邀请已启用账号");
        }
        if (invitee.id().equals(group.getOwnerUserId())) {
            throw validation("群主已经在共享群组中");
        }
        long occupiedMemberships = groupMapper.selectMembersByGroupId(group.getGroupId()).stream()
                .filter(member -> !"DECLINED".equals(member.getMembershipStatus()))
                .count();
        if (occupiedMemberships >= MAX_MEMBERS) {
            throw validation("单个共享群组最多 200 个成员");
        }
        CloudDriveGroupMemberRecord existingMembership = groupMapper.selectMembership(
                group.getGroupId(), invitee.id()
        );
        boolean startsNewInvitation = existingMembership == null
                || "DECLINED".equals(existingMembership.getMembershipStatus());
        groupMapper.upsertInvitation(group.getGroupId(), invitee.id(), actor.id());
        if (startsNewInvitation) {
            publishInvitationNotification(group, actor, invitee, existingMembership);
        }
        return requireResponse(group.getGroupId());
    }

    /** 被邀请人接受或拒绝邀请，状态迁移只允许从 INVITED 开始。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public CloudDriveGroupResponse respondInvitation(
            String groupId,
            boolean accept,
            String actorExternalSubject
    ) {
        UserResponse actor = activeLinkedUser(actorExternalSubject);
        String normalizedGroupId = normalizeUuid(groupId);
        if (groupMapper.updateInvitationStatus(
                normalizedGroupId, actor.id(), "INVITED", accept ? "ACTIVE" : "DECLINED"
        ) != 1) {
            throw conflict("邀请已处理或已失效，请刷新后重试");
        }
        return requireResponse(normalizedGroupId);
    }

    /** 群主移除普通成员；数据库条件确保群主永远不会被删除。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public CloudDriveGroupResponse removeMember(
            String groupId,
            String userId,
            String actorExternalSubject
    ) {
        UserResponse actor = activeLinkedUser(actorExternalSubject);
        CloudDriveGroupRecord group = requireOwner(groupId, actor.id());
        if (groupMapper.deleteMember(group.getGroupId(), normalizeUuid(userId)) != 1) {
            throw notFound();
        }
        return requireResponse(group.getGroupId());
    }

    /** 群主邀请面板的受限账号搜索，不返回任何认证或敏感字段。 */
    @Transactional(readOnly = true, timeout = 8)
    public List<CloudDriveGroupUserOptionResponse> searchInvitees(
            String groupId,
            String keyword,
            String actorExternalSubject
    ) {
        UserResponse actor = activeLinkedUser(actorExternalSubject);
        CloudDriveGroupRecord group = requireOwner(groupId, actor.id());
        Set<String> occupiedUserIds = groupMapper.selectMembersByGroupId(group.getGroupId()).stream()
                .filter(member -> !"DECLINED".equals(member.getMembershipStatus()))
                .map(CloudDriveGroupMemberRecord::getUserId)
                .collect(java.util.stream.Collectors.toSet());
        return userQueryService.listUsers(1, 100, keyword, null, true, "ACTIVE", null).items().stream()
                .filter(user -> !occupiedUserIds.contains(user.id()))
                .limit(20)
                .map(user -> new CloudDriveGroupUserOptionResponse(
                        user.id(), user.username(), user.email(), user.displayName()
                ))
                .toList();
    }

    /** 按乐观锁更新群组资料、状态和完整成员集合。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public CloudDriveGroupResponse update(String groupId, CloudDriveGroupUpdateRequest request) {
        CloudDriveGroupRecord current = requireGroupForUpdate(groupId);
        Set<String> members = validatedMembers(request.memberUserIds(), current.getOwnerUserId());
        current.setGroupName(normalizeName(request.name()));
        current.setDescription(normalizeDescription(request.description()));
        current.setEnabled(request.enabled());
        current.setVersion(request.version());
        try {
            if (groupMapper.updateGroupIfVersionMatches(current) != 1) {
                throw new BusinessException(
                        HttpStatus.CONFLICT,
                        ErrorCode.OPTIMISTIC_LOCK_CONFLICT,
                        "共享群组已被其他管理员修改，请刷新后重试"
                );
            }
            replaceMembers(current.getGroupId(), current.getOwnerUserId(), members);
        } catch (DuplicateKeyException exception) {
            throw conflict("共享群组名称已存在");
        }
        return requireResponse(current.getGroupId());
    }

    /** 按稳定 Cloudreve 用户 ID 返回当前账号可选的启用群组。 */
    @Transactional(readOnly = true, timeout = 5)
    public List<CloudDriveGroupOptionResponse> optionsForExternalSubject(String externalSubject) {
        UserResponse user = activeLinkedUser(externalSubject);
        return groupMapper.selectEnabledGroupsByUserId(user.id()).stream()
                .map(record -> new CloudDriveGroupOptionResponse(
                        record.getGroupId(), record.getGroupName(), record.getDescription(), record.getMemberRole()
                ))
                .toList();
    }

    /** 返回当前 Cloudreve 账号有权查看的群组资料与成员。 */
    @Transactional(readOnly = true, timeout = 5)
    public CloudDriveGroupResponse detailForExternalSubject(String groupId, String externalSubject) {
        UserResponse user = activeLinkedUser(externalSubject);
        CloudDriveGroupRecord group = requireEnabledMembership(groupId, user.id());
        return toGroupResponse(group);
    }

    /** 校验内部用户仍属于启用群组，并返回通知可安全展示的群组名称。 */
    @Transactional(readOnly = true, timeout = 5)
    public String requireEnabledGroupNameForUser(String groupId, String userId) {
        return requireEnabledMembership(groupId, normalizeUuid(userId)).getGroupName();
    }

    /** 校验发起者属于群组后，返回所有已开通 Cloudreve 的启用成员。 */
    @Transactional(readOnly = true, timeout = 5)
    public CloudDriveGroupRecipientsResponse recipients(String groupId, String actorExternalSubject) {
        UserResponse actor = activeLinkedUser(actorExternalSubject);
        CloudDriveGroupRecord group = requireEnabledMembership(groupId, actor.id());
        return new CloudDriveGroupRecipientsResponse(
                group.getGroupId(),
                group.getGroupName(),
                List.copyOf(groupMapper.selectRecipientExternalSubjects(groupId, PROVIDER_CODE))
        );
    }

    /** 幂等登记群组文件，并在首次登记事务内可靠写入工厂通知 Inbox/邮件 Outbox。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public CloudDriveGroupRecipientsResponse registerFile(
            String groupId,
            CloudDriveGroupFileRequest request,
            AuditContext auditContext
    ) {
        UserResponse actor = activeLinkedUser(request.actorExternalSubject());
        CloudDriveGroupRecord group = requireEnabledMembership(groupId, actor.id());
        CloudDriveGroupFileRecord file = new CloudDriveGroupFileRecord();
        file.setGroupId(groupId);
        file.setExternalFileId(normalizeExternalId(request.externalFileId()));
        file.setShareUri(validateShareUri(request.shareUri()));
        file.setFileName(normalizeFileName(request.fileName()));
        file.setRelativePath(normalizeRelativePath(request.relativePath(), true));
        file.setSizeBytes(request.sizeBytes());
        file.setUploaderUserId(actor.id());
        file.setUploaderExternalSubject(normalizeExternalId(request.actorExternalSubject()));
        groupMapper.upsertFile(file);
        // 迁移会把历史文件标记为已处理；只有新文件的 NULL 标记能被一个事务原子领取。
        if (groupMapper.claimFactoryNotification(groupId, file.getExternalFileId()) == 1) {
            FactoryFileUploadedEvent event = FactoryFileUploadedEvent.registeredFile(
                    file.getUploaderExternalSubject(), file.getExternalFileId(), group.getGroupId(),
                    group.getGroupName(), file.getFileName(), file.getSizeBytes(), Instant.now(),
                    auditContext.traceId()
            );
            factoryFileNotificationCommandService.dispatch(event, actor, auditContext);
        }
        return new CloudDriveGroupRecipientsResponse(
                group.getGroupId(),
                group.getGroupName(),
                List.copyOf(groupMapper.selectRecipientExternalSubjects(groupId, PROVIDER_CODE))
        );
    }

    /**
     * 以中心记录为事实来源移动群组文件。数据库锁定并校验原路径，避免两个成员同时移动时互相覆盖；
     * Cloudreve 在事务提交后再按返回的成员列表同步各自的快捷文件。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public CloudDriveGroupFileRelocateResponse relocateFiles(
            String groupId,
            CloudDriveGroupFileRelocateRequest request
    ) {
        UserResponse actor = activeLinkedUser(request.actorExternalSubject());
        CloudDriveGroupRecord group = requireEnabledMembership(groupId, actor.id());
        String destinationRelativePath = normalizeRelativePath(request.destinationRelativePath(), true);

        LinkedHashMap<String, String> requestedSources = new LinkedHashMap<>();
        for (CloudDriveGroupFileRelocateItem item : request.files()) {
            String externalFileId = normalizeExternalId(item.externalFileId());
            String sourceRelativePath = normalizeRelativePath(item.sourceRelativePath(), true);
            if (requestedSources.putIfAbsent(externalFileId, sourceRelativePath) != null) {
                throw validation("共享群组文件列表不能包含重复文件");
            }
        }

        List<CloudDriveGroupFileRecord> records = groupMapper.selectFilesByGroupAndExternalFileIdsForUpdate(
                group.getGroupId(), List.copyOf(requestedSources.keySet())
        );
        if (records.size() != requestedSources.size()) {
            throw notFound();
        }
        Map<String, CloudDriveGroupFileRecord> recordsById = records.stream().collect(
                java.util.stream.Collectors.toMap(
                        CloudDriveGroupFileRecord::getExternalFileId,
                        record -> record,
                        (left, right) -> left,
                        LinkedHashMap::new
                )
        );

        for (Map.Entry<String, String> item : requestedSources.entrySet()) {
            CloudDriveGroupFileRecord record = recordsById.get(item.getKey());
            if (record == null) {
                throw notFound();
            }
            String currentRelativePath = normalizeRelativePath(record.getRelativePath(), true);
            if (destinationRelativePath.equals(currentRelativePath)) {
                continue;
            }
            if (!item.getValue().equals(currentRelativePath)) {
                throw conflict("共享群组文件位置已发生变化，请刷新后重试");
            }
            if (groupMapper.updateFileRelativePathIfCurrent(
                    group.getGroupId(), item.getKey(), currentRelativePath, destinationRelativePath
            ) != 1) {
                throw conflict("共享群组文件位置已发生变化，请刷新后重试");
            }
            record.setRelativePath(destinationRelativePath);
        }

        List<CloudDriveGroupFileResponse> movedFiles = requestedSources.keySet().stream()
                .map(recordsById::get)
                .map(this::toFileResponse)
                .toList();
        return new CloudDriveGroupFileRelocateResponse(
                group.getGroupId(),
                group.getGroupName(),
                List.copyOf(groupMapper.selectRecipientExternalSubjects(group.getGroupId(), PROVIDER_CODE)),
                movedFiles
        );
    }

    /** 登记空文件夹或文件所在目录，供其他已加入成员同步逻辑目录树。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public List<String> registerFolder(String groupId, CloudDriveGroupFolderRequest request) {
        UserResponse actor = activeLinkedUser(request.actorExternalSubject());
        CloudDriveGroupRecord group = requireEnabledMembership(groupId, actor.id());
        CloudDriveGroupFolderRecord folder = new CloudDriveGroupFolderRecord();
        folder.setGroupId(group.getGroupId());
        folder.setRelativePath(normalizeRelativePath(request.relativePath(), false));
        folder.setCreatedByUserId(actor.id());
        groupMapper.upsertFolder(folder);
        return List.copyOf(groupMapper.selectRecipientExternalSubjects(group.getGroupId(), PROVIDER_CODE));
    }

    /** 返回当前成员可见的全部逻辑文件夹；数量由每组 200 人和路径约束保持有界。 */
    @Transactional(readOnly = true, timeout = 8)
    public List<CloudDriveGroupFolderResponse> foldersForExternalSubject(String externalSubject) {
        UserResponse actor = activeLinkedUser(externalSubject);
        return groupMapper.selectEnabledFoldersByUserId(actor.id()).stream()
                .map(folder -> new CloudDriveGroupFolderResponse(
                        folder.getGroupId(), folder.getGroupName(), folder.getRelativePath(), folder.getCreatedAt()
                ))
                .toList();
    }

    /** 返回当前成员仍有权访问的历史群组文件，用于首次开通或成员变更后的补同步。 */
    @Transactional(readOnly = true, timeout = 8)
    public CloudDriveGroupFilePageResponse filesForExternalSubject(
            String externalSubject,
            Instant cursorCreatedAt,
            String cursorExternalFileId,
            String cursorGroupId,
            int limit
    ) {
        UserResponse user = activeLinkedUser(externalSubject);
        if (limit < 1 || limit > MAX_FILE_PAGE_SIZE) {
            throw validation("群组文件每页数量必须为 1 到 200");
        }
        String normalizedCursorFileId = null;
        String normalizedCursorGroupId = null;
        if (cursorCreatedAt != null) {
            normalizedCursorFileId = normalizeExternalId(cursorExternalFileId);
            normalizedCursorGroupId = normalizeUuid(cursorGroupId);
        } else if ((cursorExternalFileId != null && !cursorExternalFileId.isBlank())
                || (cursorGroupId != null && !cursorGroupId.isBlank())) {
            throw validation("群组文件同步游标无效");
        }

        List<CloudDriveGroupFileRecord> records = groupMapper.selectEnabledFilesByUserId(
                user.id(), cursorCreatedAt, normalizedCursorFileId, normalizedCursorGroupId, limit
        );
        List<CloudDriveGroupFileResponse> files = records.stream()
                .map(this::toFileResponse)
                .toList();
        CloudDriveGroupFileRecord last = records.size() == limit ? records.get(records.size() - 1) : null;
        return new CloudDriveGroupFilePageResponse(
                files,
                last == null ? null : last.getCreatedAt(),
                last == null ? null : last.getExternalFileId(),
                last == null ? null : last.getGroupId()
        );
    }

    private CloudDriveGroupFileResponse toFileResponse(CloudDriveGroupFileRecord file) {
        return new CloudDriveGroupFileResponse(
                file.getGroupId(), file.getGroupName(), file.getExternalFileId(), file.getShareUri(),
                file.getFileName(), file.getRelativePath(), file.getSizeBytes(),
                file.getUploaderExternalSubject(), file.getCreatedAt()
        );
    }

    private CloudDriveGroupResponse requireResponse(String groupId) {
        CloudDriveGroupRecord group = groupMapper.selectById(groupId);
        if (group == null) {
            throw notFound();
        }
        return toGroupResponse(group);
    }

    private CloudDriveGroupResponse toGroupResponse(CloudDriveGroupRecord group) {
        List<CloudDriveGroupMemberResponse> members = groupMapper.selectMembersByGroupId(group.getGroupId()).stream()
                .map(this::toMemberResponse)
                .toList();
        return new CloudDriveGroupResponse(
                group.getGroupId(), group.getGroupName(), group.getDescription(), group.getOwnerUserId(),
                group.isEnabled(), group.getVersion(), members, group.getCreatedAt(), group.getUpdatedAt()
        );
    }

    private CloudDriveGroupMemberResponse toMemberResponse(CloudDriveGroupMemberRecord member) {
        return new CloudDriveGroupMemberResponse(
                member.getUserId(), member.getUsername(), member.getEmail(), member.getDisplayName(),
                member.getMemberRole(), member.getMembershipStatus(), member.isEnabled(), member.getExternalSubject() != null,
                member.getExternalSubject(), member.getAvatarUpdatedAt()
        );
    }

    private CloudDriveGroupRecord requireGroupForUpdate(String groupId) {
        CloudDriveGroupRecord group = groupMapper.selectByIdForUpdate(normalizeUuid(groupId));
        if (group == null) {
            throw notFound();
        }
        return group;
    }

    private CloudDriveGroupRecord requireEnabledMembership(String groupId, String userId) {
        String normalizedId = normalizeUuid(groupId);
        CloudDriveGroupRecord group = groupMapper.selectById(normalizedId);
        if (group == null || !group.isEnabled()) {
            throw notFound();
        }
        if (groupMapper.countEnabledMembership(normalizedId, userId) != 1) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "当前账号不属于该共享群组");
        }
        return group;
    }

    private CloudDriveGroupRecord requireOwner(String groupId, String userId) {
        String normalizedId = normalizeUuid(groupId);
        CloudDriveGroupRecord group = groupMapper.selectById(normalizedId);
        CloudDriveGroupMemberRecord membership = groupMapper.selectMembership(normalizedId, userId);
        if (group == null || !group.isEnabled() || membership == null
                || !"OWNER".equals(membership.getMemberRole())
                || !"ACTIVE".equals(membership.getMembershipStatus())) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "只有群主可以管理成员");
        }
        return group;
    }

    private CloudDriveGroupRecord requireOwnerForUpdate(String groupId, String userId) {
        String normalizedId = normalizeUuid(groupId);
        CloudDriveGroupRecord group = groupMapper.selectByIdForUpdate(normalizedId);
        CloudDriveGroupMemberRecord membership = groupMapper.selectMembership(normalizedId, userId);
        if (group == null || !group.isEnabled() || membership == null
                || !"OWNER".equals(membership.getMemberRole())
                || !"ACTIVE".equals(membership.getMembershipStatus())) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "只有群主可以管理成员");
        }
        return group;
    }

    private void publishInvitationNotification(
            CloudDriveGroupRecord group,
            UserResponse actor,
            UserResponse invitee,
            CloudDriveGroupMemberRecord previousMembership
    ) {
        String actorName = actor.displayName() == null || actor.displayName().isBlank()
                ? actor.username()
                : actor.displayName().trim();
        String invitationCycle = previousMembership == null
                ? "initial"
                : previousMembership.getRespondedAt() == null
                        ? "reinvite-" + UUID.randomUUID()
                        : previousMembership.getRespondedAt().toString();
        notificationCommandService.publishTrusted(new NotificationPublishRequest(
                invitee.id(),
                "cloud-drive-group-invitation:" + group.getGroupId() + ":" + invitationCycle,
                "CLOUD_DRIVE",
                group.getGroupId(),
                "FILE",
                "INFO",
                "共享文件夹邀请",
                actorName + " 邀请你加入共享文件夹「" + group.getGroupName() + "」。",
                "/cloud-drive",
                Instant.now()
        ));
    }

    /**
     * 历史待处理邀请可能早于站内通知功能存在；读取邀请时用首轮稳定事件键补偿，
     * 唯一索引保证重复刷新不会产生重复通知。
     */
    private void backfillPendingInvitationNotifications(
            UserResponse invitee,
            List<CloudDriveGroupRecord> invitations
    ) {
        for (CloudDriveGroupRecord group : invitations) {
            CloudDriveGroupMemberRecord membership = groupMapper.selectMembership(group.getGroupId(), invitee.id());
            if (membership == null || !"INVITED".equals(membership.getMembershipStatus())
                    || membership.getInvitedByUserId() == null || membership.getInvitedByUserId().isBlank()) {
                continue;
            }
            UserResponse inviter = userQueryService.requireUser(membership.getInvitedByUserId());
            publishInvitationNotification(group, inviter, invitee, null);
        }
    }

    private UserResponse activeLinkedUser(String externalSubject) {
        UserResponse user = identityLinkService.resolve(PROVIDER_CODE, normalizeExternalId(externalSubject));
        if (!user.enabled() || !"ACTIVE".equals(user.status())) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "当前账号不可使用共享群组");
        }
        return user;
    }

    private Set<String> validatedMembers(Set<String> requested, String ownerUserId) {
        LinkedHashSet<String> members = new LinkedHashSet<>();
        members.add(ownerUserId);
        if (requested != null) {
            requested.stream().map(this::normalizeUuid).forEach(members::add);
        }
        if (members.size() > MAX_MEMBERS) {
            throw validation("单个共享群组最多 200 个成员");
        }
        for (String userId : members) {
            UserResponse user = userQueryService.requireUser(userId);
            if (!user.enabled() || !"ACTIVE".equals(user.status())) {
                throw validation("共享群组只能选择已启用账号");
            }
        }
        return members;
    }

    private void replaceMembers(String groupId, String ownerUserId, Set<String> members) {
        groupMapper.deleteMembers(groupId);
        for (String userId : members) {
            groupMapper.insertMember(groupId, userId, userId.equals(ownerUserId) ? "OWNER" : "MEMBER");
        }
    }

    private String normalizeName(String value) {
        String result = normalize(value);
        if (result.length() < 2 || result.length() > 96) {
            throw validation("共享群组名称长度必须为 2 到 96 个字符");
        }
        return result;
    }

    private String normalizeDescription(String value) {
        String result = normalize(value == null ? "" : value);
        if (result.length() > 255) {
            throw validation("共享群组说明不能超过 255 个字符");
        }
        return result;
    }

    private String normalizeFileName(String value) {
        String result = normalize(value);
        if (result.isBlank() || result.length() > 255 || result.codePoints().anyMatch(Character::isISOControl)) {
            throw validation("群组文件名称无效");
        }
        return result;
    }

    private String normalizeExternalId(String value) {
        String result = normalize(value);
        if (result.isBlank() || result.length() > 191 || result.codePoints().anyMatch(Character::isISOControl)) {
            throw validation("共享云盘账号或文件标识无效");
        }
        return result;
    }

    private String normalizeRelativePath(String value, boolean allowEmpty) {
        String normalized = normalize(value == null ? "" : value).replace('\\', '/');
        if (normalized.isEmpty() && allowEmpty) {
            return "";
        }
        if (normalized.isEmpty() || normalized.length() > 1024 || normalized.startsWith("/")
                || normalized.endsWith("/") || normalized.contains("//")) {
            throw validation("共享群组目录路径无效");
        }
        for (String segment : normalized.split("/")) {
            if (segment.isBlank() || ".".equals(segment) || "..".equals(segment)
                    || segment.length() > 255 || segment.codePoints().anyMatch(Character::isISOControl)) {
                throw validation("共享群组目录路径无效");
            }
        }
        return normalized;
    }

    private String normalizeUuid(String value) {
        try {
            return UUID.fromString(normalize(value)).toString();
        } catch (IllegalArgumentException exception) {
            throw validation("资源标识无效");
        }
    }

    private String validateShareUri(String value) {
        String normalized = normalize(value);
        try {
            URI uri = new URI(normalized);
            if (!"cloudreve".equalsIgnoreCase(uri.getScheme()) || !"share".equalsIgnoreCase(uri.getHost())
                    || uri.getUserInfo() == null || uri.getUserInfo().isBlank() || uri.getFragment() != null) {
                throw validation("群组文件分享地址无效");
            }
            return normalized;
        } catch (URISyntaxException exception) {
            throw validation("群组文件分享地址无效");
        }
    }

    private String normalize(String value) {
        return Normalizer.normalize(value == null ? "" : value.trim(), Normalizer.Form.NFKC);
    }

    private BusinessException validation(String message) {
        return new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, message);
    }

    private BusinessException conflict(String message) {
        return new BusinessException(HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT, message);
    }

    private BusinessException notFound() {
        return new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "共享群组不存在");
    }
}
