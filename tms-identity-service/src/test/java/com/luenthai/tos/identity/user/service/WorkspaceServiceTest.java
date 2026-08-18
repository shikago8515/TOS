package com.luenthai.tos.identity.user.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.user.mapper.WorkspaceMapper;
import com.luenthai.tos.identity.user.model.WorkspaceRecord;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.mockito.Mockito;

/**
 * 验证管理员工作区多选的代码校验与完整替换语义。
 */
class WorkspaceServiceTest {

    private WorkspaceMapper workspaceMapper;
    private WorkspaceService workspaceService;

    @BeforeEach
    void setUp() {
        workspaceMapper = Mockito.mock(WorkspaceMapper.class);
        workspaceService = new WorkspaceService(workspaceMapper);
    }

    @Test
    void resolvesMultipleWorkspaceCodesInCatalogOrder() {
        when(workspaceMapper.selectEnabledByCodes(Set.of("jessica", "jane")))
                .thenReturn(List.of(workspace("workspace-jessica", "jessica"), workspace("workspace-jane", "jane")));

        assertEquals(
                List.of("workspace-jessica", "workspace-jane"),
                workspaceService.resolveEnabledWorkspaceIds(Set.of(" JESSICA ", "jane"))
        );
    }

    @Test
    void rejectsUnknownOrDisabledWorkspaceCodes() {
        when(workspaceMapper.selectEnabledByCodes(Set.of("unknown"))).thenReturn(List.of());

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> workspaceService.resolveEnabledWorkspaceIds(Set.of("unknown"))
        );

        assertEquals(ErrorCode.VALIDATION_FAILED, exception.getErrorCode());
    }

    @Test
    void replacesMultipleAssignmentsAndAllowsEmptyPersonalWorkspace() {
        workspaceService.replaceUserWorkspaces("user-1", List.of("workspace-1", "workspace-2"));
        verify(workspaceMapper).deleteUserWorkspaces("user-1");
        verify(workspaceMapper).insertUserWorkspaces("user-1", List.of("workspace-1", "workspace-2"));

        workspaceService.replaceUserWorkspaces("user-2", List.of());
        verify(workspaceMapper).deleteUserWorkspaces("user-2");
        verify(workspaceMapper, never()).insertUserWorkspaces(
                ArgumentMatchers.eq("user-2"), ArgumentMatchers.anyList()
        );
    }

    private WorkspaceRecord workspace(String id, String code) {
        WorkspaceRecord record = new WorkspaceRecord();
        record.setWorkspaceId(id);
        record.setWorkspaceCode(code);
        record.setWorkspaceName(code);
        record.setEnabled(true);
        return record;
    }
}
