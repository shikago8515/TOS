package com.luenthai.tos.identity.common.security;

import com.luenthai.tos.identity.auth.model.SessionRecord;
import com.luenthai.tos.identity.auth.service.SessionService;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.user.service.UserQueryService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Arrays;
import java.util.List;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 从 Bearer 或安全 Cookie 中读取 opaque 令牌，并从 MySQL 会话恢复当前身份。
 */
@Component
public class SessionAuthenticationFilter extends OncePerRequestFilter {

    private static final String BEARER_PREFIX = "Bearer ";

    private final SessionService sessionService;
    private final UserQueryService userQueryService;
    private final IdentityProperties properties;

    public SessionAuthenticationFilter(
            SessionService sessionService,
            UserQueryService userQueryService,
            IdentityProperties properties
    ) {
        this.sessionService = sessionService;
        this.userQueryService = userQueryService;
        this.properties = properties;
    }

    /**
     * Bearer 优先于 Cookie；任何无效令牌都按匿名请求继续，由授权层统一返回错误。
     */
    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        ExtractedToken extracted = extract(request);
        if (extracted != null && SecurityContextHolder.getContext().getAuthentication() == null) {
            SessionRecord session = sessionService.findActive(extracted.rawToken());
            boolean acceptedChannel = session != null
                    && (!"BEARER".equals(extracted.channel()) || "ELECTRON".equals(session.getClientType()));
            if (acceptedChannel) {
                IdentityPrincipal principal = userQueryService.loadPrincipal(session.getUserId());
                if (principal != null) {
                    principal = sessionPrincipal(principal, session.getClientType());
                    List<SimpleGrantedAuthority> authorities = principal.permissions().stream()
                            .map(SimpleGrantedAuthority::new)
                            .toList();
                    UsernamePasswordAuthenticationToken authentication =
                            UsernamePasswordAuthenticationToken.authenticated(principal, null, authorities);
                    SecurityContextHolder.getContext().setAuthentication(authentication);
                    request.setAttribute(SecurityConstants.RAW_SESSION_TOKEN, extracted.rawToken());
                    request.setAttribute(SecurityConstants.SESSION_CHANNEL, extracted.channel());
                    request.setAttribute(SecurityConstants.CURRENT_SESSION_ID, session.getSessionId());
                    if ("BEARER".equals(extracted.channel()) && "ELECTRON".equals(session.getClientType())) {
                        request.setAttribute(SecurityConstants.AUTHENTICATED_ELECTRON_BEARER, Boolean.TRUE);
                    }
                }
            }
        }
        filterChain.doFilter(request, response);
    }

    private ExtractedToken extract(HttpServletRequest request) {
        String authorization = request.getHeader("Authorization");
        if (authorization != null && authorization.startsWith(BEARER_PREFIX)) {
            String token = authorization.substring(BEARER_PREFIX.length()).trim();
            return token.isEmpty() ? null : new ExtractedToken(token, "BEARER");
        }
        Cookie[] cookies = request.getCookies();
        if (cookies == null) {
            return null;
        }
        return Arrays.stream(cookies)
                .filter(cookie -> properties.session().cookieName().equals(cookie.getName()))
                .map(Cookie::getValue)
                .filter(value -> value != null && !value.isBlank())
                .findFirst()
                .map(value -> new ExtractedToken(value, "COOKIE"))
                .orElse(null);
    }

    /**
     * 企业 OIDC 会话不要求用户修改仅供本地密码登录使用的凭据；该放行只由服务端会话类型决定。
     */
    private IdentityPrincipal sessionPrincipal(IdentityPrincipal principal, String clientType) {
        if (!"OIDC_BROWSER".equals(clientType) || !principal.mustChangePassword()) {
            return principal;
        }
        return new IdentityPrincipal(
                principal.userId(), principal.username(), principal.tenantId(), principal.tenantType(),
                principal.roleCodes(), principal.permissions(), false
        );
    }

    private record ExtractedToken(String rawToken, String channel) {
    }
}
