package com.luenthai.tos.identity.common.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcConfigurationValidator;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcProperties;
import com.luenthai.tos.identity.notification.service.FactoryNotificationMailService;
import com.luenthai.tos.identity.notification.service.NotificationEmailOutboxDispatcher;
import com.luenthai.tos.identity.notification.service.NotificationEmailOutboxTransactionService;
import com.luenthai.tos.identity.user.service.UserCommandService;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;

/** 验证候选实例只关闭有副作用的启动与调度组件。 */
class CandidateSafeModeComponentConditionTest {

    private final ApplicationContextRunner contextRunner = new ApplicationContextRunner()
            .withInitializer(context -> new IdentityEnvironmentPostProcessor().postProcessEnvironment(
                    context.getEnvironment(),
                    new SpringApplication(CandidateSafeModeTestConfiguration.class)
            ))
            .withBean(IdentityProperties.class, CandidateSafeModeComponentConditionTest::identityProperties)
            .withBean(EnterpriseOidcProperties.class, CandidateSafeModeComponentConditionTest::oidcProperties)
            .withBean(UserCommandService.class, () -> mock(UserCommandService.class))
            .withBean(
                    NotificationEmailOutboxTransactionService.class,
                    () -> mock(NotificationEmailOutboxTransactionService.class)
            )
            .withBean(FactoryNotificationMailService.class, () -> mock(FactoryNotificationMailService.class))
            .withUserConfiguration(CandidateSafeModeTestConfiguration.class);

    @Test
    void defaultModeKeepsBootstrapAndEmailDispatcher() {
        contextRunner.run(context -> {
            assertThat(context).hasNotFailed();
            assertThat(context).hasSingleBean(BootstrapAdministratorInitializer.class);
            assertThat(context).hasSingleBean(NotificationEmailOutboxDispatcher.class);
            assertSecurityValidatorsRemainEnabled(context);
        });
    }

    @Test
    void explicitFalseKeepsNormalRuntimeBehavior() {
        contextRunner
                .withPropertyValues("identity.candidate-safe-mode=false")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context).hasSingleBean(BootstrapAdministratorInitializer.class);
                    assertThat(context).hasSingleBean(NotificationEmailOutboxDispatcher.class);
                    assertSecurityValidatorsRemainEnabled(context);
                });
    }

    @Test
    void candidateSafeModeDisablesOnlyStatefulStartupAndEmailDispatch() {
        contextRunner
                .withPropertyValues("TOS_IDENTITY_CANDIDATE_SAFE_MODE=true")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context.getEnvironment().getProperty("identity.candidate-safe-mode")).isEqualTo("true");
                    assertThat(context).doesNotHaveBean(BootstrapAdministratorInitializer.class);
                    assertThat(context).doesNotHaveBean(NotificationEmailOutboxDispatcher.class);
                    assertSecurityValidatorsRemainEnabled(context);
                });
    }

    private void assertSecurityValidatorsRemainEnabled(
            org.springframework.context.ApplicationContext context
    ) {
        assertThat(context.getBeansOfType(NavigationSecurityConfigurationValidator.class)).hasSize(1);
        assertThat(context.getBeansOfType(EnterpriseOidcConfigurationValidator.class)).hasSize(1);
    }

    private static IdentityProperties identityProperties() {
        return new IdentityProperties(
                new IdentityProperties.Session(
                        "TOS_SESSION",
                        false,
                        "Lax",
                        "/",
                        Duration.ofHours(8),
                        Duration.ofDays(7),
                        Duration.ofDays(30)
                ),
                new IdentityProperties.Login(5, Duration.ofMinutes(15), Duration.ofMinutes(5), 100, 20),
                new IdentityProperties.Cors(List.of("http://127.0.0.1:5174")),
                new IdentityProperties.Bootstrap("admin", "admin@example.test", "not-used", "Administrator"),
                new IdentityProperties.Gateway(""),
                new IdentityProperties.Navigation(
                        "http://127.0.0.1:5174/",
                        "http://localhost:5212/tos/cloudreve/",
                        true,
                        false,
                        false
                ),
                new IdentityProperties.Registration(false),
                new IdentityProperties.Verification(
                        "test-only-verification-secret",
                        6,
                        Duration.ofMinutes(10),
                        Duration.ofMinutes(1),
                        5,
                        Duration.ofMinutes(10),
                        10,
                        Duration.ofMinutes(1),
                        100
                ),
                new IdentityProperties.Mail("noreply@example.test", "[TOS]")
        );
    }

    private static EnterpriseOidcProperties oidcProperties() {
        return new EnterpriseOidcProperties(
                false,
                "tos-enterprise",
                "Microsoft Entra ID",
                "",
                "",
                "",
                List.of("openid", "profile", "email"),
                "preferred_username",
                List.of()
        );
    }

    @Configuration(proxyBeanMethods = false)
    @Import({
            BootstrapAdministratorInitializer.class,
            NotificationEmailOutboxDispatcher.class,
            NavigationSecurityConfigurationValidator.class,
            EnterpriseOidcConfigurationValidator.class
    })
    static class CandidateSafeModeTestConfiguration {
    }
}
