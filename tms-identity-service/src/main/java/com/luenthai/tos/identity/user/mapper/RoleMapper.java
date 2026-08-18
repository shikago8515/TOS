package com.luenthai.tos.identity.user.mapper;

import com.luenthai.tos.identity.user.model.RoleRecord;
import java.util.List;
import java.util.Set;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/**
 * 角色与权限关联访问接口。
 */
@Mapper
public interface RoleMapper {

    /**
     * 查询全部预置角色。
     */
    List<RoleRecord> selectAllRoles();

    /**
     * 查询角色对应权限。
     */
    List<String> selectPermissionsByRoleCode(@Param("roleCode") String roleCode);

    /**
     * 查询用户全部角色代码。
     */
    List<String> selectRoleCodesByUserId(@Param("userId") String userId);

    /**
     * 查询用户去重后的全部权限代码。
     */
    List<String> selectPermissionCodesByUserId(@Param("userId") String userId);

    /**
     * 解析完整角色代码集合，不存在的代码不会被静默创建。
     */
    List<RoleRecord> selectRolesByCodes(@Param("roleCodes") Set<String> roleCodes);

    /**
     * 锁定角色行，串行化“最后一个管理员”检查。
     */
    String lockRoleByCode(@Param("roleCode") String roleCode);

    /**
     * 当前读并锁定全部启用且 ACTIVE 的平台管理员账号，供不变量检查使用。
     */
    List<String> selectEnabledPlatformAdminIdsForUpdate();

    /**
     * 统计启用且 ACTIVE 的平台管理员，供事务完成后的监控与测试使用。
     */
    long countEnabledPlatformAdmins();

    /**
     * 删除用户当前全部角色，调用方必须在同一短事务内插入新集合。
     */
    int deleteRolesByUserId(@Param("userId") String userId);

    /**
     * 批量插入用户角色关联。
     */
    int insertUserRoles(@Param("userId") String userId, @Param("roleIds") List<String> roleIds);
}
