package com.luenthai.tos.identity.profile.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.notification.dto.FactoryNotificationPreferencesResponse;
import com.luenthai.tos.identity.notification.dto.FactoryNotificationPreferencesUpdateRequest;
import com.luenthai.tos.identity.notification.service.FactoryNotificationPreferenceService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 个人主页中的工厂上传通知偏好设置。 */
@RestController
@RequestMapping("/api/v1/profile/notification-preferences")
public class ProfileNotificationPreferenceController {

    private final FactoryNotificationPreferenceService preferenceService;
    private final AuditContextFactory auditContextFactory;

    public ProfileNotificationPreferenceController(
            FactoryNotificationPreferenceService preferenceService,
            AuditContextFactory auditContextFactory
    ) {
        this.preferenceService = preferenceService;
        this.auditContextFactory = auditContextFactory;
    }

    @GetMapping
    public FactoryNotificationPreferencesResponse get(Authentication authentication) {
        return preferenceService.get(principal(authentication));
    }

    @PutMapping
    public FactoryNotificationPreferencesResponse update(
            @Valid @RequestBody FactoryNotificationPreferencesUpdateRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return preferenceService.update(
                principal(authentication), request, auditContextFactory.from(servletRequest)
        );
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }
}
