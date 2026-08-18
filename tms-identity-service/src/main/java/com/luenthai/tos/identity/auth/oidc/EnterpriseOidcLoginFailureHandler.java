package com.luenthai.tos.identity.auth.oidc;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.net.URI;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.web.authentication.AuthenticationFailureHandler;
import org.springframework.stereotype.Component;

/** OIDC 协议失败统一回到登录页，不向浏览器暴露 IdP 或令牌校验细节。 */
@Component
public class EnterpriseOidcLoginFailureHandler implements AuthenticationFailureHandler {

    private static final Logger log = LoggerFactory.getLogger(EnterpriseOidcLoginFailureHandler.class);
    private final IdentityProperties identityProperties;

    public EnterpriseOidcLoginFailureHandler(IdentityProperties identityProperties) {
        this.identityProperties = identityProperties;
    }

    /** 清理临时 state/PKCE 会话并返回固定错误标识。 */
    @Override
    public void onAuthenticationFailure(
            HttpServletRequest request,
            HttpServletResponse response,
            AuthenticationException exception
    ) throws IOException {
        log.warn("business_action=oidc_protocol_failed reason={}", exception.getClass().getSimpleName());
        HttpSession session = request.getSession(false);
        if (session != null) {
            session.invalidate();
        }
        response.sendRedirect(frontendLoginUrl());
    }

    private String frontendLoginUrl() {
        URI portal = URI.create(identityProperties.navigation().portalUrl().trim());
        String path = portal.getPath() == null || portal.getPath().isBlank() ? "/" : portal.getPath();
        if (!path.endsWith("/")) {
            path += "/";
        }
        return URI.create(portal.getScheme() + "://" + portal.getRawAuthority() + path)
                + "#/login?oidc=failed";
    }
}
