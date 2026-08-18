package com.luenthai.tos.identity.user.service;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.RoleCode;
import com.luenthai.tos.identity.common.model.TenantType;
import java.util.Set;
import org.junit.jupiter.api.Test;

/**
 * 组织类型与角色强制绑定策略测试。
 */
class RoleAssignmentPolicyTest {

    private final RoleAssignmentPolicy policy = new RoleAssignmentPolicy();

    @Test
    void factoryAcceptsOnlyFactoryCloud() {
        assertDoesNotThrow(() -> policy.validate(TenantType.FACTORY, Set.of(RoleCode.FACTORY_CLOUD)));
        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> policy.validate(TenantType.FACTORY, Set.of(RoleCode.TOS_BUSINESS))
        );
        assertEquals(ErrorCode.TENANT_ROLE_MISMATCH, exception.getErrorCode());
    }

    @Test
    void headquartersRejectsFactoryCloud() {
        assertDoesNotThrow(() -> policy.validate(TenantType.HEADQUARTERS, Set.of(RoleCode.TOS_BUSINESS)));
        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> policy.validate(TenantType.HEADQUARTERS, Set.of(RoleCode.FACTORY_CLOUD))
        );
        assertEquals(ErrorCode.TENANT_ROLE_MISMATCH, exception.getErrorCode());
    }
}
