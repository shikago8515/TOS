package com.luenthai.tos.identity.user.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;
import java.util.Set;

/**
 * 管理员批准或拒绝待审批账号请求。
 */
public record UserApprovalRequest(
        boolean approved,
        String tenantId,
        Set<String> roleCodes,
        @NotNull(message = "工作区集合不能为空") @Size(max = 20, message = "工作区数量不能超过 20 个")
        Set<String> workspaceCodes,
        @Size(max = 255, message = "审批原因不能超过 255 个字符") String reason,
        @PositiveOrZero(message = "版本号无效") long version
) {
}
