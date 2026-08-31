package com.luenthai.tos.identity.common.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.Banner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Configuration;

/**
 * 验证本地 .env 在常见 IDE/Maven 工作目录下的加载和覆盖顺序。
 */
class LocalEnvironmentConfigTest {

    private static final String DATABASE_PASSWORD_ENVIRONMENT_VARIABLE = "TOS_IDENTITY_DB_PASSWORD";
    private static final String DISPLAY_NAME_ENVIRONMENT_VARIABLE = "TOS_IDENTITY_BOOTSTRAP_DISPLAY_NAME";
    private static final String VERIFICATION_SECRET_ENVIRONMENT_VARIABLE = "TOS_IDENTITY_VERIFICATION_SECRET";
    private static final String LEGACY_VERIFICATION_SECRET_ENVIRONMENT_VARIABLE =
            "TOS_IDENTITY_VERIFICATION_HMAC_SECRET";
    private static final String DATABASE_PASSWORD_PROPERTY = "spring.datasource.password";
    private static final String DISPLAY_NAME_PROPERTY = "identity.bootstrap.display-name";
    private static final String VERIFICATION_SECRET_PROPERTY = "identity.verification.hmac-secret";
    private static final String HELPER_INTROSPECTION_SECRET_ENVIRONMENT_VARIABLE =
            "TOS_IDENTITY_HELPER_INTROSPECTION_SECRET";

    @TempDir
    Path temporaryDirectory;

    @Test
    void loadsUtf8ModuleEnvironmentFromModuleWorkingDirectory() throws Exception {
        Path moduleDirectory = Files.createDirectories(temporaryDirectory.resolve("tms-identity-service"));
        writeEnvironmentFile(moduleDirectory.resolve(".env"), "module-file-password", "本地开发管理员");

        runProbe(
                moduleDirectory,
                Map.of(),
                DATABASE_PASSWORD_PROPERTY, "module-file-password",
                DISPLAY_NAME_PROPERTY, "本地开发管理员"
        );
    }

    @Test
    void moduleEnvironmentWinsWhenStartedFromRepositoryRoot() throws Exception {
        Path moduleDirectory = Files.createDirectories(temporaryDirectory.resolve("tms-identity-service"));
        writeEnvironmentFile(temporaryDirectory.resolve(".env"), "repository-file-password", "仓库根管理员");
        writeEnvironmentFile(moduleDirectory.resolve(".env"), "module-file-password", "模块管理员");

        runProbe(
                temporaryDirectory,
                Map.of(),
                DATABASE_PASSWORD_PROPERTY, "module-file-password",
                DISPLAY_NAME_PROPERTY, "模块管理员"
        );
    }

    @Test
    void operatingSystemEnvironmentWinsOverLocalEnvironmentFile() throws Exception {
        Path moduleDirectory = Files.createDirectories(temporaryDirectory.resolve("tms-identity-service"));
        writeEnvironmentFile(moduleDirectory.resolve(".env"), "module-file-password", "模块管理员");

        runProbe(
                temporaryDirectory,
                Map.of(DATABASE_PASSWORD_ENVIRONMENT_VARIABLE, "system-environment-password"),
                DATABASE_PASSWORD_PROPERTY, "system-environment-password"
        );
    }

    @Test
    void missingLocalEnvironmentFileRemainsOptional() throws Exception {
        runProbe(temporaryDirectory, Map.of(), DATABASE_PASSWORD_PROPERTY, "");
    }

    @Test
    void missingEnvironmentKeepsConnectionsOnTheControlledLocalStack() throws Exception {
        runProbe(
                temporaryDirectory,
                Map.of(),
                "spring.datasource.url",
                "jdbc:mysql://127.0.0.1:3307/tos_identity?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&useSSL=false&allowPublicKeyRetrieval=true",
                "spring.datasource.username", "tos_identity_app",
                "spring.data.redis.url", "redis://127.0.0.1:6380/5",
                "server.address", "127.0.0.1"
        );
    }

