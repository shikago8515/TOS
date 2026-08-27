package com.luenthai.tos.identity.common.config;

import com.luenthai.tos.identity.user.service.UserCommandService;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * 空库启动时从环境变量引导首个平台管理员，缺少任一凭据即 fail-fast。
 */
@Component
@ConditionalOnProperty(
        prefix = "identity",
        name = "candidate-safe-mode",
        havingValue = "false",
        matchIfMissing = true
)
public class BootstrapAdministratorInitializer implements ApplicationRunner {

    private final IdentityProperties properties;
    private final UserCommandService userCommandService;

    public BootstrapAdministratorInitializer(IdentityProperties properties, UserCommandService userCommandService) {
        this.properties = properties;
        this.userCommandService = userCommandService;
    }

    /**
     * 仅在用户表为空时读取并消费引导环境变量。
     */
    @Override
    public void run(ApplicationArguments args) {
        if (userCommandService.countUsers() > 0) {
            return;
        }
        IdentityProperties.Bootstrap bootstrap = properties.bootstrap();
        if (blank(bootstrap.username()) || blank(bootstrap.email()) || blank(bootstrap.password())
                || blank(bootstrap.displayName())) {
            throw new IllegalStateException(
                    "空身份库必须配置 TOS_IDENTITY_BOOTSTRAP_USERNAME、EMAIL、PASSWORD、DISPLAY_NAME"
            );
        }
        userCommandService.bootstrapAdministrator(
                bootstrap.username(), bootstrap.email(), bootstrap.displayName(), bootstrap.password()
        );
    }

    private boolean blank(String value) {
        return value == null || value.isBlank();
    }
}
