package com.luenthai.tos.identity.user.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.user.dto.WorkspaceResponse;
import com.luenthai.tos.identity.user.mapper.WorkspaceMapper;
import com.luenthai.tos.identity.user.model.WorkspaceRecord;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 工作区目录查询、代码校验与账号工作区集合维护服务。
 */
@Service
public class WorkspaceService {

    private final WorkspaceMapper workspaceMapper;

    public WorkspaceService(WorkspaceMapper workspaceMapper) {
        this.workspaceMapper = workspaceMapper;
    }

    /**
     * 返回管理员可选择的全部启用工作区。
     */
    @Transactional(readOnly = true, timeout = 5)
    public List<WorkspaceResponse> listEnabledWorkspaces() {
        return workspaceMapper.selectEnabledWorkspaces().stream()
                .map(workspace -> new WorkspaceResponse(
                        workspace.getWorkspaceCode(), workspace.getWorkspaceName()
                ))
                .toList();
    }

    /**
     * 解析工作区代码并拒绝未知、空白或已停用的值。
     */
    @Transactional(readOnly = true, timeout = 5)
    public List<String> resolveEnabledWorkspaceIds(Set<String> requestedWorkspaceCodes) {
        if (requestedWorkspaceCodes == null) {
            throw invalidWorkspaceSelection();
        }
        Set<String> normalizedCodes = new LinkedHashSet<>();
        for (String code : requestedWorkspaceCodes) {
            String normalized = code == null ? "" : code.trim().toLowerCase(Locale.ROOT);
            if (normalized.isEmpty()) {
                throw invalidWorkspaceSelection();
            }
            normalizedCodes.add(normalized);
        }
        if (normalizedCodes.isEmpty()) {
            return List.of();
        }
        List<WorkspaceRecord> workspaces = workspaceMapper.selectEnabledByCodes(normalizedCodes);
        if (workspaces.size() != normalizedCodes.size()) {
            throw invalidWorkspaceSelection();
        }
        return workspaces.stream().map(WorkspaceRecord::getWorkspaceId).toList();
    }

    /**
     * 在调用方持有用户行锁的事务内完整替换工作区集合。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 10)
    public void replaceUserWorkspaces(String userId, List<String> workspaceIds) {
        workspaceMapper.deleteUserWorkspaces(userId);
        if (!workspaceIds.isEmpty()) {
            workspaceMapper.insertUserWorkspaces(userId, workspaceIds);
        }
    }

    /**
     * 查询账号已分配工作区代码。
     */
    @Transactional(readOnly = true, timeout = 5)
    public List<String> listWorkspaceCodes(String userId) {
        return List.copyOf(workspaceMapper.selectWorkspaceCodesByUserId(userId));
    }

    private BusinessException invalidWorkspaceSelection() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "包含未知或已停用的工作区"
        );
    }
}
