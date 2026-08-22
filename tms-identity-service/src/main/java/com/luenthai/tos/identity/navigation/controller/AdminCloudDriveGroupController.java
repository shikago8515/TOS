package com.luenthai.tos.identity.navigation.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupCreateRequest;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupResponse;
import com.luenthai.tos.identity.navigation.dto.CloudDriveGroupUpdateRequest;
import com.luenthai.tos.identity.navigation.service.CloudDriveGroupService;
import jakarta.validation.Valid;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 管理员从已有账号中维护共享云盘群组。 */
@RestController
@RequestMapping("/api/v1/admin/cloud-drive-groups")
public class AdminCloudDriveGroupController {

    private final CloudDriveGroupService groupService;

    public AdminCloudDriveGroupController(CloudDriveGroupService groupService) {
        this.groupService = groupService;
    }

    @GetMapping
    public List<CloudDriveGroupResponse> list() {
        return groupService.listGroups();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public CloudDriveGroupResponse create(
            @Valid @RequestBody CloudDriveGroupCreateRequest request,
            Authentication authentication
    ) {
        return groupService.create(request, (IdentityPrincipal) authentication.getPrincipal());
    }

    @PutMapping("/{groupId}")
    public CloudDriveGroupResponse update(
            @PathVariable String groupId,
            @Valid @RequestBody CloudDriveGroupUpdateRequest request
    ) {
        return groupService.update(groupId, request);
    }
}
