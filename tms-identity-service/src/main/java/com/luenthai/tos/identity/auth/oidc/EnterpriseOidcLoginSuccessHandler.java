package com.luenthai.tos.identity.auth.oidc;

import com.luenthai.tos.identity.auth.dto.LoginResponse;
import com.luenthai.tos.identity.auth.model.IssuedSession;
import com.luenthai.tos.identity.auth.service.AuthService;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.security.SessionCookieWriter;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import java.io.IOException;
import java.net.URI;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.security.core.Authentication;
import org.springframework.security.oauth2.core.oidc.user.OidcUser;
import org.springframework.security.web.authentication.AuthenticationSuccessHandler;
import org.springframework.stereotype.Component;

/** 将企业 IdP 登录结果收敛为 TOS 自有会话，第三方令牌不会进入前端。 */
@Component
public class EnterpriseOidcLoginSuccessHandler implements AuthenticationSuccessHandler {

    private static final Logger log = LoggerFactory.getLogger(EnterpriseOidcLoginSuccessHandler.class);

    private final EnterpriseOidcProperties oidcProperties;
    private final IdentityProperties identityProperties;
    private final AuthService authService;
    private final SessionCookieWriter cookieWriter;
    private final AuditContextFactory auditContextFactory;

    public EnterpriseOidcLoginSuccessHandler(
            EnterpriseOidcProperties oidcProperties,
            IdentityProperties identityProperties,
            AuthService authService,
            SessionCookieWriter cookieWriter,
            AuditContextFactory auditContextFactory
    ) {
        this.oidcProperties = oidcProperties;
        this.identityProperties = identityProperties;
        this.authService = authService;
        this.cookieWriter = cookieWriter;
        this.auditContextFactory = auditContextFactory;
    }

    /** 校验最小 OIDC 身份、完成账号绑定并写入只属于 TOS 的 HttpOnly Cookie。 */
    @Override
    public void onAuthenticationSuccess(
            HttpServletRequest request,
            HttpServletResponse response,
            Authentication authentication
    ) throws IOException, ServletException {
        try {
            if (!(authentication.getPrincipal() instanceof OidcUser oidcUser)
                    || oidcUser.getIdToken().getIssuer() == null) {
                throw new IllegalStateException("OIDC principal is unavailable");
            }
            String email = oidcUser.getClaimAsString(oidcProperties.emailClaim().trim());
            LoginResponse login = authService.loginWithOidc(
                    new EnterpriseOidcIdentity(
                            oidcUser.getIdToken().getIssuer().toString(),
                            oidcUser.getSubject(),
                            email
                    ),
                    auditContextFactory.from(request)
            );
            cookieWriter.write(response, new IssuedSession(login.accessToken(), login.expiresAt()), false);
            clearTemporaryAuthorizationSession(request);
            response.sendRedirect(frontendLoginUrl("success"));
        } catch (RuntimeException exception) {
            log.warn("business_action=oidc_login_rejected reason={}", exception.getClass().getSimpleName());
            clearTemporaryAuthorizationSession(request);
            response.sendRedirect(frontendLoginUrl("failed"));
        }
    }

    private void clearTemporaryAuthorizationSession(HttpServletRequest request) {
        HttpSession session = request.getSession(false);
        if (session != null) {
            session.invalidate();
        }
    }

    private String frontendLoginUrl(String result) {
        URI portal = URI.create(identityProperties.navigation().portalUrl().trim());
        String path = portal.getPath() == null || portal.getPath().isBlank() ? "/" : portal.getPath();
        if (!path.endsWith("/")) {
            path += "/";
        }
        return URI.create(portal.getScheme() + "://" + portal.getRawAuthority() + path)
                + "#/login?oidc=" + result;
    }
}
