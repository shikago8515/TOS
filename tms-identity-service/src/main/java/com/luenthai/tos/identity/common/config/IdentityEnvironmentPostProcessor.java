package com.luenthai.tos.identity.common.config;

import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.env.EnvironmentPostProcessor;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.MutablePropertySources;
import org.springframework.core.env.StandardEnvironment;

/**
 * 将现有 TOS 私有环境键映射为 Spring 字面量配置的运行时覆盖。
 *
 * <p>{@code application.yml} 只保存明确字面量，不使用占位表达式；部署与 Git 忽略的
 * {@code .env} 仍可通过这里覆盖敏感值，且不会被记录到日志。</p>
 */
public final class IdentityEnvironmentPostProcessor implements EnvironmentPostProcessor, Ordered {

    private static final String PROPERTY_SOURCE_NAME = "tosIdentityEnvironmentOverrides";
    private static final Map<String, String> PROPERTY_MAPPINGS = mappings();

    @Override
    public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
        Map<String, Object> overrides = new LinkedHashMap<>();
        PROPERTY_MAPPINGS.forEach((source, target) -> copy(environment, overrides, source, target));
        copy(environment, overrides, "TOS_IDENTITY_SECURE_COOKIE", "server.servlet.session.cookie.secure");
        copyVerificationSecret(environment, overrides);
        if (overrides.isEmpty()) {
            return;
        }