    @Test
    void mapsInsightEnvironmentOverLiteralApplicationDefaults() throws Exception {
        Path moduleDirectory = Files.createDirectories(temporaryDirectory.resolve("tms-identity-service"));
        Files.writeString(
                moduleDirectory.resolve(".env"),
                "TOS_INSIGHT_DATASOURCE_URL=jdbc:mysql://127.0.0.1:3307/tos_test" + System.lineSeparator()
                        + "TOS_INSIGHT_DATASOURCE_USERNAME=insight_reader" + System.lineSeparator()
                        + "TOS_INSIGHT_DATASOURCE_PASSWORD=test-only-insight-secret" + System.lineSeparator()
                        + "TOS_INSIGHT_DATASOURCE_TENANTISOLATIONENABLED=false" + System.lineSeparator(),
                StandardCharsets.UTF_8
        );

        runProbe(
                moduleDirectory,
                Map.of(),
                "tos.insight.datasource.url", "jdbc:mysql://127.0.0.1:3307/tos_test",
                "tos.insight.datasource.username", "insight_reader",
                "tos.insight.datasource.password", "test-only-insight-secret",
                "tos.insight.datasource.tenant-isolation-enabled", "false"
        );
    }

    @Test
    void legacyVerificationSecretIsUsedOnlyAsFallback() throws Exception {
        Path moduleDirectory = Files.createDirectories(temporaryDirectory.resolve("tms-identity-service"));
        Files.writeString(
                moduleDirectory.resolve(".env"),
                LEGACY_VERIFICATION_SECRET_ENVIRONMENT_VARIABLE + "=legacy-verification-secret"
                        + System.lineSeparator(),
                StandardCharsets.UTF_8
        );

        runProbe(
                moduleDirectory,
                Map.of(),
                VERIFICATION_SECRET_PROPERTY, "legacy-verification-secret"
        );
    }

    @Test
    void preferredVerificationSecretWinsOverLegacyFallback() throws Exception {
        Path moduleDirectory = Files.createDirectories(temporaryDirectory.resolve("tms-identity-service"));
        Files.writeString(
                moduleDirectory.resolve(".env"),
                LEGACY_VERIFICATION_SECRET_ENVIRONMENT_VARIABLE + "=legacy-verification-secret"
                        + System.lineSeparator()
                        + VERIFICATION_SECRET_ENVIRONMENT_VARIABLE + "=preferred-verification-secret"
                        + System.lineSeparator(),
                StandardCharsets.UTF_8
        );

        runProbe(
                moduleDirectory,
                Map.of(),
                VERIFICATION_SECRET_PROPERTY, "preferred-verification-secret"
        );
    }

    @Test
    void directIdeStartupLoadsConfiguredPrivateDevelopmentSmtp() throws Exception {
        Path moduleDirectory = Files.createDirectories(temporaryDirectory.resolve("tms-identity-service"));
        Path mailConfiguration = temporaryDirectory.resolve("private-mail.yml");
        Files.writeString(
                mailConfiguration,
                "email:\n"
                        + "  send-email: developer@qq.com\n"
                        + "  auth-code: test-only-qq-authorization\n"
                        + "  smtp-host: smtp.qq.com\n"
                        + "  smtp-port: 465\n",
                StandardCharsets.UTF_8
        );
        Files.writeString(
                moduleDirectory.resolve(".env"),
                "TOS_IDENTITY_DEV_SMTP_CONFIG_PATH="
                        + mailConfiguration.toAbsolutePath().toString().replace('\\', '/')
                        + System.lineSeparator()
                        + "TOS_IDENTITY_ALLOW_INSECURE_LOOPBACK=true" + System.lineSeparator()
                        + "TOS_IDENTITY_BIND_ADDRESS=127.0.0.1" + System.lineSeparator()
                        + "TOS_IDENTITY_SMTP_HOST=127.0.0.1" + System.lineSeparator(),
                StandardCharsets.UTF_8
        );

        runProbe(
                moduleDirectory,
                Map.of(),
                "spring.mail.host", "smtp.qq.com",
                "spring.mail.port", "465",
                "spring.mail.username", "developer@qq.com",
                "spring.mail.properties.mail.smtp.ssl.enable", "true",
                "spring.mail.properties.mail.smtp.starttls.enable", "false",
                "identity.mail.from", "developer@qq.com"
        );
    }

