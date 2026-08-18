package com.luenthai.tos.identity.notification.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 业务服务向身份控制面投递个人通知时使用的服务间鉴权配置。
 *
 * @param secret 只在受信任服务之间传递的独立密钥
 */
@ConfigurationProperties(prefix = "identity.notification-ingress")
public record NotificationIngressProperties(String secret) {
}
