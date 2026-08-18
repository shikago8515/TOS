package com.luenthai.tos.identity.profile.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.profile.model.ProfileAvatarRecord;
import com.luenthai.tos.identity.profile.storage.ProfileAvatarImageValidator;
import com.luenthai.tos.identity.profile.storage.ProfileAvatarStorage;
import com.luenthai.tos.identity.profile.storage.StoredAvatarObject;
import com.luenthai.tos.identity.profile.storage.ValidatedAvatarImage;
import java.io.InputStream;
import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/** 编排头像校验、MinIO 写入和数据库引用切换，确保失败时回收新对象。 */
@Service
public class ProfileAvatarService {

    private static final Logger LOGGER = LoggerFactory.getLogger(ProfileAvatarService.class);
    private final ProfileAvatarImageValidator imageValidator;
    private final ProfileAvatarStorage storage;
    private final ProfileAvatarTransactionService transactionService;

    public ProfileAvatarService(
            ProfileAvatarImageValidator imageValidator,
            ProfileAvatarStorage storage,
            ProfileAvatarTransactionService transactionService
    ) {
        this.imageValidator = imageValidator;
        this.storage = storage;
        this.transactionService = transactionService;
    }

    public void replace(
            IdentityPrincipal principal,
            InputStream input,
            String contentType,
            long contentLength,
            AuditContext auditContext
    ) {
        ValidatedAvatarImage image = imageValidator.validate(input, contentType, contentLength);
        StoredAvatarObject stored = storage.put(principal.tenantId(), principal.userId(), image);
        ProfileAvatarMutation mutation;
        try {
            mutation = transactionService.replace(principal, stored, image, Instant.now(), auditContext);
        } catch (RuntimeException exception) {
            deleteBestEffort(stored.objectKey());
            throw exception;
        }
        deleteBestEffort(mutation.previousObjectKey());
    }

    /**
     * 读取当前主体头像；未设置头像是正常空状态，不触发对象存储读取。
     *
     * @param principal 已认证主体
     * @return 头像内容，未设置头像时为 {@code null}
     */
    public ProfileAvatarContent loadIfPresent(IdentityPrincipal principal) {
        ProfileAvatarRecord metadata = transactionService.findMetadata(principal);
        return metadata == null ? null : loadContent(metadata);
    }

    /**
     * 供已完成服务间鉴权的共享云盘同步读取头像；对象存储仍保持私有且不生成公开 URL。
     *
     * @param userId TOS 稳定用户 ID
     * @return 头像二进制及安全响应元数据
     */
    public ProfileAvatarContent loadByUserId(String userId) {
        ProfileAvatarRecord metadata = transactionService.requireMetadataByUserId(userId);
        return loadContent(metadata);
    }

    private ProfileAvatarContent loadContent(ProfileAvatarRecord metadata) {
        return new ProfileAvatarContent(
                storage.get(metadata.getObjectKey()),
                metadata.getContentType(),
                metadata.getEtag(),
                metadata.getUpdatedAt()
        );
    }

    public void remove(IdentityPrincipal principal, AuditContext auditContext) {
        ProfileAvatarMutation mutation = transactionService.clear(principal, auditContext);
        if (mutation.changed()) {
            deleteBestEffort(mutation.previousObjectKey());
        }
    }

    private void deleteBestEffort(String objectKey) {
        if (objectKey == null || objectKey.isBlank()) return;
        try {
            storage.delete(objectKey);
        } catch (RuntimeException exception) {
            LOGGER.warn("Deferred profile avatar cleanup is required ({})", exception.getClass().getSimpleName());
        }
    }
}
