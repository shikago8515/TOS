package com.luenthai.tos.identity.user.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.RoleCode;
import com.luenthai.tos.identity.common.model.TenantType;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/**
 * 组织类型与角色的强制绑定策略，创建、编辑和审批共用同一判断。
 */
@Component
public class RoleAssignmentPolicy {

    /**
     * 强制工厂只能使用云盘角色，总部不能绑定工厂角色。
     */
    public void validate(TenantType tenantType, Set<RoleCode> roleCodes) {
        if (roleCodes == null || roleCodes.isEmpty()) {
            throw mismatch();
        }
        if (tenantType == TenantType.FACTORY && !roleCodes.equals(Set.of(RoleCode.FACTORY_CLOUD))) {
            throw mismatch();
        }
        if (tenantType == TenantType.HEADQUARTERS
                && (roleCodes.contains(RoleCode.FACTORY_CLOUD)
                || roleCodes.stream().anyMatch(role -> role != RoleCode.PLATFORM_ADMIN && role != RoleCode.TOS_BUSINESS))) {
            throw mismatch();
        }
    }

    private BusinessException mismatch() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST,
                ErrorCode.TENANT_ROLE_MISMATCH,
                "工厂账号只能使用 FACTORY_CLOUD；总部账号只能使用 PLATFORM_ADMIN 或 TOS_BUSINESS"
        );
    }
}
