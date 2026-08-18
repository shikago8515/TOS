package com.luenthai.tos.identity.profile.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.service.IdentityNormalizer;
import com.luenthai.tos.identity.profile.dto.ProfileOverviewResponse;
import com.luenthai.tos.identity.profile.dto.ProfileUpdateRequest;
import com.luenthai.tos.identity.profile.dto.RevokedSessionsResponse;
import com.luenthai.tos.identity.profile.mapper.ProfileMapper;
import java.time.Instant;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 个人资料与本人会话写用例服务，资源归属由当前主体和 SQL 双重约束。
 */
@Service
public class ProfileCommandService {

    private final ProfileMapper profileMapper;
    private final ProfileQueryService profileQueryService;
    private final AuditService auditService;

    public ProfileCommandService(
            ProfileMapper profileMapper,
            ProfileQueryService profileQueryService,
            AuditService auditService
    ) {
        this.profileMapper = profileMapper;
        this.profileQueryService = profileQueryService;
        this.auditService = auditService;
    }

    /**
     * 只修改当前主体显示名；邮箱变更必须走未来的独立再验证流程。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public ProfileOverviewResponse updateProfile(
            IdentityPrincipal principal,
            ProfileUpdateRequest request,
            AuditContext auditContext
    ) {
        String displayName = IdentityNormalizer.displayText(request.displayName(), 96, "显示名");
        int affected = profileMapper.updateDisplayNameIfVersionMatches(
                principal.userId(), displayName, request.version()
        );
        if (affected != 1) {
            throw new BusinessException(
                    HttpStatus.CONFLICT,
                    ErrorCode.OPTIMISTIC_LOCK_CONFLICT,
                    "个人资料已发生变化，请刷新后重试"
            );
        }
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(),
                "PROFILE_DISPLAY_NAME_UPDATED", "USER", principal.userId(), "SUCCESS", auditContext
        );
        return profileQueryService.overview(principal);
    }

    /**
     * 撤销当前主体指定的其他会话，禁止撤销承载本请求的当前会话。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public void revokeSession(
            IdentityPrincipal principal,
            String currentSessionId,
            String targetSessionId,
            AuditContext auditContext
    ) {
        String normalizedTargetId = normalizeSessionId(targetSessionId);
        String normalizedCurrentId = requireCurrentSessionId(currentSessionId);
        if (normalizedTargetId.equals(normalizedCurrentId)) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.CURRENT_SESSION_PROTECTED, "当前会话不能在此处撤销，请使用退出登录"
            );
        }
        int affected = profileMapper.revokeSessionByIdForUser(
                principal.userId(), normalizedTargetId, normalizedCurrentId, Instant.now()
        );
        if (affected != 1) {
            // 不区分不存在、已过期和属于其他用户，避免用该接口枚举会话标识。
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "会话不存在或已失效");
        }
        appendSessionAudit(principal, "PROFILE_SESSION_REVOKED", normalizedTargetId, auditContext);
    }

    /**
     * 幂等撤销当前主体除当前请求会话以外的全部活跃会话。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public RevokedSessionsResponse revokeOtherSessions(
            IdentityPrincipal principal,
            String currentSessionId,
            AuditContext auditContext
    ) {
        int revokedCount = profileMapper.revokeOtherSessionsByUserId(
                principal.userId(), requireCurrentSessionId(currentSessionId), Instant.now()
        );
        appendSessionAudit(principal, "PROFILE_OTHER_SESSIONS_REVOKED", "OTHER_ACTIVE_SESSIONS", auditContext);
        return new RevokedSessionsResponse(revokedCount);
    }

    private String normalizeSessionId(String sessionId) {
        try {
            return UUID.fromString(sessionId == null ? "" : sessionId.trim()).toString();
        } catch (IllegalArgumentException exception) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "会话标识无效");
        }
    }

    private String requireCurrentSessionId(String sessionId) {
        String normalized = sessionId == null ? "" : sessionId.trim();
        if (normalized.isEmpty()) {
            throw new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.AUTHENTICATION_REQUIRED, "当前会话无效，请重新登录");
        }
        return normalized;
    }

    private void appendSessionAudit(
            IdentityPrincipal principal,
            String actionCode,
            String resourceId,
            AuditContext auditContext
    ) {
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(),
                actionCode, "SESSION", resourceId, "SUCCESS", auditContext
        );
    }
}
