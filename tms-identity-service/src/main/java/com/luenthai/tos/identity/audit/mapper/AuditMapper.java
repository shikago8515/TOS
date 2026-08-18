package com.luenthai.tos.identity.audit.mapper;

import com.luenthai.tos.identity.audit.model.AuditRecord;
import org.apache.ibatis.annotations.Mapper;

/**
 * 只追加安全审计访问接口，不提供更新和删除能力。
 */
@Mapper
public interface AuditMapper {

    /**
     * 追加一条已脱敏审计记录。
     *
     * @param record 审计记录
     * @return 受影响行数
     */
    int insert(AuditRecord record);
}
