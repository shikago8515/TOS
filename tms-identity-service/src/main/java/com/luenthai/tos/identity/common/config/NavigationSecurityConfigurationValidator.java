package com.luenthai.tos.identity.common.config;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.IDN;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.stereotype.Component;

/**
 * 启动期导航安全校验，确保正式 Cloudreve 与 TOS 浏览器会话处于不同主机边界。
 */
@Component
public class NavigationSecurityConfigurationValidator implements InitializingBean {

    private static final String PRODUCTION_SESSION_COOKIE_NAME = "__Host-TOS_SESSION";

    private final IdentityProperties properties;

    public NavigationSecurityConfigurationValidator(IdentityProperties properties) {
        this.properties = properties;
    }

    /**
     * 校验绝对 URL、传输协议和正式环境独立 hostname，不尝试用代理过滤替代同源隔离。
     */
    @Override
    public void afterPropertiesSet() {
        URI portal = absoluteHttpUri(properties.navigation().portalUrl(), "TOS_IDENTITY_PORTAL_URL");
        URI cloudDrive = absoluteHttpUri(
                properties.navigation().cloudDriveUrl(), "TOS_IDENTITY_CLOUD_DRIVE_URL"
        );
        if (normalizeHostname(portal.getHost()).equals(normalizeHostname(cloudDrive.getHost()))) {
            throw invalid("Cloudreve 必须始终使用与 TOS 不同的 hostname");
        }
        boolean loopbackDevelopment = !properties.session().secureCookie()
                && properties.navigation().allowInsecureLoopback()
                && isLoopback(portal.getHost())
                && isLoopback(cloudDrive.getHost());
        if (!properties.session().secureCookie() && !loopbackDevelopment) {
            throw invalid("非 loopback 开发模式必须启用 Secure Cookie");
        }
        if (!loopbackDevelopment) {
            requireProductionSessionCookie();
            requireHttps(portal, "TOS_IDENTITY_PORTAL_URL");
            requireHttps(cloudDrive, "TOS_IDENTITY_CLOUD_DRIVE_URL");
            rejectCloudDriveCorsOrigin(cloudDrive);
            return;
        }
        requireDevelopmentSessionCookie();
        requireHttpOrHttps(portal, "TOS_IDENTITY_PORTAL_URL");
        requireHttpOrHttps(cloudDrive, "TOS_IDENTITY_CLOUD_DRIVE_URL");
        rejectCloudDriveCorsOrigin(cloudDrive);
    }

    private void requireProductionSessionCookie() {
        if (!PRODUCTION_SESSION_COOKIE_NAME.equals(properties.session().cookieName())
                || !"/".equals(properties.session().path())) {
            throw invalid("生产会话 Cookie 必须为 __Host-TOS_SESSION 且 Path=/");
        }
    }

    private void requireDevelopmentSessionCookie() {
        String cookieName = properties.session().cookieName();
        if (cookieName == null || cookieName.isBlank() || cookieName.startsWith("__Host-")) {
            throw invalid("非 Secure 的 loopback 开发模式必须显式使用非 __Host- 的开发 Cookie 名");
        }
    }

    private URI absoluteHttpUri(String value, String key) {
        try {
            URI uri = new URI(value == null ? "" : value.trim());
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if (!uri.isAbsolute() || uri.getHost() == null || uri.getHost().isBlank()
                    || !("http".equals(scheme) || "https".equals(scheme))
                    || uri.getUserInfo() != null) {
                throw invalid(key + " 必须是无用户信息的绝对 HTTP(S) URL");
            }
            return uri;
        } catch (URISyntaxException exception) {
            throw invalid(key + " 不是合法 URL");
        }
    }

    private void requireHttps(URI uri, String key) {
        if (!"https".equalsIgnoreCase(uri.getScheme())) {
            throw invalid(key + " 在 Secure Cookie 模式下必须使用 HTTPS");
        }
    }

    private void requireHttpOrHttps(URI uri, String key) {
        if (!("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))) {
            throw invalid(key + " 必须使用 HTTP(S)");
        }
    }

    private boolean isLoopback(String host) {
        String normalized = normalizeHostname(host);
        return "localhost".equals(normalized)
                || "127.0.0.1".equals(normalized)
                || "::1".equals(normalized)
                || "[::1]".equals(normalized);
    }

    private String normalizeHostname(String host) {
        String normalized = host.toLowerCase(Locale.ROOT);
        while (normalized.endsWith(".")) {
            normalized = normalized.substring(0, normalized.length() - 1);
        }
        if (normalized.contains(":")) {
            return normalized;
        }
        return IDN.toASCII(normalized, IDN.USE_STD3_ASCII_RULES).toLowerCase(Locale.ROOT);
    }

    private void rejectCloudDriveCorsOrigin(URI cloudDrive) {
        List<String> allowedOrigins = properties.cors().allowedOrigins() == null
                ? List.of()
                : properties.cors().allowedOrigins();
        String cloudOrigin = originKey(cloudDrive);
        for (String allowedOrigin : allowedOrigins) {
            URI candidate = absoluteHttpUri(allowedOrigin, "TOS_IDENTITY_CORS_ALLOWED_ORIGINS");
            if (cloudOrigin.equals(originKey(candidate))) {
                throw invalid("CORS allowlist 不得包含 Cloudreve origin");
            }
        }
    }

    private String originKey(URI uri) {
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        int port = uri.getPort();
        if (port < 0) {
            port = "https".equals(scheme) ? 443 : 80;
        }
        return scheme + "://" + normalizeHostname(uri.getHost()) + ":" + port;
    }

    private IllegalStateException invalid(String detail) {
        return new IllegalStateException("导航安全配置无效：" + detail);
    }
}
