package com.luenthai.tos.identity.auth.service;

import com.luenthai.tos.identity.auth.dto.AuthCapabilitiesResponse;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcProperties;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import org.springframework.stereotype.Service;

/**
 * 提供登录前可见的非敏感身份能力目录。
 */
@Service
public class AuthCapabilityService {

    private final IdentityProperties properties;
    private final EnterpriseOidcProperties oidcProperties;

    public AuthCapabilityService(
            IdentityProperties properties,
            EnterpriseOidcProperties oidcProperties
    ) {
        this.properties = properties;
        this.oidcProperties = oidcProperties;
    }

    /**
     * 返回稳定能力开关；密码找回的运行依赖故障仍由既有 fail-closed 错误处理。
     *
     * @return 不包含基础设施配置细节的能力响应
     */
    public AuthCapabilitiesResponse capabilities() {
        boolean oidcEnabled = oidcProperties.enabled();
        return new AuthCapabilitiesResponse(
                properties.registration().enabled(),
                true,
                true,
                oidcEnabled,
                oidcEnabled ? oidcProperties.providerLabel().trim() : "",
                oidcEnabled ? "/oauth2/authorization/" + oidcProperties.registrationId().trim() : ""
        );
    }
}
