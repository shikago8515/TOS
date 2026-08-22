package com.luenthai.tos.identity.common.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.SpringApplication;
import org.springframework.mock.env.MockEnvironment;

/**
 * IDE 直启开发 SMTP 配置的白名单与脱敏测试。
 */
class DevelopmentSmtpEnvironmentPostProcessorTest {

    private static final String AUTHORIZATION_CODE = "test-only-qq-authorization";

    @TempDir
    Path temporaryDirectory;

    @Test
    void appliesOnlyTheWhitelistedQqSmtpProperties() throws Exception {
        Path configuration = writeConfiguration("smtp.qq.com", "465");
        MockEnvironment environment = localEnvironment(configuration);

        new DevelopmentSmtpEnvironmentPostProcessor().postProcessEnvironment(
                environment,
                new SpringApplication(Object.class)
        );

        assertEquals("smtp.qq.com", environment.getProperty("spring.mail.host"));
        assertEquals("465", environment.getProperty("spring.mail.port"));
        assertEquals("developer@qq.com", environment.getProperty("spring.mail.username"));
        assertEquals(AUTHORIZATION_CODE, environment.getProperty("spring.mail.password"));
        assertEquals("true", environment.getProperty("spring.mail.properties.mail.smtp.ssl.enable"));
        assertEquals("false", environment.getProperty("spring.mail.properties.mail.smtp.starttls.enable"));
        assertEquals("developer@qq.com", environment.getProperty("identity.mail.from"));
        assertFalse(environment.containsProperty("server.port"));
    }

    @Test
    void rejectsNonQqSmtpWithoutLeakingAuthorizationCodeOrPath() throws Exception {
        Path configuration = writeConfiguration("mail.example.test", "465");
        MockEnvironment environment = localEnvironment(configuration);

        IllegalStateException exception = assertThrows(
                IllegalStateException.class,
                () -> new DevelopmentSmtpEnvironmentPostProcessor().postProcessEnvironment(
                        environment,
                        new SpringApplication(Object.class)
                )
        );

        assertFalse(exception.getMessage().contains(AUTHORIZATION_CODE));
        assertFalse(exception.getMessage().contains(configuration.toString()));
    }

    @Test
    void rejectsDevelopmentSourceOutsideLoopbackMode() throws Exception {
        Path configuration = writeConfiguration("smtp.qq.com", "465");
        MockEnvironment environment = localEnvironment(configuration)
                .withProperty("TOS_IDENTITY_ALLOW_INSECURE_LOOPBACK", "false");

        assertThrows(
                IllegalStateException.class,
                () -> new DevelopmentSmtpEnvironmentPostProcessor().postProcessEnvironment(
                        environment,
                        new SpringApplication(Object.class)
                )
        );
    }

    private MockEnvironment localEnvironment(Path configuration) {
        return new MockEnvironment()
                .withProperty(DevelopmentSmtpEnvironmentPostProcessor.CONFIG_PATH_PROPERTY, configuration.toString())
                .withProperty("TOS_IDENTITY_ALLOW_INSECURE_LOOPBACK", "true")
                .withProperty("TOS_IDENTITY_BIND_ADDRESS", "127.0.0.1")
                .withProperty("TOS_IDENTITY_SMTP_HOST", "127.0.0.1");
    }

    private Path writeConfiguration(String host, String port) throws Exception {
        Path configuration = temporaryDirectory.resolve("application.yml");
        Files.writeString(
                configuration,
                "email:\n"
                        + "  send-email: developer@qq.com\n"
                        + "  auth-code: " + AUTHORIZATION_CODE + "\n"
                        + "  smtp-host: " + host + "\n"
                        + "  smtp-port: " + port + "\n"
                        + "server:\n"
                        + "  port: 9999\n",
                StandardCharsets.UTF_8
        );
        return configuration;
    }
}
