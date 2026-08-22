package com.luenthai.tos.identity.integration.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.integration.mapper.ExternalIdentityLinkMapper;
import com.luenthai.tos.identity.integration.model.ExternalIdentityLinkRecord;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.text.Normalizer;
import java.util.Locale;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 维护外部系统主体与 TOS 用户之间的稳定、可审计映射。 */
@Service
public class ExternalIdentityLinkService {

    private static final Logger log = LoggerFactory.getLogger(ExternalIdentityLinkService.class);
    private final ExternalIdentityLinkMapper linkMapper;
    private final UserQueryService userQueryService;

    public ExternalIdentityLinkService(
            ExternalIdentityLinkMapper linkMapper,
            UserQueryService userQueryService
    ) {
        this.linkMapper = linkMapper;
        this.userQueryService = userQueryService;
    }

    /** 由受信任 SSO 边缘在登录成功后建立或轮换映射。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public void link(String providerCode, String externalSubject, String userId) {
        String provider = normalizeProvider(providerCode);
        String subject = normalizeSubject(externalSubject);
        UserResponse user = userQueryService.requireUser(userId);

        ExternalIdentityLinkRecord occupied = linkMapper.selectByProviderAndSubject(provider, subject);
        if (occupied != null && !user.id().equals(occupied.getUserId())) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT,
                    "该共享云盘账号已绑定其他 TOS 账号"
            );
        }
        if (occupied != null) {
            return;
        }

        ExternalIdentityLinkRecord existing = linkMapper.selectByProviderAndUser(provider, user.id());
        try {
            if (existing == null) {
                ExternalIdentityLinkRecord record = new ExternalIdentityLinkRecord();
                record.setProviderCode(provider);
                record.setExternalSubject(subject);
                record.setUserId(user.id());
                linkMapper.insert(record);
            } else if (!subject.equals(existing.getExternalSubject())) {
                linkMapper.updateSubjectForUser(provider, user.id(), subject);
            }
        } catch (DuplicateKeyException exception) {
            ExternalIdentityLinkRecord concurrent = linkMapper.selectByProviderAndSubject(provider, subject);
            if (concurrent == null || !user.id().equals(concurrent.getUserId())) {
                throw new BusinessException(
                        HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT,
                        "共享云盘账号绑定发生冲突，请联系管理员"
                );
            }
        }
        log.info("business_action=external_identity_linked provider={} userId={}", provider, user.id());
    }

    /**
     * 首次建立标准 SSO 身份映射；同一提供方下已绑定其他主体时拒绝静默轮换。
     */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public void linkIfAbsent(String providerCode, String externalSubject, String userId) {
        String provider = normalizeProvider(providerCode);
        String subject = normalizeSubject(externalSubject);
        UserResponse user = userQueryService.requireUser(userId);

        ExternalIdentityLinkRecord occupied = linkMapper.selectByProviderAndSubject(provider, subject);
        if (occupied != null) {
            if (user.id().equals(occupied.getUserId())) {
                return;
            }
            throw identityConflict();
        }
        ExternalIdentityLinkRecord existing = linkMapper.selectByProviderAndUser(provider, user.id());
        if (existing != null) {
            throw identityConflict();
        }

        ExternalIdentityLinkRecord record = new ExternalIdentityLinkRecord();
        record.setProviderCode(provider);
        record.setExternalSubject(subject);
        record.setUserId(user.id());
        try {
            linkMapper.insert(record);
        } catch (DuplicateKeyException exception) {
            ExternalIdentityLinkRecord concurrent = linkMapper.selectByProviderAndSubject(provider, subject);
            if (concurrent == null || !user.id().equals(concurrent.getUserId())) {
                throw identityConflict();
            }
        }
        log.info("business_action=external_identity_linked provider={} userId={}", provider, user.id());
    }

    /** 按提供方与不可变主体查找已绑定 TOS 用户；未绑定时返回 null。 */
    @Transactional(readOnly = true, timeout = 5)
    public String findUserId(String providerCode, String externalSubject) {
        ExternalIdentityLinkRecord link = linkMapper.selectByProviderAndSubject(
                normalizeProvider(providerCode), normalizeSubject(externalSubject)
        );
        return link == null ? null : link.getUserId();
    }

    /** 按外部稳定主体解析 TOS 账号，不使用邮箱等可变字段匹配。 */
    @Transactional(readOnly = true, timeout = 5)
    public UserResponse resolve(String providerCode, String externalSubject) {
        String provider = normalizeProvider(providerCode);
        String subject = normalizeSubject(externalSubject);
        ExternalIdentityLinkRecord link = linkMapper.selectByProviderAndSubject(provider, subject);
        if (link == null) {
            throw new BusinessException(
                    HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT,
                    "共享云盘账号尚未与 TOS 账号建立绑定，请从 TOS 重新进入共享云盘"
            );
        }
        return userQueryService.requireUser(link.getUserId());
    }

    private String normalizeProvider(String value) {
        String provider = Normalizer.normalize(value == null ? "" : value.trim(), Normalizer.Form.NFKC)
                .toUpperCase(Locale.ROOT);
        if (!provider.matches("[A-Z0-9][A-Z0-9._-]{1,63}")) {
            throw validation("外部身份提供方无效");
        }
        return provider;
    }

    private String normalizeSubject(String value) {
        String subject = Normalizer.normalize(value == null ? "" : value.trim(), Normalizer.Form.NFKC);
        if (subject.isBlank() || subject.length() > 191
                || subject.codePoints().anyMatch(Character::isISOControl)) {
            throw validation("外部账号标识无效");
        }
        return subject;
    }

    private BusinessException validation(String message) {
        return new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, message);
    }

    private BusinessException identityConflict() {
        return new BusinessException(
                HttpStatus.CONFLICT, ErrorCode.RESOURCE_CONFLICT,
                "该企业身份已绑定其他 TOS 账号，请联系管理员处理"
        );
    }
}
