package com.luenthai.tos.identity.profile.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.profile.mapper.ProfileMapper;
import com.luenthai.tos.identity.profile.model.ProfileAvatarRecord;
import com.luenthai.tos.identity.profile.storage.StoredAvatarObject;
import com.luenthai.tos.identity.profile.storage.ValidatedAvatarImage;
import java.time.Instant;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 只负责头像数据库引用和审计的短事务，不执行任何对象存储网络调用。 */
@Service
public class ProfileAvatarTransactionService {

    private final ProfileMapper profileMapper;
    private final AuditService auditService;

    public ProfileAvatarTransactionService(ProfileMapper profileMapper, AuditService auditService) {
        this.profileMapper = profileMapper;
        this.auditService = auditService;
    }

    @Transactional(readOnly = true, timeout = 5)
    public ProfileAvatarRecord requireMetadata(IdentityPrincipal principal) {
        return requireMetadataByUserId(principal.userId());
    }

    /**
     * 查询当前主体可用的头像元数据；账号有效但尚未设置头像时返回空，由 HTTP 层表达为 204。
     *
     * @param principal 已认证主体
     * @return 头像元数据，未设置头像时为 {@code null}
     */
    @Transactional(readOnly = true, timeout = 5)
    public ProfileAvatarRecord findMetadata(IdentityPrincipal principal) {
        ProfileAvatarRecord record = profileMapper.selectAvatarByUserId(principal.userId());
        requireActive(record);
        return record.getObjectKey() == null || record.getObjectKey().isBlank() ? null : record;
    }

    /**
     * 为受信任的跨域同步读取指定 TOS 用户头像元数据，不接受浏览器直接调用。
     *
     * @param userId 已由上层内部服务鉴权确认的稳定用户 ID
     * @return 当前有效且已设置头像的元数据
     */
    @Transactional(readOnly = true, timeout = 5)
    public ProfileAvatarRecord requireMetadataByUserId(String userId) {
        ProfileAvatarRecord record = profileMapper.selectAvatarByUserId(userId);
        requireActive(record);
        if (record.getObjectKey() == null || record.getObjectKey().isBlank()) {
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.AVATAR_NOT_FOUND, "尚未设置头像");
        }
        return record;
    }

    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public ProfileAvatarMutation replace(
            IdentityPrincipal principal,
            StoredAvatarObject stored,
            ValidatedAvatarImage image,
            Instant changedAt,
            AuditContext auditContext
    ) {
        ProfileAvatarRecord current = profileMapper.selectAvatarByUserIdForUpdate(principal.userId());
        requireActive(current);
        int affected = profileMapper.updateAvatarForUser(
                principal.userId(), stored.objectKey(), image.contentType(), image.bytes().length,
                stored.etag(), changedAt
        );
        if (affected != 1) {
            throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.OPTIMISTIC_LOCK_CONFLICT, "头像状态已发生变化，请重试");
        }
        appendAudit(principal, "PROFILE_AVATAR_UPDATED", auditContext);
        return new ProfileAvatarMutation(current.getObjectKey(), true);
    }

    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public ProfileAvatarMutation clear(IdentityPrincipal principal, AuditContext auditContext) {
        ProfileAvatarRecord current = profileMapper.selectAvatarByUserIdForUpdate(principal.userId());
        requireActive(current);
        if (current.getObjectKey() == null || current.getObjectKey().isBlank()) {
            return new ProfileAvatarMutation("", false);
        }
        int affected = profileMapper.clearAvatarForUser(principal.userId());
        if (affected != 1) {
            throw new BusinessException(HttpStatus.CONFLICT, ErrorCode.OPTIMISTIC_LOCK_CONFLICT, "头像状态已发生变化，请重试");
        }
        appendAudit(principal, "PROFILE_AVATAR_REMOVED", auditContext);
        return new ProfileAvatarMutation(current.getObjectKey(), true);
    }

    private void requireActive(ProfileAvatarRecord record) {
        if (record == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "账号不存在");
        }
        if (!record.isEnabled() || !"ACTIVE".equals(record.getUserStatus())) {
            throw new BusinessException(HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "当前账号不能维护头像");
        }
    }

    private void appendAudit(IdentityPrincipal principal, String actionCode, AuditContext context) {
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(),
                actionCode, "AVATAR", principal.userId(), "SUCCESS", context
        );
    }
}
