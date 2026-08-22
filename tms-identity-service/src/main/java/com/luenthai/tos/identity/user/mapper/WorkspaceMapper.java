package com.luenthai.tos.identity.user.mapper;

import com.luenthai.tos.identity.user.model.WorkspaceRecord;
import java.util.List;
import java.util.Set;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/**
 * 工作区目录与账号工作区关联访问接口。
 */
@Mapper
public interface WorkspaceMapper {

    /**
     * 按稳定顺序查询全部启用工作区。
     */
    List<WorkspaceRecord> selectEnabledWorkspaces();

    /**
     * 解析启用工作区代码集合；不存在或停用的代码不会被静默接受。
     */
    List<WorkspaceRecord> selectEnabledByCodes(@Param("workspaceCodes") Set<String> workspaceCodes);

    /**
     * 查询账号已分配的工作区代码。
     */
    List<String> selectWorkspaceCodesByUserId(@Param("userId") String userId);

    /**
     * 删除账号现有工作区关联，调用方须在同一事务内写入目标集合。
     */
    int deleteUserWorkspaces(@Param("userId") String userId);

    /**
     * 批量写入账号工作区关联。
     */
    int insertUserWorkspaces(
            @Param("userId") String userId,
            @Param("workspaceIds") List<String> workspaceIds
    );
}
