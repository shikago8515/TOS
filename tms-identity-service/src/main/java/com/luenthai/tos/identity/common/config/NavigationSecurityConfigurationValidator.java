package com.luenthai.tos.identity.common.config;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.IDN;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.stereotype.Component;

/**
 * 启动期导航安全校验；默认隔离 Cloudreve origin，仅允许显式受控的同源 SSO 反向代理。
 */
@Component
public class NavigationSecurityConfigurationValidator implements InitializingBean {

    private static final String PRODUCTION_SESSION_COOKIE_NAME = "__Host-TOS_SESSION";

    private final IdentityProperties properties;

    public NavigationSecurityConfigurationValidator(IdentityProperties properties) {
        this.properties = properties;
    }

    /**
     * 校验绝对 URL、传输协议以及同源 Cloudreve 的显式部署开关。
     */
    @Override
    public void afterPropertiesSet() {
        URI portal = absoluteHttpUri(properties.navigation().portalUrl(), "TOS_IDENTITY_PORTAL_URL");
        URI cloudDrive = absoluteHttpUri(
                properties.navigation().cloudDriveUrl(), "TOS_IDENTITY_CLOUD_DRIVE_URL"
        );
        boolean sameHostname = normalizeHostname(portal.getHost())
                .equals(normalizeHostname(cloudDrive.getHost()));
        boolean sameOrigin = originKey(portal).equals(originKey(cloudDrive));
        if (sameHostname && !properties.navigation().allowSameOriginCloudDrive()) {
            throw invalid("Cloudreve 与 TOS 共享 Cookie hostname 时必须显式启用受控反向代理模式");
        }
        if (properties.navigation().allowSameOriginCloudDrive() && !sameOrigin) {
            throw invalid("受控同源 Cloudreve 必须与 TOS 使用完全相同的 scheme、hostname 和 port");
        }
        if (sameOrigin) {
            requireIntegratedCloudDrivePath(cloudDrive);
        }
        boolean loopbackDevelopment = !properties.session().secureCookie()
                && properties.navigation().allowInsecureLoopback()
                && isLoopback(portal.getHost())
                && isLoopback(cloudDrive.getHost());
        boolean trustedHttpDeployment = !properties.session().secureCookie()
                && properties.navigation().allowInsecureTrustedHttp()
                && sameOrigin
                && "http".equalsIgnoreCase(portal.getScheme())
                && "http".equalsIgnoreCase(cloudDrive.getScheme());
        if (!properties.session().secureCookie() && !loopbackDevelopment && !trustedHttpDeployment) {
            throw invalid("非 loopback 或受信 HTTP 过渡模式必须启用 Secure Cookie");
        }
        if (!loopbackDevelopment && !trustedHttpDeployment) {
            requireProductionSessionCookie();
            requireHttps(portal, "TOS_IDENTITY_PORTAL_URL");
            requireHttps(cloudDrive, "TOS_IDENTITY_CLOUD_DRIVE_URL");
            rejectCloudDriveCorsOrigin(portal, cloudDrive);
            return;
        }
        requireDevelopmentSessionCookie();
        requireHttpOrHttps(portal, "TOS_IDENTITY_PORTAL_URL");
        requireHttpOrHttps(cloudDrive, "TOS_IDENTITY_CLOUD_DRIVE_URL");
        rejectCloudDriveCorsOrigin(portal, cloudDrive);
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
                    || uri.getUserInfo() != null
                    || uri.getQuery() != null
                    || uri.getFragment() != null) {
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

    private void requireIntegratedCloudDrivePath(URI cloudDrive) {
        String path = cloudDrive.getPath() == null ? "" : cloudDrive.getPath();
        if (!("/tos/cloudreve".equals(path) || path.startsWith("/tos/cloudreve/"))) {
            throw invalid("同源 Cloudreve 必须部署在 /tos/cloudreve/ 路径下");
        }
    }

    private void rejectCloudDriveCorsOrigin(URI portal, URI cloudDrive) {
        if (originKey(portal).equals(originKey(cloudDrive))) {
            return;
        }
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
