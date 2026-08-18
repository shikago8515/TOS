package com.luenthai.tos.identity.user.controller;

import com.luenthai.tos.identity.user.dto.WorkspaceResponse;
import com.luenthai.tos.identity.user.service.WorkspaceService;
import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 管理员工作区选项 API。
 */
@RestController
@RequestMapping("/api/v1/admin/workspaces")
public class AdminWorkspaceController {

    private final WorkspaceService workspaceService;

    public AdminWorkspaceController(WorkspaceService workspaceService) {
        this.workspaceService = workspaceService;
    }

    /**
     * 查询可分配给账号的启用工作区。
     */
    @GetMapping
    public List<WorkspaceResponse> workspaces() {
        return workspaceService.listEnabledWorkspaces();
    }
}