    @Test
    void mapsExplicitSameOriginAndTrustedHttpDeploymentFlags() throws Exception {
        runProbe(
                temporaryDirectory,
                Map.of(
                        "TOS_IDENTITY_ALLOW_SAME_ORIGIN_CLOUD_DRIVE", "true",
                        "TOS_IDENTITY_ALLOW_INSECURE_TRUSTED_HTTP", "true"
                ),
                "identity.navigation.allow-same-origin-cloud-drive", "true",
                "identity.navigation.allow-insecure-trusted-http", "true"
        );
    }

    @Test
    void mapsDedicatedHelperIntrospectionSecretWithoutReusingGatewaySecret() throws Exception {
        runProbe(
                temporaryDirectory,
                Map.of(HELPER_INTROSPECTION_SECRET_ENVIRONMENT_VARIABLE, "dedicated-helper-secret-value"),
                "identity.device.introspection-secret", "dedicated-helper-secret-value"
        );
    }

    private void writeEnvironmentFile(Path path, String databasePassword, String displayName) throws IOException {
        Files.writeString(
                path,
                DATABASE_PASSWORD_ENVIRONMENT_VARIABLE + "=" + databasePassword + System.lineSeparator()
                        + DISPLAY_NAME_ENVIRONMENT_VARIABLE + "=" + displayName + System.lineSeparator(),
                StandardCharsets.UTF_8
        );
    }

