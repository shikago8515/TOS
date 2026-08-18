package com.luenthai.tos.identity.notification.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.service.AuditService;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.RoleCode;
import com.luenthai.tos.identity.common.model.TenantType;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.dto.FactoryNotificationOptionResponse;
import com.luenthai.tos.identity.notification.dto.FactoryNotificationPreferencesResponse;
import com.luenthai.tos.identity.notification.dto.FactoryNotificationPreferencesUpdateRequest;
import com.luenthai.tos.identity.notification.mapper.FactoryNotificationSubscriptionMapper;
import com.luenthai.tos.identity.organization.dto.TenantResponse;
import com.luenthai.tos.identity.organization.service.OrganizationService;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 当前业务人员的工厂文件通知订阅读写用例。 */
@Service
public class FactoryNotificationPreferenceService {

    private static final Logger log = LoggerFactory.getLogger(FactoryNotificationPreferenceService.class);
    private final FactoryNotificationSubscriptionMapper subscriptionMapper;
    private final OrganizationService organizationService;
    private final AuditService auditService;

    public FactoryNotificationPreferenceService(
            FactoryNotificationSubscriptionMapper subscriptionMapper,
            OrganizationService organizationService,
            AuditService auditService
    ) {
        this.subscriptionMapper = subscriptionMapper;
        this.organizationService = organizationService;
        this.auditService = auditService;
    }

    /** 返回本人可选工厂和当前选择状态。 */
    @Transactional(readOnly = true, timeout = 5)
    public FactoryNotificationPreferencesResponse get(IdentityPrincipal principal) {
        requireBusinessUser(principal);
        Set<String> selected = Set.copyOf(subscriptionMapper.selectFactoryTenantIds(principal.userId()));
        List<FactoryNotificationOptionResponse> factories = organizationService.listEnabledFactories().stream()
                .map(factory -> new FactoryNotificationOptionResponse(
                        factory.id(), factory.code(), factory.name(), selected.contains(factory.id())
                ))
                .toList();
        return new FactoryNotificationPreferencesResponse(
                factories, subscriptionMapper.selectEmailEnabled(principal.userId())
        );
    }

    /** 在用户行锁保护下原子替换本人订阅，避免并发请求合并成错误集合。 */
    @Transactional(rollbackFor = Exception.class, timeout = 8)
    public FactoryNotificationPreferencesResponse update(
            IdentityPrincipal principal,
            FactoryNotificationPreferencesUpdateRequest request,
            AuditContext auditContext
    ) {
        requireBusinessUser(principal);
        if (subscriptionMapper.lockSubscriber(principal.userId()) == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, ErrorCode.RESOURCE_NOT_FOUND, "账号不存在");
        }
        LinkedHashSet<String> requested = new LinkedHashSet<>();
        for (String value : request.factoryTenantIds()) {
            requested.add(requireUuid(value));
        }
        List<TenantResponse> enabledFactories = organizationService.listEnabledFactories();
        Set<String> allowed = enabledFactories.stream().map(TenantResponse::id).collect(java.util.stream.Collectors.toSet());
        if (!allowed.containsAll(requested)) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "订阅列表包含不存在或已停用的工厂"
            );
        }

        subscriptionMapper.deleteBySubscriber(principal.userId());
        if (!requested.isEmpty()) {
            subscriptionMapper.insertBatch(principal.userId(), List.copyOf(requested));
        }
        subscriptionMapper.upsertEmailEnabled(principal.userId(), request.emailEnabled());
        auditService.append(
                principal.userId(), principal.username(), principal.tenantId(),
                "FACTORY_NOTIFICATION_PREFERENCES_UPDATED", "USER", principal.userId(), "SUCCESS", auditContext
        );
        log.info("business_action=factory_notification_preferences_updated userId={} factoryCount={} emailEnabled={}",
                principal.userId(), requested.size(), request.emailEnabled());
        Set<String> selected = Set.copyOf(requested);
        return new FactoryNotificationPreferencesResponse(enabledFactories.stream()
                .map(factory -> new FactoryNotificationOptionResponse(
                        factory.id(), factory.code(), factory.name(), selected.contains(factory.id())
                ))
                .toList(), request.emailEnabled());
    }

    private void requireBusinessUser(IdentityPrincipal principal) {
        if (!TenantType.HEADQUARTERS.name().equals(principal.tenantType())
                || !principal.roleCodes().contains(RoleCode.TOS_BUSINESS.name())) {
            throw new BusinessException(
                    HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "仅 TOS 业务人员可以设置工厂上传通知"
            );
        }
    }

    private String requireUuid(String value) {
        try {
            return java.util.UUID.fromString(value == null ? "" : value.trim()).toString();
        } catch (IllegalArgumentException exception) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "工厂标识无效");
        }
    }
}
