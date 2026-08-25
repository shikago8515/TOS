package com.luenthai.tos.identity.navigation.controller;

import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFilePageResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRelocateRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFileRelocateResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFolderRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupFolderResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupInvitationRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupInvitationCountResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupOptionResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupRecipientsResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupUserCreateRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupUserOptionResponse;
import com.luenthai.tos.identity.navigation.service.CloudDriveGroupService;
import com.luenthai.tos.identity.navigation.service.CloudDriveSsoService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.List;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 只允许受信 Cloudreve 服务调用的共享群组权限与投递接口。 */
@RestController
@RequestMapping("/api/v1/internal/cloud-drive/groups")
public class InternalCloudDriveGroupController {

    private final CloudDriveSsoService ssoService;
    private final CloudDriveGroupService groupService;
    private final AuditContextFactory auditContextFactory;

    public InternalCloudDriveGroupController(
            CloudDriveSsoService ssoService,
            CloudDriveGroupService groupService,
            AuditContextFactory auditContextFactory
    ) {
        this.ssoService = ssoService;
        this.groupService = groupService;
        this.auditContextFactory = auditContextFactory;
    }

    @GetMapping
    public List<CloudDriveGroupOptionResponse> options(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @RequestParam String externalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.optionsForExternalSubject(externalSubject);
    }

    @PostMapping
    public CloudDriveGroupResponse create(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @RequestParam String actorExternalSubject,
            @Valid @RequestBody CloudDriveGroupUserCreateRequest request
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.createForExternalSubject(request, actorExternalSubject);
    }

    @GetMapping("/invitations")
    public List<CloudDriveGroupResponse> invitations(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @RequestParam String externalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.invitationsForExternalSubject(externalSubject);
    }

    /** 返回导航徽标使用的轻量待处理邀请计数。 */
    @GetMapping("/invitations/count")
    public CloudDriveGroupInvitationCountResponse invitationCount(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @RequestParam String externalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.invitationCountForExternalSubject(externalSubject);
    }

    @GetMapping("/folders")
    public List<CloudDriveGroupFolderResponse> folders(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @RequestParam String externalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.foldersForExternalSubject(externalSubject);
    }

    @GetMapping("/{groupId}")
    public CloudDriveGroupResponse detail(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @RequestParam String externalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.detailForExternalSubject(groupId, externalSubject);
    }

    @GetMapping("/{groupId}/invitees")
    public List<CloudDriveGroupUserOptionResponse> invitees(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @RequestParam String actorExternalSubject,
            @RequestParam(defaultValue = "") String keyword
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.searchInvitees(groupId, keyword, actorExternalSubject);
    }

    @PostMapping("/{groupId}/invitations")
    public CloudDriveGroupResponse invite(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @RequestParam String actorExternalSubject,
            @Valid @RequestBody CloudDriveGroupInvitationRequest request
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.invite(groupId, request, actorExternalSubject);
    }

    @PostMapping("/{groupId}/invitations/accept")
    public CloudDriveGroupResponse accept(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @RequestParam String actorExternalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.respondInvitation(groupId, true, actorExternalSubject);
    }

    @PostMapping("/{groupId}/invitations/decline")
    public CloudDriveGroupResponse decline(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @RequestParam String actorExternalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.respondInvitation(groupId, false, actorExternalSubject);
    }

    @DeleteMapping("/{groupId}/members/{userId}")
    public CloudDriveGroupResponse removeMember(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @PathVariable String userId,
            @RequestParam String actorExternalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.removeMember(groupId, userId, actorExternalSubject);
    }

    @GetMapping("/{groupId}/recipients")
    public CloudDriveGroupRecipientsResponse recipients(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @RequestParam String actorExternalSubject
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.recipients(groupId, actorExternalSubject);
    }

    @PostMapping("/{groupId}/files")
    public CloudDriveGroupRecipientsResponse registerFile(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @Valid @RequestBody CloudDriveGroupFileRequest request,
            HttpServletRequest servletRequest
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.registerFile(groupId, request, auditContextFactory.from(servletRequest));
    }

    @PostMapping("/{groupId}/files/relocate")
    public CloudDriveGroupFileRelocateResponse relocateFiles(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @Valid @RequestBody CloudDriveGroupFileRelocateRequest request
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.relocateFiles(groupId, request);
    }

    @PostMapping("/{groupId}/folders")
    public List<String> registerFolder(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @PathVariable String groupId,
            @Valid @RequestBody CloudDriveGroupFolderRequest request
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.registerFolder(groupId, request);
    }

    @GetMapping("/files")
    public CloudDriveGroupFilePageResponse files(
            @RequestHeader(value = "X-TOS-Cloud-Sso-Secret", required = false) String serviceSecret,
            @RequestParam String externalSubject,
            @RequestParam(required = false)
            @DateTimeFormat(iso = DateTimeFormat.ISO.DATE_TIME) Instant cursorCreatedAt,
            @RequestParam(required = false) String cursorExternalFileId,
            @RequestParam(required = false) String cursorGroupId,
            @RequestParam(defaultValue = "100") @Min(1) @Max(200) int limit
    ) {
        ssoService.authenticateBridge(serviceSecret);
        return groupService.filesForExternalSubject(
                externalSubject, cursorCreatedAt, cursorExternalFileId, cursorGroupId, limit
        );
    }
}
