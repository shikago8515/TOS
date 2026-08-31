package com.luenthai.tos.identity;

import com.luenthai.tos.identity.common.config.CloudDriveSsoProperties;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcProperties;
import com.luenthai.tos.identity.notification.config.NotificationIngressProperties;
import com.luenthai.tos.identity.profile.config.ProfileAvatarStorageProperties;
import com.luenthai.tos.identity.device.config.DeviceIdentityProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.security.autoconfigure.UserDetailsServiceAutoConfiguration;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * TOS 身份服务启动入口。
 */
@SpringBootApplication(exclude = UserDetailsServiceAutoConfiguration.class)
@EnableScheduling
@EnableConfigurationProperties({
        IdentityProperties.class,
        EnterpriseOidcProperties.class,
        CloudDriveSsoProperties.class,
        NotificationIngressProperties.class,
        ProfileAvatarStorageProperties.class,
        DeviceIdentityProperties.class
})
public class TosIdentityApplication {

    /**
     * 启动独立的 TOS 身份与权限控制面。
     *
     * @param args Spring Boot 启动参数
     */
    public static void main(String[] args) {
        SpringApplication.run(TosIdentityApplication.class, args);
    }
}
