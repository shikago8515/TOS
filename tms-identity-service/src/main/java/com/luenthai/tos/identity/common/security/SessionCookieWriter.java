package com.luenthai.tos.identity.common.security;

import com.luenthai.tos.identity.auth.model.IssuedSession;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import jakarta.servlet.http.HttpServletResponse;
import java.time.Duration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Component;

/**
 * HTTP 边缘 Cookie 写入器，集中保持 HttpOnly、Secure 与 SameSite 策略。
 */
@Component
public class SessionCookieWriter {

    private final IdentityProperties properties;

    public SessionCookieWriter(IdentityProperties properties) {
        this.properties = properties;
    }

    /**
     * 写入浏览器会话 Cookie。
     */
    public void write(HttpServletResponse response, IssuedSession issuedSession, boolean rememberMe) {
        Duration maxAge = rememberMe
                ? Duration.between(java.time.Instant.now(), issuedSession.expiresAt())
                : Duration.ofSeconds(-1);
        ResponseCookie cookie = base(issuedSession.token()).maxAge(maxAge).build();
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
    }

    /**
     * 删除浏览器会话 Cookie。
     */
    public void clear(HttpServletResponse response) {
        response.addHeader(HttpHeaders.SET_COOKIE, base("").maxAge(Duration.ZERO).build().toString());
    }

    private ResponseCookie.ResponseCookieBuilder base(String value) {
        return ResponseCookie.from(properties.session().cookieName(), value)
                .httpOnly(true)
                .secure(properties.session().secureCookie())
                .sameSite(properties.session().sameSite())
                .path(properties.session().path());
    }
}
