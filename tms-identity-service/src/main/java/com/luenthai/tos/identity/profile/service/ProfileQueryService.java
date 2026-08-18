package com.luenthai.tos.identity.profile.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.profile.dto.ProfileActivityResponse;
import com.luenthai.tos.identity.profile.dto.ProfileOverviewResponse;
import com.luenthai.tos.identity.profile.dto.ProfileSessionResponse;
import com.luenthai.tos.identity.profile.mapper.ProfileMapper;
import com.luenthai.tos.identity.profile.model.ProfileOverviewRecord;
import java.time.Instant;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 个人主页只读用例服务，查询主体始终来自服务端认证上下文。
 */
@Service
public class ProfileQueryService {

    public static final int MAXIMUM_ACTIVITY_LIMIT = 50;
    private static final int MAXIMUM_SESSION_LIMIT = 50;

    private final ProfileMapper profileMapper;

    public ProfileQueryService(ProfileMapper profileMapper) {
        this.profileMapper = profileMapper;
    }

    /**
     * 查询当前主体账号、组织、角色、权限与活跃会话数量。
     */
    @Transactional(readOnly = true, timeout = 5)
    public ProfileOverviewResponse overview(IdentityPrincipal principal) {
        return assembleOverview(requireOverview(principal.userId()));
    }

    /**
     * 有界查询当前主体的活跃会话，并仅由服务端会话 ID 标记当前项。
     */
    @Transactional(readOnly = true, timeout = 5)
    public List<ProfileSessionResponse> sessions(IdentityPrincipal principal, String currentSessionId) {
        Instant now = Instant.now();
        return profileMapper.selectActiveSessionsByUserId(principal.userId(), now, MAXIMUM_SESSION_LIMIT).stream()
                .map(record -> new ProfileSessionResponse(
                        record.getSessionId(), record.getClientType(), record.isRememberMe(),
                        record.getSourceIp(), record.getUserAgent(), record.getExpiresAt(),
                        record.getLastSeenAt(), record.getCreatedAt(),
                        record.getSessionId().equals(currentSessionId)
                ))
                .toList();
    }

    /**
     * 有界查询当前主体本人产生的安全审计活动。
     */
    @Transactional(readOnly = true, timeout = 5)
    public List<ProfileActivityResponse> activities(IdentityPrincipal principal, int limit) {
        if (limit < 1 || limit > MAXIMUM_ACTIVITY_LIMIT) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "活动条数必须在 1 至 50 之间");
        }
        return profileMapper.selectActivitiesByUserId(principal.userId(), limit).stream()
                .map(record -> new ProfileActivityResponse(
                        record.getAuditId(), record.getActionCode(), record.getResourceType(),
                        record.getResourceId(), record.getResultCode(), record.getSourceIp(),
                        record.getUserAgent(), record.getCreatedAt()
                ))
                .toList();
    }

    private ProfileOverviewRecord requireOverview(String userId) {
        ProfileOverviewRecord record = profileMapper.selectOverviewByUserId(userId);
        if (record == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "账号不存在");
        }
        return record;
    }

    private ProfileOverviewResponse assembleOverview(ProfileOverviewRecord record) {
        String userId = record.getUserId();
        return new ProfileOverviewResponse(
                userId, record.getUsername(), record.getEmail(), record.getDisplayName(),
                record.getTenantId(), record.getTenantName(), record.getTenantType(),
                List.copyOf(profileMapper.selectRoleCodesByUserId(userId)),
                List.copyOf(profileMapper.selectPermissionCodesByUserId(userId)),
                record.isMustChangePassword(), record.getUserStatus(), record.isEnabled(),
                record.getLastLoginAt(), record.getCreatedAt(), record.getVersion(),
                profileMapper.countActiveSessionsByUserId(userId, Instant.now())
        );
    }
}