        MapPropertySource propertySource = new MapPropertySource(PROPERTY_SOURCE_NAME, overrides);
        MutablePropertySources propertySources = environment.getPropertySources();
        if (propertySources.contains(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME)) {
            // 命令行参数、JVM 属性和标准 SPRING_* 环境变量保持更高优先级。
            propertySources.addAfter(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME, propertySource);
        } else if (propertySources.contains(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME)) {
            propertySources.addAfter(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME, propertySource);
        } else {
            propertySources.addFirst(propertySource);
        }
    }

    @Override
    public int getOrder() {
        // 晚于 Config Data，才能读取 application.yml 导入的 Git 忽略 .env；早于开发 QQ SMTP 专用覆盖。
        return Ordered.LOWEST_PRECEDENCE - 10;
    }

    private void copy(
            ConfigurableEnvironment environment,
            Map<String, Object> overrides,
            String source,
            String target
    ) {
        String value = environment.getProperty(source);
        if (value != null) {
            overrides.put(target, value);
        }
    }

    private void copyVerificationSecret(ConfigurableEnvironment environment, Map<String, Object> overrides) {
        String preferred = environment.getProperty("TOS_IDENTITY_VERIFICATION_SECRET");
        String legacy = environment.getProperty("TOS_IDENTITY_VERIFICATION_HMAC_SECRET");
        if (preferred != null) {
            overrides.put("identity.verification.hmac-secret", preferred);
        } else if (legacy != null) {
            overrides.put("identity.verification.hmac-secret", legacy);
        }
    }

    private static Map<String, String> mappings() {
        Map<String, String> mappings = new LinkedHashMap<>();
        mappings.put("TOS_IDENTITY_BIND_ADDRESS", "server.address");
        mappings.put("TOS_IDENTITY_PORT", "server.port");
        mappings.put("TOS_IDENTITY_DB_URL", "spring.datasource.url");
        mappings.put("TOS_IDENTITY_DB_USERNAME", "spring.datasource.username");
        mappings.put("TOS_IDENTITY_DB_PASSWORD", "spring.datasource.password");
        mappings.put("TOS_IDENTITY_DB_POOL_SIZE", "spring.datasource.hikari.maximum-pool-size");
        mappings.put("TOS_IDENTITY_DB_MIN_IDLE", "spring.datasource.hikari.minimum-idle");
        mappings.put("TOS_IDENTITY_REDIS_URL", "spring.data.redis.url");
        mappings.put("TOS_IDENTITY_SMTP_HOST", "spring.mail.host");
        mappings.put("TOS_IDENTITY_SMTP_PORT", "spring.mail.port");
        mappings.put("TOS_IDENTITY_SMTP_USERNAME", "spring.mail.username");
        mappings.put("TOS_IDENTITY_SMTP_PASSWORD", "spring.mail.password");
        mappings.put("TOS_IDENTITY_SMTP_PROTOCOL", "spring.mail.protocol");
        mappings.put("TOS_IDENTITY_SMTP_AUTH", "spring.mail.properties.mail.smtp.auth");
        mappings.put("TOS_IDENTITY_SMTP_STARTTLS", "spring.mail.properties.mail.smtp.starttls.enable");
        mappings.put("TOS_IDENTITY_SMTP_STARTTLS_REQUIRED", "spring.mail.properties.mail.smtp.starttls.required");
        mappings.put("TOS_IDENTITY_SMTP_SSL", "spring.mail.properties.mail.smtp.ssl.enable");
        mappings.put("TOS_IDENTITY_SMTP_SSL_PROTOCOLS", "spring.mail.properties.mail.smtp.ssl.protocols");
        mappings.put("TOS_IDENTITY_SESSION_COOKIE_NAME", "identity.session.cookie-name");
        mappings.put("TOS_IDENTITY_SECURE_COOKIE", "identity.session.secure-cookie");
        mappings.put("TOS_IDENTITY_CANDIDATE_SAFE_MODE", "identity.candidate-safe-mode");
        mappings.put("TOS_IDENTITY_OIDC_ENABLED", "identity.oidc.enabled");
        mappings.put("TOS_IDENTITY_OIDC_REGISTRATION_ID", "identity.oidc.registration-id");
        mappings.put("TOS_IDENTITY_OIDC_PROVIDER_LABEL", "identity.oidc.provider-label");
        mappings.put("TOS_IDENTITY_OIDC_ISSUER_URI", "identity.oidc.issuer-uri");
        mappings.put("TOS_IDENTITY_OIDC_CLIENT_ID", "identity.oidc.client-id");
        mappings.put("TOS_IDENTITY_OIDC_CLIENT_SECRET", "identity.oidc.client-secret");
        mappings.put("TOS_IDENTITY_OIDC_SCOPES", "identity.oidc.scopes");
        mappings.put("TOS_IDENTITY_OIDC_EMAIL_CLAIM", "identity.oidc.email-claim");
        mappings.put("TOS_IDENTITY_OIDC_ALLOWED_EMAIL_DOMAINS", "identity.oidc.allowed-email-domains");
        mappings.put("TOS_IDENTITY_SESSION_TTL", "identity.session.ttl");
        mappings.put("TOS_IDENTITY_REMEMBER_TTL", "identity.session.remember-ttl");
        mappings.put("TOS_IDENTITY_LOGIN_RATE_WINDOW", "identity.login.rate-window");
        mappings.put("TOS_IDENTITY_LOGIN_IP_MAX_REQUESTS", "identity.login.ip-maximum-requests");
        mappings.put("TOS_IDENTITY_LOGIN_IDENTIFIER_MAX_REQUESTS", "identity.login.identifier-maximum-requests");
        mappings.put("TOS_IDENTITY_CORS_ALLOWED_ORIGINS", "identity.cors.allowed-origins");
        mappings.put("TOS_IDENTITY_BOOTSTRAP_USERNAME", "identity.bootstrap.username");
        mappings.put("TOS_IDENTITY_BOOTSTRAP_EMAIL", "identity.bootstrap.email");
        mappings.put("TOS_IDENTITY_BOOTSTRAP_PASSWORD", "identity.bootstrap.password");
        mappings.put("TOS_IDENTITY_BOOTSTRAP_DISPLAY_NAME", "identity.bootstrap.display-name");
        mappings.put("TOS_IDENTITY_GATEWAY_SECRET", "identity.gateway.secret");
        mappings.put(
                "TOS_IDENTITY_HELPER_INTROSPECTION_SECRET",
                "identity.device.introspection-secret"
        );
        mappings.put(
                "TOS_IDENTITY_DEVICE_CHALLENGE_HISTORY_RETENTION",
                "identity.device.challenge-history-retention"
        );
        mappings.put(
                "TOS_IDENTITY_HELPER_TOKEN_HISTORY_RETENTION",
                "identity.device.helper-token-history-retention"
        );
        mappings.put("TOS_IDENTITY_DEVICE_CLEANUP_BATCH_SIZE", "identity.device.cleanup-batch-size");
        mappings.put("TOS_IDENTITY_PORTAL_URL", "identity.navigation.portal-url");
        mappings.put("TOS_IDENTITY_CLOUD_DRIVE_URL", "identity.navigation.cloud-drive-url");
        mappings.put("TOS_IDENTITY_ALLOW_INSECURE_LOOPBACK", "identity.navigation.allow-insecure-loopback");
        mappings.put(
                "TOS_IDENTITY_ALLOW_SAME_ORIGIN_CLOUD_DRIVE",
                "identity.navigation.allow-same-origin-cloud-drive"
        );
        mappings.put(
                "TOS_IDENTITY_ALLOW_INSECURE_TRUSTED_HTTP",
                "identity.navigation.allow-insecure-trusted-http"
        );
        mappings.put("TOS_IDENTITY_CLOUD_SSO_SECRET", "identity.cloud-drive-sso.secret");
        mappings.put("TOS_IDENTITY_CLOUD_SSO_TICKET_TTL", "identity.cloud-drive-sso.ticket-ttl");
        mappings.put("TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET", "identity.notification-ingress.secret");
        mappings.put("TOS_IDENTITY_MINIO_ENDPOINT", "identity.profile-avatar.endpoint");
        mappings.put("TOS_IDENTITY_MINIO_ACCESS_KEY", "identity.profile-avatar.access-key");
        mappings.put("TOS_IDENTITY_MINIO_SECRET_KEY", "identity.profile-avatar.secret-key");
        mappings.put("TOS_IDENTITY_MINIO_AVATAR_BUCKET", "identity.profile-avatar.bucket");
        mappings.put("TOS_IDENTITY_AVATAR_MAX_BYTES", "identity.profile-avatar.maximum-bytes");
        mappings.put("TOS_IDENTITY_MINIO_CREATE_BUCKET", "identity.profile-avatar.create-bucket");
        mappings.put("TOS_IDENTITY_PUBLIC_REGISTRATION_ENABLED", "identity.registration.enabled");
        mappings.put("TOS_IDENTITY_VERIFICATION_IP_RATE_WINDOW", "identity.verification.ip-rate-window");
        mappings.put("TOS_IDENTITY_VERIFICATION_IP_MAX_REQUESTS", "identity.verification.ip-maximum-requests");
        mappings.put("TOS_IDENTITY_VERIFICATION_GLOBAL_RATE_WINDOW", "identity.verification.global-rate-window");
        mappings.put("TOS_IDENTITY_VERIFICATION_GLOBAL_MAX_REQUESTS", "identity.verification.global-maximum-requests");
        mappings.put("TOS_IDENTITY_MAIL_FROM", "identity.mail.from");
        mappings.put("TOS_IDENTITY_MAIL_SUBJECT_PREFIX", "identity.mail.subject-prefix");
        mappings.put("TOS_INSIGHT_DATASOURCE_URL", "tos.insight.datasource.url");
        mappings.put("TOS_INSIGHT_DATASOURCE_USERNAME", "tos.insight.datasource.username");
        mappings.put("TOS_INSIGHT_DATASOURCE_PASSWORD", "tos.insight.datasource.password");
        mappings.put("TOS_INSIGHT_DATASOURCE_MAXIMUMPOOLSIZE", "tos.insight.datasource.maximum-pool-size");
        mappings.put("TOS_INSIGHT_DATASOURCE_MINIMUMIDLE", "tos.insight.datasource.minimum-idle");
        mappings.put(
                "TOS_INSIGHT_DATASOURCE_TENANTISOLATIONENABLED",
                "tos.insight.datasource.tenant-isolation-enabled"
        );
        return Map.copyOf(mappings);
    }
}
