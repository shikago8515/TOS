package com.luenthai.tos.identity.organization.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.luenthai.tos.identity.organization.model.TenantRecord;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/**
 * 组织 MySQL 访问接口；简单主键 CRUD 复用 MyBatis-Plus，稳定列表使用显式 SQL。
 */
@Mapper
public interface TenantMapper extends BaseMapper<TenantRecord> {

    /**
     * 按类型、名称和代码稳定排序查询全部组织。
     *
     * @return 组织记录
     */
    List<TenantRecord> selectAllOrdered();

    /** 查询指定类型的启用组织，供跨领域选择器使用。 */
    List<TenantRecord> selectEnabledByType(@Param("tenantType") String tenantType);

    /**
     * 按主键锁定组织，供创建或编辑账号时在短事务内复核状态。
     *
     * @param tenantId 组织 ID
     * @return 不存在时返回 null
     */
    TenantRecord selectByIdForUpdate(@Param("tenantId") String tenantId);

    /**
     * 查询规范化组织代码是否存在。
     *
     * @param tenantCode 组织代码
     * @return 记录数
     */
    int countByCode(@Param("tenantCode") String tenantCode);

    /**
     * 按版本更新组织基础资料。
     *
     * @return 成功更新返回 1，记录不存在或版本冲突返回 0
     */
    int updateDetailsIfVersionMatches(
            @Param("tenantId") String tenantId,
            @Param("tenantCode") String tenantCode,
            @Param("tenantName") String tenantName,
            @Param("version") long version
    );

    /**
     * 按版本更新组织启用状态。
     *
     * @return 成功更新返回 1，记录不存在或版本冲突返回 0
     */
    int updateStatusIfVersionMatches(
            @Param("tenantId") String tenantId,
            @Param("enabled") boolean enabled,
            @Param("version") long version
    );

    /**
     * 按版本删除已锁定的工厂组织。
     *
     * @return 成功删除返回 1，记录不存在或版本冲突返回 0
     */
    int deleteIfVersionMatches(
            @Param("tenantId") String tenantId,
            @Param("version") long version
    );
}
