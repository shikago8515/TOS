package com.luenthai.tos.identity.common.config;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.env.EnvironmentPostProcessor;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;

/**
 * 为直接从 IDE 启动的本地身份服务安全加载受控 QQ SMTP 配置。
 *
 * <p>该处理器只读取开发配置中的四个 email.* 标量，并且只允许 loopback 开发模式、
 * smtp.qq.com:465 与 QQ 邮箱。生产环境继续使用部署平台注入的 TOS_IDENTITY_SMTP_*。</p>
 */
public final class DevelopmentSmtpEnvironmentPostProcessor implements EnvironmentPostProcessor, Ordered {

    static final String CONFIG_PATH_PROPERTY = "TOS_IDENTITY_DEV_SMTP_CONFIG_PATH";
    private static final String PROPERTY_SOURCE_NAME = "tosDevelopmentSmtp";
    private static final Pattern QQ_EMAIL = Pattern.compile("^[^@\\s]+@qq\\.com$", Pattern.CASE_INSENSITIVE);
    private static final Pattern PLACEHOLDER = Pattern.compile(
            "^(?:replace|change|example|placeholder|password|auth-code)",
            Pattern.CASE_INSENSITIVE
    );

    @Override
    public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
        String configuredPath = environment.getProperty(CONFIG_PATH_PROPERTY);
        if (configuredPath == null || configuredPath.isBlank()) {
            return;
        }
        requireLocalDevelopmentBoundary(environment);

        Path path;
        try {
            path = Path.of(configuredPath.trim()).toAbsolutePath().normalize();
        } catch (RuntimeException exception) {
            throw invalidConfiguration();
        }
        if (!Files.isRegularFile(path)) {
            throw invalidConfiguration();
        }

        List<PropertySource<?>> sources;
        try {
            sources = new YamlPropertySourceLoader().load(
                    "tosDevelopmentSmtpSource",
                    new FileSystemResource(path)
            );
        } catch (IOException | RuntimeException exception) {
            throw invalidConfiguration();
        }

        String host = required(sources, "email.smtp-host").toLowerCase(Locale.ROOT);
        String port = required(sources, "email.smtp-port");
        String username = required(sources, "email.send-email").toLowerCase(Locale.ROOT);
        String authorizationCode = required(sources, "email.auth-code");
        if (!"smtp.qq.com".equals(host)
                || !"465".equals(port)
                || !QQ_EMAIL.matcher(username).matches()
                || PLACEHOLDER.matcher(authorizationCode).find()) {
            throw invalidConfiguration();
        }

        Map<String, Object> mail = new LinkedHashMap<>();
        mail.put("spring.mail.host", host);
        mail.put("spring.mail.port", 465);
        mail.put("spring.mail.username", username);
        mail.put("spring.mail.password", authorizationCode);
        mail.put("spring.mail.protocol", "smtp");
        mail.put("spring.mail.properties.mail.smtp.auth", true);
        mail.put("spring.mail.properties.mail.smtp.starttls.enable", false);
        mail.put("spring.mail.properties.mail.smtp.starttls.required", false);
        mail.put("spring.mail.properties.mail.smtp.ssl.enable", true);
        mail.put("spring.mail.properties.mail.smtp.ssl.protocols", "TLSv1.2");
        mail.put("identity.mail.from", username);
        mail.put("identity.mail.subject-prefix", "[TOS DEV]");
        environment.getPropertySources().addFirst(new MapPropertySource(PROPERTY_SOURCE_NAME, mail));
    }

    @Override
    public int getOrder() {
        // 必须晚于 Spring Config Data，才能读取 application.yml 导入的 ignored .env。
        return Ordered.LOWEST_PRECEDENCE;
    }

    private void requireLocalDevelopmentBoundary(ConfigurableEnvironment environment) {
        boolean allowInsecureLoopback = environment.getProperty(
                "TOS_IDENTITY_ALLOW_INSECURE_LOOPBACK",
                Boolean.class,
                false
        );
        String bindAddress = environment.getProperty("TOS_IDENTITY_BIND_ADDRESS", "127.0.0.1");
        String currentMailHost = environment.getProperty("TOS_IDENTITY_SMTP_HOST", "");
        if (!allowInsecureLoopback
                || !isLoopback(bindAddress)
                || (!currentMailHost.isBlank() && !isLoopback(currentMailHost))) {
            throw invalidConfiguration();
        }
    }

    private boolean isLoopback(String value) {
        return "127.0.0.1".equalsIgnoreCase(value)
                || "localhost".equalsIgnoreCase(value)
                || "::1".equalsIgnoreCase(value);
    }

    private String required(List<PropertySource<?>> sources, String propertyName) {
        for (PropertySource<?> source : sources) {
            Object value = source.getProperty(propertyName);
            if (value != null && !value.toString().isBlank()) {
                return value.toString().trim();
            }
        }
        throw invalidConfiguration();
    }

    private IllegalStateException invalidConfiguration() {
        // 不附带底层异常、路径或属性值，避免授权码进入启动日志。
        return new IllegalStateException("开发 SMTP 配置无效或不符合本地安全边界");
    }
}