    private void runProbe(Path workingDirectory, Map<String, String> environmentOverrides, String... expectations)
            throws Exception {
        String javaExecutable = Path.of(
                System.getProperty("java.home"),
                "bin",
                System.getProperty("os.name").toLowerCase().contains("win") ? "java.exe" : "java"
        ).toString();
        String testClasspath = System.getProperty(
                "surefire.test.class.path",
                System.getProperty("java.class.path")
        );

        List<String> command = new ArrayList<>();
        command.add(javaExecutable);
        command.add("-cp");
        command.add(testClasspath);
        command.add(ConfigurationProbe.class.getName());
        command.addAll(List.of(expectations));

        ProcessBuilder processBuilder = new ProcessBuilder(command)
                .directory(workingDirectory.toFile())
                .redirectErrorStream(true);
        Map<String, String> environment = processBuilder.environment();
        removeEnvironmentVariable(environment, DATABASE_PASSWORD_ENVIRONMENT_VARIABLE);
        removeEnvironmentVariable(environment, DISPLAY_NAME_ENVIRONMENT_VARIABLE);
        removeEnvironmentVariable(environment, VERIFICATION_SECRET_ENVIRONMENT_VARIABLE);
        removeEnvironmentVariable(environment, LEGACY_VERIFICATION_SECRET_ENVIRONMENT_VARIABLE);
        removeEnvironmentVariable(environment, HELPER_INTROSPECTION_SECRET_ENVIRONMENT_VARIABLE);
        removeEnvironmentVariable(environment, "TOS_IDENTITY_DB_URL");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_DB_USERNAME");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_REDIS_URL");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_BIND_ADDRESS");
        removeEnvironmentVariable(environment, "SERVER_ADDRESS");
        removeEnvironmentVariable(environment, "SPRING_DATASOURCE_URL");
        removeEnvironmentVariable(environment, "SPRING_DATASOURCE_USERNAME");
        removeEnvironmentVariable(environment, "SPRING_DATASOURCE_PASSWORD");
        removeEnvironmentVariable(environment, "SPRING_DATA_REDIS_URL");
        removeEnvironmentVariable(environment, "SPRING_CONFIG_IMPORT");
        removeEnvironmentVariable(environment, "SPRING_CONFIG_LOCATION");
        removeEnvironmentVariable(environment, "SPRING_CONFIG_ADDITIONAL_LOCATION");
        removeEnvironmentVariable(environment, "SPRING_CONFIG_NAME");
        removeEnvironmentVariable(environment, "SPRING_APPLICATION_JSON");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_DEV_SMTP_CONFIG_PATH");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_ALLOW_INSECURE_LOOPBACK");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_ALLOW_SAME_ORIGIN_CLOUD_DRIVE");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_ALLOW_INSECURE_TRUSTED_HTTP");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_SMTP_HOST");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_SMTP_PORT");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_SMTP_USERNAME");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_SMTP_PASSWORD");
        removeEnvironmentVariable(environment, "TOS_IDENTITY_MAIL_FROM");
        removeEnvironmentVariable(environment, "TOS_INSIGHT_DATASOURCE_URL");
        removeEnvironmentVariable(environment, "TOS_INSIGHT_DATASOURCE_USERNAME");
        removeEnvironmentVariable(environment, "TOS_INSIGHT_DATASOURCE_PASSWORD");
        removeEnvironmentVariable(environment, "TOS_INSIGHT_DATASOURCE_MAXIMUMPOOLSIZE");
        removeEnvironmentVariable(environment, "TOS_INSIGHT_DATASOURCE_MINIMUMIDLE");
        removeEnvironmentVariable(environment, "TOS_INSIGHT_DATASOURCE_TENANTISOLATIONENABLED");
        removeEnvironmentVariable(environment, "SPRING_MAIL_HOST");
        removeEnvironmentVariable(environment, "SPRING_MAIL_PORT");
        removeEnvironmentVariable(environment, "SPRING_MAIL_USERNAME");
        removeEnvironmentVariable(environment, "SPRING_MAIL_PASSWORD");
        environment.putAll(environmentOverrides);

        Process process = processBuilder.start();
        if (!process.waitFor(20, TimeUnit.SECONDS)) {
            process.destroy();
            if (!process.waitFor(2, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                process.waitFor(2, TimeUnit.SECONDS);
            }
            fail("本地配置加载探针在 20 秒内未结束");
        }

        String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEquals(0, process.exitValue(), () -> "本地配置加载探针失败：" + abbreviate(output));
    }

    private void removeEnvironmentVariable(Map<String, String> environment, String name) {
        new ArrayList<>(environment.keySet()).stream()
                .filter(candidate -> candidate.equalsIgnoreCase(name))
                .forEach(environment::remove);
    }

    private String abbreviate(String output) {
        int maximumLength = 4_000;
        return output.length() <= maximumLength ? output : output.substring(0, maximumLength) + "...";
    }

    /**
     * 在独立 JVM 中只解析配置，不扫描业务 Bean，也不建立数据库或 Redis 连接。
     */
    public static final class ConfigurationProbe {

        private ConfigurationProbe() {
        }

        public static void main(String[] arguments) {
            if (arguments.length == 0 || arguments.length % 2 != 0) {
                System.exit(64);
            }

            SpringApplication application = new SpringApplication(ProbeConfiguration.class);
            application.setBannerMode(Banner.Mode.OFF);
            application.setLogStartupInfo(false);
            application.setRegisterShutdownHook(false);
            application.setWebApplicationType(WebApplicationType.NONE);

            int exitCode = 0;
            try (ConfigurableApplicationContext context = application.run("--logging.level.root=OFF")) {
                for (int index = 0; index < arguments.length; index += 2) {
                    String actualValue = context.getEnvironment().getProperty(arguments[index]);
                    if (!Objects.equals(arguments[index + 1], actualValue)) {
                        exitCode = 2;
                    }
                }
            } catch (RuntimeException ignored) {
                exitCode = 3;
            }
            System.exit(exitCode);
        }
    }

    @Configuration(proxyBeanMethods = false)
    static class ProbeConfiguration {
    }
}
